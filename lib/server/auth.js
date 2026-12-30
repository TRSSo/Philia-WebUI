import crypto from "node:crypto";
import dns from "node:dns/promises";
import fss from "node:fs";
import fs from "node:fs/promises";
import net from "node:net";
import Path from "node:path";
import { ulid } from "ulid";
import YAML from "yaml";
export class HttpError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}
export function isMetadataOrLinkLocalIp(rawIp) {
    const ip = rawIp.replace(/^\[|\]$/g, "").toLowerCase();
    if (ip === "169.254.169.254" ||
        ip === "100.100.100.200" ||
        ip === "fd00:ec2::254" ||
        ip === "::ffff:a9fe:a9fe" ||
        ip === "::ffff:169.254.169.254" ||
        ip === "::ffff:6464:64c8" ||
        ip === "::ffff:100.100.100.200") {
        return true;
    }
    if (ip.startsWith("169.254.") || ip.startsWith("::ffff:169.254."))
        return true;
    if (ip.startsWith("fe80:") ||
        ip.startsWith("fe90:") ||
        ip.startsWith("fea0:") ||
        ip.startsWith("feb0:")) {
        return true;
    }
    return false;
}
export async function assertSafeOutboundUrl(rawUrl, allowedProtocols = ["http:", "https:"], opts = {}) {
    let parsed;
    try {
        parsed = new URL(rawUrl.trim());
    }
    catch {
        throw new HttpError(400, "无效的 URL 格式");
    }
    if (!allowedProtocols.includes(parsed.protocol)) {
        throw new HttpError(400, `仅支持 ${allowedProtocols.join("/")} 协议`);
    }
    const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!host ||
        host === "metadata.google.internal" ||
        host === "metadata.internal" ||
        host === "instance-data" ||
        isMetadataOrLinkLocalIp(host)) {
        throw new HttpError(400, "已拦截不安全的云元数据或链路本地地址请求");
    }
    if (opts.resolveDns && net.isIP(host) === 0 && host !== "localhost") {
        const addrs = await dns.lookup(host, { all: true }).catch(() => []);
        for (const entry of addrs) {
            if (isMetadataOrLinkLocalIp(entry.address)) {
                throw new HttpError(400, "已拦截解析到云元数据或链路本地地址的请求");
            }
        }
    }
    return parsed;
}
import { writeYamlAtomicPreservingComments } from "./yaml-store.js";
export const SESSION_COOKIE_NAME = "philia_webui_sid";
const AUDIT_MAX_BYTES = 5 * 1024 * 1024;
function hashSessionId(sid) {
    return crypto.createHash("sha256").update(sid).digest("hex");
}
function writeFileAtomicSync(filePath, content, mode = 0o600) {
    const resolved = Path.resolve(filePath);
    const dir = Path.dirname(resolved);
    fss.mkdirSync(dir, { recursive: true });
    const tmpPath = Path.join(dir, `.${Path.basename(resolved)}.${process.pid}.${ulid()}.tmp`);
    try {
        const fd = fss.openSync(tmpPath, "w", mode);
        try {
            fss.writeFileSync(fd, content, "utf8");
            try {
                fss.fsyncSync(fd);
            }
            catch { }
        }
        finally {
            fss.closeSync(fd);
        }
        fss.renameSync(tmpPath, resolved);
    }
    finally {
        try {
            if (fss.existsSync(tmpPath))
                fss.unlinkSync(tmpPath);
        }
        catch { }
    }
}
export class AuthController {
    workspaceRoot;
    overrides;
    config;
    configPath;
    sessionsPath;
    auditPath;
    sessions = new Map();
    failedAttempts = new Map();
    constructor(workspaceRoot, overrides = {}) {
        this.workspaceRoot = workspaceRoot;
        this.overrides = overrides;
        if (overrides.configPath) {
            this.configPath = Path.resolve(overrides.configPath);
        }
        else {
            const canonical = Path.join(workspaceRoot, "Project", "WebUI", "config.yml");
            const legacy = Path.join(workspaceRoot, "Project", "App", "WebUI", "config.yml");
            this.configPath = !fss.existsSync(canonical) && fss.existsSync(legacy) ? legacy : canonical;
        }
        this.sessionsPath = Path.join(Path.dirname(this.configPath), "sessions.json");
        this.auditPath = Path.join(Path.dirname(this.configPath), "audit.jsonl");
    }
    async saveConfigToDisk() {
        let diskCfg = {};
        if (fss.existsSync(this.configPath)) {
            try {
                const parsed = YAML.parse(await fs.readFile(this.configPath, "utf8"));
                if (parsed && typeof parsed === "object")
                    diskCfg = parsed;
            }
            catch { }
        }
        const merged = {
            ...diskCfg,
            ...this.config,
        };
        if (!this.config.viewer_token)
            delete merged.viewer_token;
        if (!this.config.public_url)
            delete merged.public_url;
        if (!this.config.alert_webhook_url)
            delete merged.alert_webhook_url;
        if (!this.config.plugin_registry_url)
            delete merged.plugin_registry_url;
        await writeYamlAtomicPreservingComments(this.configPath, merged);
    }
    async init() {
        let diskCfg = {};
        if (fss.existsSync(this.configPath)) {
            try {
                const parsed = YAML.parse(await fs.readFile(this.configPath, "utf8"));
                if (parsed && typeof parsed === "object")
                    diskCfg = parsed;
            }
            catch { }
        }
        const generatedToken = crypto.randomBytes(32).toString("base64url");
        const token = this.overrides.token?.trim() ||
            (typeof diskCfg.access_token === "string" && diskCfg.access_token.trim().length >= 8
                ? diskCfg.access_token.trim()
                : generatedToken);
        const viewerToken = this.overrides.viewerToken?.trim() ||
            (typeof diskCfg.viewer_token === "string" && diskCfg.viewer_token.trim().length >= 8
                ? diskCfg.viewer_token.trim()
                : undefined);
        const publicUrl = this.overrides.publicUrl?.trim() ||
            (typeof diskCfg.public_url === "string" && diskCfg.public_url.trim()
                ? diskCfg.public_url.trim()
                : undefined);
        const alertWebhookUrl = this.overrides.alertWebhookUrl?.trim() ||
            (typeof diskCfg.alert_webhook_url === "string" && diskCfg.alert_webhook_url.trim()
                ? diskCfg.alert_webhook_url.trim()
                : undefined);
        const pluginRegistryUrl = this.overrides.pluginRegistryUrl?.trim() ||
            (typeof diskCfg.plugin_registry_url === "string" && diskCfg.plugin_registry_url.trim()
                ? diskCfg.plugin_registry_url.trim()
                : undefined);
        const sessionTtlHours = typeof this.overrides.sessionTtlHours === "number" &&
            Number.isFinite(this.overrides.sessionTtlHours) &&
            this.overrides.sessionTtlHours >= 1
            ? Math.floor(this.overrides.sessionTtlHours)
            : typeof diskCfg.session_ttl_hours === "number" &&
                Number.isFinite(diskCfg.session_ttl_hours) &&
                diskCfg.session_ttl_hours >= 1
                ? Math.floor(diskCfg.session_ttl_hours)
                : 168;
        this.config = {
            host: this.overrides.host?.trim() || diskCfg.host || "127.0.0.1",
            port: typeof this.overrides.port === "number" &&
                Number.isInteger(this.overrides.port) &&
                this.overrides.port >= 0 &&
                this.overrides.port <= 65535
                ? this.overrides.port
                : typeof diskCfg.port === "number" && diskCfg.port >= 1 && diskCfg.port <= 65535
                    ? diskCfg.port
                    : 2530,
            access_token: token,
            ...(viewerToken ? { viewer_token: viewerToken } : {}),
            allowed_origins: Array.isArray(diskCfg.allowed_origins)
                ? diskCfg.allowed_origins.filter(x => typeof x === "string")
                : [],
            session_ttl_hours: sessionTtlHours,
            trust_proxy: typeof this.overrides.trustProxy === "boolean"
                ? this.overrides.trustProxy
                : Boolean(diskCfg.trust_proxy),
            ...(publicUrl ? { public_url: publicUrl } : {}),
            auto_restart: typeof this.overrides.autoRestart === "boolean"
                ? this.overrides.autoRestart
                : typeof diskCfg.auto_restart === "boolean"
                    ? diskCfg.auto_restart
                    : false,
            ...(alertWebhookUrl ? { alert_webhook_url: alertWebhookUrl } : {}),
            ...(pluginRegistryUrl ? { plugin_registry_url: pluginRegistryUrl } : {}),
        };
        const mergedToSave = {
            ...diskCfg,
            ...this.config,
        };
        await writeYamlAtomicPreservingComments(this.configPath, mergedToSave);
        this.loadSessions();
        return this.config;
    }
    getSettings() {
        return {
            trust_proxy: this.config.trust_proxy,
            ...(this.config.public_url ? { public_url: this.config.public_url } : {}),
            auto_restart: this.config.auto_restart,
            ...(this.config.alert_webhook_url
                ? { alert_webhook_url: this.config.alert_webhook_url }
                : {}),
            ...(this.config.plugin_registry_url
                ? { plugin_registry_url: this.config.plugin_registry_url }
                : {}),
            session_ttl_hours: this.config.session_ttl_hours,
        };
    }
    async updateSettings(patch) {
        if (patch.session_ttl_hours !== undefined) {
            if (typeof patch.session_ttl_hours !== "number" ||
                !Number.isInteger(patch.session_ttl_hours) ||
                patch.session_ttl_hours < 1) {
                throw Error("会话有效期 (session_ttl_hours) 必须为不小于 1 的整数");
            }
            this.config.session_ttl_hours = patch.session_ttl_hours;
        }
        if (patch.trust_proxy !== undefined) {
            this.config.trust_proxy = Boolean(patch.trust_proxy);
        }
        if (patch.auto_restart !== undefined) {
            this.config.auto_restart = Boolean(patch.auto_restart);
        }
        const validateOptionalUrl = (label, raw) => {
            if (raw === undefined)
                return undefined;
            if (raw === null)
                return "";
            const trimmed = String(raw).trim();
            if (!trimmed)
                return "";
            let u;
            try {
                u = new URL(trimmed);
            }
            catch {
                throw Error(`${label} 必须是有效的 http:// 或 https:// URL`);
            }
            if (u.protocol !== "http:" && u.protocol !== "https:") {
                throw Error(`${label} 仅支持 http:// 或 https:// 协议`);
            }
            const h = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
            if (h === "metadata.google.internal" ||
                h === "metadata.internal" ||
                h === "instance-data" ||
                isMetadataOrLinkLocalIp(h)) {
                throw Error(`${label} 禁止指向云元数据或链路本地地址`);
            }
            return trimmed;
        };
        const nextPublicUrl = validateOptionalUrl("公网访问地址 (public_url)", patch.public_url);
        if (nextPublicUrl !== undefined) {
            if (nextPublicUrl)
                this.config.public_url = nextPublicUrl;
            else
                delete this.config.public_url;
        }
        const nextWebhookUrl = validateOptionalUrl("告警 Webhook URL (alert_webhook_url)", patch.alert_webhook_url);
        if (nextWebhookUrl !== undefined) {
            if (nextWebhookUrl)
                this.config.alert_webhook_url = nextWebhookUrl;
            else
                delete this.config.alert_webhook_url;
        }
        const nextRegistryUrl = validateOptionalUrl("远程插件市场索引 URL (plugin_registry_url)", patch.plugin_registry_url);
        if (nextRegistryUrl !== undefined) {
            if (nextRegistryUrl)
                this.config.plugin_registry_url = nextRegistryUrl;
            else
                delete this.config.plugin_registry_url;
        }
        let diskCfg = {};
        if (fss.existsSync(this.configPath)) {
            try {
                const parsed = YAML.parse(await fs.readFile(this.configPath, "utf8"));
                if (parsed && typeof parsed === "object")
                    diskCfg = parsed;
            }
            catch { }
        }
        const merged = {
            ...diskCfg,
            ...this.config,
        };
        if (!this.config.viewer_token)
            delete merged.viewer_token;
        if (!this.config.public_url)
            delete merged.public_url;
        if (!this.config.alert_webhook_url)
            delete merged.alert_webhook_url;
        if (!this.config.plugin_registry_url)
            delete merged.plugin_registry_url;
        await writeYamlAtomicPreservingComments(this.configPath, merged);
        return this.getSettings();
    }
    loadSessions() {
        this.sessions.clear();
        if (!fss.existsSync(this.sessionsPath))
            return;
        let pruned = false;
        try {
            const raw = fss.readFileSync(this.sessionsPath, "utf8");
            const parsed = JSON.parse(raw);
            const records = parsed?.sessions;
            if (!records || typeof records !== "object")
                return;
            const now = Date.now();
            for (const [hash, rec] of Object.entries(records)) {
                if (typeof hash === "string" &&
                    hash.length === 64 &&
                    rec &&
                    typeof rec.expiresAt === "number" &&
                    typeof rec.createdAt === "number") {
                    if (now < rec.expiresAt) {
                        this.sessions.set(hash, {
                            createdAt: rec.createdAt,
                            expiresAt: rec.expiresAt,
                            ip: typeof rec.ip === "string" ? rec.ip : "unknown",
                            role: rec.role === "viewer" ? "viewer" : "admin",
                        });
                    }
                    else {
                        pruned = true;
                    }
                }
                else {
                    pruned = true;
                }
            }
        }
        catch {
            return;
        }
        if (pruned)
            this.persistSessions();
    }
    persistSessions() {
        const now = Date.now();
        const sessions = {};
        for (const [hash, rec] of this.sessions.entries()) {
            if (now < rec.expiresAt) {
                sessions[hash] = rec;
            }
            else {
                this.sessions.delete(hash);
            }
        }
        const payload = { version: 1, sessions };
        try {
            writeFileAtomicSync(this.sessionsPath, `${JSON.stringify(payload, null, 2)}\n`, 0o600);
        }
        catch { }
    }
    verifyToken(candidate) {
        if (!candidate || typeof candidate !== "string")
            return false;
        const a = crypto.createHash("sha256").update(candidate).digest();
        const b = crypto.createHash("sha256").update(this.config.access_token).digest();
        return crypto.timingSafeEqual(a, b);
    }
    verifyViewerToken(candidate) {
        if (!this.config.viewer_token || !candidate || typeof candidate !== "string")
            return false;
        const a = crypto.createHash("sha256").update(candidate).digest();
        const b = crypto.createHash("sha256").update(this.config.viewer_token).digest();
        return crypto.timingSafeEqual(a, b);
    }
    resolveTokenRole(candidate) {
        if (this.verifyToken(candidate))
            return "admin";
        if (this.verifyViewerToken(candidate))
            return "viewer";
        return null;
    }
    revokeViewerSessions() {
        let revoked = 0;
        for (const [hash, rec] of this.sessions.entries()) {
            if (rec.role === "viewer") {
                this.sessions.delete(hash);
                revoked++;
            }
        }
        if (revoked > 0)
            this.persistSessions();
        return revoked;
    }
    getViewerTokenStatus() {
        return { enabled: Boolean(this.config.viewer_token) };
    }
    async rotateToken(newToken) {
        const trimmed = typeof newToken === "string" ? newToken.trim() : "";
        if (trimmed && trimmed.length < 8) {
            throw Error("自定义访问密钥长度至少为 8 位");
        }
        const nextToken = trimmed || crypto.randomBytes(32).toString("base64url");
        if (this.verifyViewerToken(nextToken)) {
            throw Error("管理员访问密钥不能与当前只读分享密码相同");
        }
        const revokedCount = this.sessions.size;
        this.config.access_token = nextToken;
        this.sessions.clear();
        this.persistSessions();
        await this.saveConfigToDisk();
        return { token: nextToken, revokedCount };
    }
    async updateViewerToken(opts = {}) {
        if (opts.enabled === false) {
            delete this.config.viewer_token;
            const revokedCount = this.revokeViewerSessions();
            await this.saveConfigToDisk();
            return { enabled: false, revokedCount };
        }
        const trimmed = typeof opts.newToken === "string" ? opts.newToken.trim() : "";
        if (trimmed && trimmed.length < 8) {
            throw Error("自定义只读分享密码长度至少为 8 位");
        }
        const nextToken = trimmed || crypto.randomBytes(24).toString("base64url");
        if (this.verifyToken(nextToken)) {
            throw Error("只读分享密码不能与管理员访问密钥相同");
        }
        this.config.viewer_token = nextToken;
        const revokedCount = this.revokeViewerSessions();
        await this.saveConfigToDisk();
        return { enabled: true, token: nextToken, revokedCount };
    }
    checkRateLimit(ip) {
        const now = Date.now();
        const rec = this.failedAttempts.get(ip);
        if (!rec || now >= rec.resetAt)
            return true;
        return rec.count < 10;
    }
    recordFailure(ip) {
        const now = Date.now();
        if (this.failedAttempts.size >= 2048) {
            for (const [k, v] of this.failedAttempts) {
                if (now >= v.resetAt)
                    this.failedAttempts.delete(k);
            }
            if (this.failedAttempts.size >= 4096) {
                const oldestKey = this.failedAttempts.keys().next().value;
                if (oldestKey)
                    this.failedAttempts.delete(oldestKey);
            }
        }
        const rec = this.failedAttempts.get(ip);
        if (!rec || now >= rec.resetAt) {
            this.failedAttempts.set(ip, { count: 1, resetAt: now + 60_000 });
        }
        else {
            rec.count++;
        }
    }
    clearFailures(ip) {
        this.failedAttempts.delete(ip);
    }
    createSession(ip, role = "admin") {
        const sid = crypto.randomBytes(32).toString("base64url");
        const maxAgeSec = Math.floor(this.config.session_ttl_hours * 3600);
        const now = Date.now();
        this.sessions.set(hashSessionId(sid), {
            createdAt: now,
            expiresAt: now + maxAgeSec * 1000,
            ip,
            role,
        });
        this.persistSessions();
        return { sid, maxAgeSec, role };
    }
    revokeSession(sid) {
        if (sid) {
            this.sessions.delete(hashSessionId(sid));
            this.persistSessions();
        }
    }
    getSessionRoleById(sid) {
        if (!sid)
            return null;
        const hash = hashSessionId(sid);
        const rec = this.sessions.get(hash);
        if (!rec)
            return null;
        if (Date.now() >= rec.expiresAt) {
            this.sessions.delete(hash);
            this.persistSessions();
            return null;
        }
        return rec.role === "viewer" ? "viewer" : "admin";
    }
    verifySessionId(sid) {
        return this.getSessionRoleById(sid) !== null;
    }
    parseCookieHeader(cookieHeader) {
        const out = {};
        if (!cookieHeader)
            return out;
        for (const part of cookieHeader.split(";")) {
            const idx = part.indexOf("=");
            if (idx <= 0)
                continue;
            const k = part.slice(0, idx).trim();
            const v = part.slice(idx + 1).trim();
            try {
                out[k] = decodeURIComponent(v);
            }
            catch {
                out[k] = v;
            }
        }
        return out;
    }
    getRequestRole(headers) {
        const cookies = this.parseCookieHeader(headers.cookie);
        const cookieRole = this.getSessionRoleById(cookies[SESSION_COOKIE_NAME]);
        if (cookieRole)
            return cookieRole;
        const auth = headers.authorization;
        if (auth?.startsWith("Bearer ")) {
            return this.resolveTokenRole(auth.slice(7).trim());
        }
        return null;
    }
    isAuthenticatedRequest(headers) {
        return this.getRequestRole(headers) !== null;
    }
    appendAuditLog(entry) {
        const record = {
            ts: Date.now(),
            ...entry,
        };
        try {
            const dir = Path.dirname(this.auditPath);
            fss.mkdirSync(dir, { recursive: true });
            if (fss.existsSync(this.auditPath)) {
                const st = fss.statSync(this.auditPath);
                if (st.size >= AUDIT_MAX_BYTES) {
                    const rotated = `${this.auditPath}.1`;
                    fss.renameSync(this.auditPath, rotated);
                }
            }
            fss.appendFileSync(this.auditPath, `${JSON.stringify(record)}\n`, {
                encoding: "utf8",
                mode: 0o600,
            });
        }
        catch { }
    }
    async readAuditLogs(limit = 200) {
        const clamped = Math.max(1, Math.min(1000, Math.floor(limit || 200)));
        const entries = [];
        for (const filePath of [`${this.auditPath}.1`, this.auditPath]) {
            if (!fss.existsSync(filePath))
                continue;
            try {
                const st = await fs.stat(filePath);
                let raw = "";
                if (st.size > 2 * 1024 * 1024) {
                    const fh = await fs.open(filePath, "r");
                    try {
                        const len = 2 * 1024 * 1024;
                        const buf = Buffer.allocUnsafe(len);
                        const { bytesRead } = await fh.read(buf, 0, len, st.size - len);
                        const slice = buf.subarray(0, bytesRead).toString("utf8");
                        const nl = slice.indexOf("\n");
                        raw = nl >= 0 ? slice.slice(nl + 1) : slice;
                    }
                    finally {
                        await fh.close();
                    }
                }
                else {
                    raw = await fs.readFile(filePath, "utf8");
                }
                for (const line of raw.split("\n")) {
                    const trimmed = line.trim();
                    if (!trimmed)
                        continue;
                    try {
                        entries.push(JSON.parse(trimmed));
                    }
                    catch { }
                }
            }
            catch { }
        }
        return entries.slice(-clamped).reverse();
    }
    isSecureRequest(headers) {
        if (!this.config.trust_proxy)
            return false;
        const proto = headers.xForwardedProto?.split(",")[0]?.trim().toLowerCase();
        return proto === "https";
    }
    buildSetCookieHeader(sid, maxAgeSec, isHttps = false) {
        const parts = [
            `${SESSION_COOKIE_NAME}=${encodeURIComponent(sid)}`,
            "Path=/",
            "HttpOnly",
            "SameSite=Strict",
            `Max-Age=${maxAgeSec}`,
        ];
        if (isHttps)
            parts.push("Secure");
        return parts.join("; ");
    }
    buildClearCookieHeader() {
        return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`;
    }
    verifyWebSocketUpgrade(req, boundPort) {
        if (!this.isAuthenticatedRequest({
            cookie: req.headers.cookie,
            authorization: req.headers.authorization,
        })) {
            return false;
        }
        const origin = req.headers.origin;
        if (!origin)
            return true; // Non-browser CLI/test clients without Origin still require session/Bearer auth above
        let originUrl;
        try {
            originUrl = new URL(origin);
        }
        catch {
            return false;
        }
        if (this.config.allowed_origins.includes(origin))
            return true;
        if (this.config.public_url) {
            try {
                if (new URL(this.config.public_url).origin === originUrl.origin)
                    return true;
            }
            catch { }
        }
        const hostHeader = req.headers.host;
        if (hostHeader && originUrl.host === hostHeader)
            return true;
        const allowedHosts = new Set([
            `127.0.0.1:${boundPort}`,
            `localhost:${boundPort}`,
            `[::1]:${boundPort}`,
            `${this.config.host}:${boundPort}`,
        ]);
        return allowedHosts.has(originUrl.host);
    }
}
