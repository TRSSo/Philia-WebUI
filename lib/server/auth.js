import crypto from "node:crypto";
import dns from "node:dns/promises";
import fss from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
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
function expandIpv6(raw) {
    const ip = raw.toLowerCase();
    if (!ip.includes(":"))
        return null;
    const halves = ip.split("::");
    if (halves.length > 2)
        return null;
    const parseSide = (side) => {
        if (!side)
            return [];
        const out = [];
        const parts = side.split(":");
        for (let i = 0; i < parts.length; i++) {
            const part = parts[i];
            if (part.includes(".")) {
                if (i !== parts.length - 1)
                    return null;
                const octets = part.split(".").map(Number);
                if (octets.length !== 4 || octets.some(n => !Number.isInteger(n) || n < 0 || n > 255)) {
                    return null;
                }
                out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
            }
            else {
                if (!/^[0-9a-f]{1,4}$/.test(part))
                    return null;
                out.push(Number.parseInt(part, 16));
            }
        }
        return out;
    };
    const left = parseSide(halves[0]);
    if (!left)
        return null;
    if (halves.length === 1) {
        return left.length === 8 ? left : null;
    }
    const right = parseSide(halves[1]);
    if (!right)
        return null;
    const missing = 8 - left.length - right.length;
    if (missing < 0)
        return null;
    return [...left, ...new Array(missing).fill(0), ...right];
}
function parseIpv4Octets(rawIp) {
    const ip = rawIp.replace(/^\[|\]$/g, "").toLowerCase();
    if (net.isIPv4(ip)) {
        const octets = ip.split(".").map(Number);
        if (octets.length === 4 && octets.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
            return [octets[0], octets[1], octets[2], octets[3]];
        }
        return null;
    }
    const groups = expandIpv6(ip);
    if (!groups)
        return null;
    // IPv4-mapped IPv6 ::ffff:0:0/96
    if (groups[0] === 0 &&
        groups[1] === 0 &&
        groups[2] === 0 &&
        groups[3] === 0 &&
        groups[4] === 0 &&
        groups[5] === 0xffff) {
        return [(groups[6] >> 8) & 0xff, groups[6] & 0xff, (groups[7] >> 8) & 0xff, groups[7] & 0xff];
    }
    return null;
}
export function isMetadataOrLinkLocalIp(rawIp) {
    const ip = rawIp.replace(/^\[|\]$/g, "").toLowerCase();
    const v4 = parseIpv4Octets(ip);
    if (v4) {
        const [a, b, c, d] = v4;
        // 169.254.0.0/16 link-local & cloud metadata
        if (a === 169 && b === 254)
            return true;
        // 100.100.100.200 Alibaba Cloud metadata
        if (a === 100 && b === 100 && c === 100 && d === 200)
            return true;
        return false;
    }
    const groups = expandIpv6(ip);
    if (!groups)
        return false;
    // fd00:ec2::254 AWS IPv6 IMDS
    if (groups[0] === 0xfd00 &&
        groups[1] === 0x0ec2 &&
        groups[2] === 0 &&
        groups[3] === 0 &&
        groups[4] === 0 &&
        groups[5] === 0 &&
        groups[6] === 0 &&
        groups[7] === 0x0254) {
        return true;
    }
    // fe80::/10 link-local
    if ((groups[0] & 0xffc0) === 0xfe80)
        return true;
    return false;
}
export function isAlwaysBlockedIp(rawIp) {
    if (isMetadataOrLinkLocalIp(rawIp))
        return true;
    const ip = rawIp.replace(/^\[|\]$/g, "").toLowerCase();
    const v4 = parseIpv4Octets(ip);
    if (v4) {
        const [a] = v4;
        if (a === 0)
            return true; // 0.0.0.0/8 unspecified/current
        if (a >= 224)
            return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
        return false;
    }
    const groups = expandIpv6(ip);
    if (!groups)
        return false;
    // :: unspecified
    if (groups.every(g => g === 0))
        return true;
    // ff00::/8 multicast
    if ((groups[0] & 0xff00) === 0xff00)
        return true;
    return false;
}
export function isPrivateOrReservedIp(rawIp) {
    if (isAlwaysBlockedIp(rawIp))
        return true;
    const ip = rawIp.replace(/^\[|\]$/g, "").toLowerCase();
    const v4 = parseIpv4Octets(ip);
    if (v4) {
        const [a, b, c] = v4;
        if (a === 10)
            return true; // 10.0.0.0/8
        if (a === 100 && b >= 64 && b <= 127)
            return true; // 100.64.0.0/10 CGNAT
        if (a === 127)
            return true; // 127.0.0.0/8 loopback
        if (a === 172 && b >= 16 && b <= 31)
            return true; // 172.16.0.0/12
        if (a === 192 && b === 0 && c === 0)
            return true; // 192.0.0.0/24
        if (a === 192 && b === 0 && c === 2)
            return true; // 192.0.2.0/24 TEST-NET-1
        if (a === 192 && b === 168)
            return true; // 192.168.0.0/16
        if (a === 198 && (b === 18 || b === 19))
            return true; // 198.18.0.0/15
        if (a === 198 && b === 51 && c === 100)
            return true; // 198.51.100.0/24 TEST-NET-2
        if (a === 203 && b === 0 && c === 113)
            return true; // 203.0.113.0/24 TEST-NET-3
        return false;
    }
    const groups = expandIpv6(ip);
    if (!groups)
        return false;
    // ::1 loopback
    if (groups.slice(0, 7).every(g => g === 0) && groups[7] === 1)
        return true;
    // fc00::/7 ULA
    if ((groups[0] & 0xfe00) === 0xfc00)
        return true;
    // 64:ff9b::/96 NAT64 well-known prefix
    if (groups[0] === 0x0064 &&
        groups[1] === 0xff9b &&
        groups[2] === 0 &&
        groups[3] === 0 &&
        groups[4] === 0 &&
        groups[5] === 0) {
        return true;
    }
    // 2001:db8::/32 documentation
    if (groups[0] === 0x2001 && groups[1] === 0x0db8)
        return true;
    return false;
}
function isDisallowedHostname(host, allowPrivate) {
    if (!host)
        return true;
    if (host === "metadata.google.internal" ||
        host === "metadata.internal" ||
        host === "instance-data") {
        return true;
    }
    if (!allowPrivate && (host === "localhost" || host.endsWith(".localhost"))) {
        return true;
    }
    return false;
}
function isDisallowedIp(ip, allowPrivate) {
    return allowPrivate ? isAlwaysBlockedIp(ip) : isPrivateOrReservedIp(ip);
}
export async function assertSafeOutboundUrl(rawUrl, allowedProtocols = ["http:", "https:"], opts = {}) {
    const allowPrivate = Boolean(opts.allowPrivate);
    const lookupFn = opts.lookupFn ?? ((hostname, o) => dns.lookup(hostname, o));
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
    if (isDisallowedHostname(host, allowPrivate)) {
        throw new HttpError(400, "已拦截不安全的云元数据或内网地址请求");
    }
    if (net.isIP(host) !== 0) {
        if (isDisallowedIp(host, allowPrivate)) {
            throw new HttpError(400, allowPrivate
                ? "已拦截不安全的云元数据或链路本地地址请求"
                : "已拦截不安全的内网、保留或云元数据地址请求");
        }
        return parsed;
    }
    if (opts.resolveDns) {
        let addrs;
        try {
            addrs = await lookupFn(host, { all: true, verbatim: true });
        }
        catch {
            throw new HttpError(400, "DNS 解析失败，已拦截出站请求");
        }
        if (!Array.isArray(addrs) || addrs.length === 0) {
            throw new HttpError(400, "DNS 解析结果为空，已拦截出站请求");
        }
        for (const entry of addrs) {
            if (!entry?.address || isDisallowedIp(entry.address, allowPrivate)) {
                throw new HttpError(400, allowPrivate
                    ? "已拦截解析到云元数据或链路本地地址的请求"
                    : "已拦截解析到内网、保留或云元数据地址的请求");
            }
        }
    }
    return parsed;
}
export function createSafeOutboundLookup(opts = {}) {
    const allowPrivate = Boolean(opts.allowPrivate);
    const lookupFn = opts.lookupFn ?? ((hostname, o) => dns.lookup(hostname, o));
    return (hostname, options, callback) => {
        const cb = typeof options === "function" ? options : callback;
        const lookupOpts = typeof options === "function" ? {} : (options ?? {});
        if (!cb)
            return;
        const bare = hostname.replace(/^\[|\]$/g, "").toLowerCase();
        if (isDisallowedHostname(bare, allowPrivate)) {
            cb(new HttpError(400, "已拦截不安全的云元数据或内网地址请求"), "");
            return;
        }
        const ipFamily = net.isIP(bare);
        if (ipFamily !== 0) {
            if (isDisallowedIp(bare, allowPrivate)) {
                cb(new HttpError(400, "已拦截不安全的内网、保留或云元数据地址请求"), "");
                return;
            }
            if (lookupOpts.all) {
                cb(null, [{ address: bare, family: ipFamily }]);
            }
            else {
                cb(null, bare, ipFamily);
            }
            return;
        }
        lookupFn(bare, { all: true, verbatim: true })
            .then(addrs => {
            if (!Array.isArray(addrs) || addrs.length === 0) {
                cb(new HttpError(400, "DNS 解析结果为空，已拦截出站请求"), "");
                return;
            }
            for (const entry of addrs) {
                if (!entry?.address || isDisallowedIp(entry.address, allowPrivate)) {
                    cb(new HttpError(400, "已拦截解析到内网、保留或云元数据地址的请求"), "");
                    return;
                }
            }
            const preferred = lookupOpts.family === 4 || lookupOpts.family === 6
                ? addrs.filter(a => a.family === lookupOpts.family)
                : addrs;
            const selected = preferred.length > 0 ? preferred : addrs;
            if (lookupOpts.all) {
                cb(null, selected);
            }
            else {
                cb(null, selected[0].address, selected[0].family);
            }
        })
            .catch(() => {
            cb(new HttpError(400, "DNS 解析失败，已拦截出站请求"), "");
        });
    };
}
export async function safeOutboundFetch(rawUrl, init = {}, opts = {}) {
    const allowPrivate = Boolean(opts.allowPrivate);
    const maxRedirects = opts.maxRedirects ?? 5;
    const maxBodyBytes = opts.maxBodyBytes ?? 10 * 1024 * 1024;
    const redirectMode = init.redirect ?? "follow";
    const safeLookup = createSafeOutboundLookup({
        allowPrivate,
        lookupFn: opts.lookupFn,
    });
    let currentUrl = await assertSafeOutboundUrl(rawUrl, ["http:", "https:"], {
        allowPrivate,
        resolveDns: false,
    });
    let method = (init.method ?? "GET").toUpperCase();
    const baseHeaders = new Headers(init.headers);
    let bodyBuf;
    if (init.body !== undefined && init.body !== null) {
        if (typeof init.body === "string") {
            bodyBuf = Buffer.from(init.body, "utf8");
        }
        else if (init.body instanceof Uint8Array) {
            bodyBuf = Buffer.from(init.body);
        }
        else if (init.body instanceof ArrayBuffer) {
            bodyBuf = Buffer.from(new Uint8Array(init.body));
        }
        else {
            throw new HttpError(400, "不支持的请求体类型");
        }
    }
    for (let hop = 0; hop <= maxRedirects; hop++) {
        const isHttps = currentUrl.protocol === "https:";
        const transport = isHttps ? https : http;
        const port = currentUrl.port ? Number(currentUrl.port) : isHttps ? 443 : 80;
        const bareHost = currentUrl.hostname.replace(/^\[|\]$/g, "");
        const reqHeaders = {};
        baseHeaders.forEach((v, k) => {
            reqHeaders[k] = v;
        });
        if (!reqHeaders.host) {
            reqHeaders.host = currentUrl.host;
        }
        if (bodyBuf && method !== "GET" && method !== "HEAD") {
            reqHeaders["content-length"] = String(bodyBuf.byteLength);
        }
        const res = await new Promise((resolve, reject) => {
            if (init.signal?.aborted) {
                reject(init.signal.reason ?? new Error("Aborted"));
                return;
            }
            const req = transport.request({
                protocol: currentUrl.protocol,
                hostname: bareHost,
                port,
                path: `${currentUrl.pathname}${currentUrl.search}`,
                method,
                headers: reqHeaders,
                agent: false,
                lookup: safeLookup,
                ...(isHttps ? { servername: net.isIP(bareHost) === 0 ? bareHost : undefined } : {}),
            }, incoming => {
                const chunks = [];
                let totalBytes = 0;
                incoming.on("data", (chunk) => {
                    totalBytes += chunk.byteLength;
                    if (totalBytes > maxBodyBytes) {
                        incoming.destroy(new HttpError(502, "响应体超过大小限制"));
                        return;
                    }
                    chunks.push(chunk);
                });
                incoming.once("error", reject);
                incoming.once("end", () => {
                    const outHeaders = new Headers();
                    for (const [k, v] of Object.entries(incoming.headers)) {
                        if (Array.isArray(v)) {
                            for (const item of v)
                                outHeaders.append(k, item);
                        }
                        else if (v !== undefined) {
                            outHeaders.set(k, v);
                        }
                    }
                    resolve({
                        status: incoming.statusCode ?? 502,
                        statusText: incoming.statusMessage ?? "",
                        headers: outHeaders,
                        body: Buffer.concat(chunks),
                    });
                });
            });
            const onAbort = () => {
                req.destroy(init.signal?.reason instanceof Error ? init.signal.reason : new Error("Aborted"));
            };
            if (init.signal) {
                init.signal.addEventListener("abort", onAbort, { once: true });
                req.once("close", () => init.signal?.removeEventListener("abort", onAbort));
            }
            req.once("error", reject);
            if (bodyBuf && method !== "GET" && method !== "HEAD") {
                req.write(bodyBuf);
            }
            req.end();
        });
        const isRedirect = res.status === 301 ||
            res.status === 302 ||
            res.status === 303 ||
            res.status === 307 ||
            res.status === 308;
        if (isRedirect && redirectMode === "follow") {
            const location = res.headers.get("location");
            if (!location) {
                return new Response(res.status === 204 || res.status === 304 || method === "HEAD"
                    ? null
                    : new Uint8Array(res.body), {
                    status: res.status,
                    statusText: res.statusText,
                    headers: res.headers,
                });
            }
            if (hop >= maxRedirects) {
                throw new HttpError(502, "重定向次数超过限制");
            }
            currentUrl = await assertSafeOutboundUrl(new URL(location, currentUrl).toString(), ["http:", "https:"], { allowPrivate, resolveDns: false });
            if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
                method = "GET";
                bodyBuf = undefined;
                baseHeaders.delete("content-length");
                baseHeaders.delete("content-type");
            }
            continue;
        }
        const noBody = res.status === 204 || res.status === 304 || method === "HEAD";
        return new Response(noBody ? null : new Uint8Array(res.body), {
            status: res.status,
            statusText: res.statusText,
            headers: res.headers,
        });
    }
    throw new HttpError(502, "重定向次数超过限制");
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
