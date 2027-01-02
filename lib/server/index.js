import { spawn } from "node:child_process";
import fss from "node:fs";
import fs from "node:fs/promises";
import Path from "node:path";
import { fileURLToPath } from "node:url";
import { createAdaptorServer } from "@hono/node-server";
import { Hono } from "hono";
import { WebSocket, WebSocketServer } from "ws";
import { AuthController, assertSafeOutboundUrl, createSafeOutboundLookup, HttpError, safeOutboundFetch, } from "./auth.js";
import { WorkspaceCoordinator } from "./coordinator.js";
import { generatePwaIconPng, SERVICE_WORKER_JS } from "./pwa-assets.js";
import { resolveConfinedPath } from "./yaml-store.js";
function hasUnsafeUrlChars(value) {
    if (/[\s"']/.test(value))
        return true;
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f)
            return true;
    }
    return false;
}
export function formatDisplayHost(rawHost) {
    const trimmed = (rawHost ?? "").trim();
    const bare = trimmed.replace(/^\[|\]$/g, "");
    const lower = bare.toLowerCase();
    if (!lower || lower === "0.0.0.0" || lower === "::" || lower === "0:0:0:0:0:0:0:0") {
        return "127.0.0.1";
    }
    return bare.includes(":") ? `[${bare}]` : bare;
}
export function normalizeBrowserUrl(rawUrl) {
    if (typeof rawUrl !== "string")
        return null;
    const trimmed = rawUrl.trim();
    if (!trimmed || hasUnsafeUrlChars(trimmed))
        return null;
    let parsed;
    try {
        parsed = new URL(trimmed);
    }
    catch {
        return null;
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return null;
    }
    const bareHost = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
    if (!bareHost || bareHost === "0.0.0.0" || bareHost === "::" || bareHost === "0:0:0:0:0:0:0:0") {
        parsed.hostname = "127.0.0.1";
    }
    return parsed.toString();
}
export function resolveBrowserCommand(url, platform = process.platform, env = process.env) {
    const safeUrl = normalizeBrowserUrl(url);
    if (!safeUrl)
        return null;
    if (platform === "win32") {
        const sysRoot = (env.SystemRoot || env.WINDIR || "").trim().replace(/[\\/]+$/, "");
        const cmd = sysRoot ? `${sysRoot}\\System32\\rundll32.exe` : "rundll32.exe";
        return {
            cmd,
            args: ["url.dll,FileProtocolHandler", safeUrl],
        };
    }
    if (platform === "darwin") {
        return { cmd: "open", args: [safeUrl] };
    }
    return { cmd: "xdg-open", args: [safeUrl] };
}
export function openBrowser(url) {
    if (process.env.CI)
        return false;
    const spec = resolveBrowserCommand(url);
    if (!spec)
        return false;
    try {
        const child = spawn(spec.cmd, spec.args, {
            detached: true,
            stdio: "ignore",
            windowsHide: true,
        });
        child.on("error", () => { });
        child.unref();
        return true;
    }
    catch {
        return false;
    }
}
const MIME_MAP = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".png": "image/png",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
};
const PWA_ICON_SVG = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 192 192'%3E%3Crect width='192' height='192' rx='40' fill='%234f46e5'/%3E%3Ctext x='50%25' y='54%25' dominant-baseline='middle' text-anchor='middle' font-family='system-ui,sans-serif' font-size='108' font-weight='700' fill='%23ffffff'%3EP%3C/text%3E%3C/svg%3E";
const PWA_ICON_192_PNG = generatePwaIconPng(192);
const PWA_ICON_512_PNG = generatePwaIconPng(512);
function parseKindParam(raw) {
    const lower = raw.toLowerCase();
    if (lower !== "impl" && lower !== "app")
        throw Error(`无效的项目端类型: ${raw}`);
    return lower;
}
export function isViewerAllowedRequest(method, rawPath) {
    const m = method.toUpperCase();
    let decoded;
    try {
        decoded = decodeURIComponent(rawPath);
    }
    catch {
        return false;
    }
    if (!decoded || decoded.includes("\0") || decoded.includes("\\"))
        return false;
    const segments = decoded.split("/");
    if (segments.some(seg => seg === ".."))
        return false;
    let normalized = decoded.replace(/\/+/g, "/");
    if (normalized.length > 1 && normalized.endsWith("/")) {
        normalized = normalized.slice(0, -1);
    }
    // Auth session lifecycle endpoints
    if (m === "POST" &&
        (normalized === "/api/v1/auth/login" || normalized === "/api/v1/auth/logout")) {
        return true;
    }
    if ((m === "GET" || m === "HEAD") &&
        (normalized === "/api/v1/auth/session" || normalized === "/api/v1/auth/status")) {
        return true;
    }
    // All non-auth viewer endpoints are strictly read-only GET/HEAD
    if (m !== "GET" && m !== "HEAD")
        return false;
    // Explicit read-only cluster status / topology / aggregate health allowlist
    if (normalized === "/api/v1/health" ||
        normalized === "/api/v1/meta" ||
        normalized === "/api/v1/overview" ||
        normalized === "/api/v1/workspace/overview" ||
        normalized === "/api/v1/topology" ||
        normalized === "/api/v1/projects" ||
        normalized === "/api/v1/plugins" ||
        normalized === "/api/v1/ai/instances") {
        return true;
    }
    // Project summary, status, metrics, metrics/history, connections ONLY
    if (/^\/api\/v1\/projects\/(?:impl|app)\/[^/]+(?:\/(?:status|metrics|metrics\/history|connections))?$/.test(normalized)) {
        return true;
    }
    return false;
}
function createEmptyTtyState() {
    return {
        running: false,
        connectionStatus: "stopped",
        listenPath: "",
        connectedClients: 0,
        botSelf: { id: "", name: "" },
        messages: [],
        pendingRequests: [],
    };
}
export async function startWebUiServer(opts = {}) {
    const pkgRoot = Path.resolve(Path.dirname(fileURLToPath(import.meta.url)), "../..");
    const workspaceRoot = Path.resolve(opts.workspaceRoot ?? process.cwd());
    const staticDir = Path.resolve(opts.staticDir ?? Path.join(pkgRoot, "dist"));
    const auth = new AuthController(workspaceRoot, {
        host: opts.host,
        port: opts.port,
        token: opts.token,
        viewerToken: opts.viewerToken,
        configPath: opts.configPath,
        trustProxy: opts.trustProxy,
        publicUrl: opts.publicUrl,
        autoRestart: opts.autoRestart,
        alertWebhookUrl: opts.alertWebhookUrl,
        pluginRegistryUrl: opts.pluginRegistryUrl,
        sessionTtlHours: opts.sessionTtlHours,
    });
    const serverCfg = await auth.init();
    const coordinator = new WorkspaceCoordinator(workspaceRoot, {
        selfProjectKey: opts.selfProjectKey,
        autoRestart: serverCfg.auto_restart,
        alertWebhookUrl: serverCfg.alert_webhook_url,
        pluginRegistryUrl: serverCfg.plugin_registry_url,
        restartBaseDelayMs: opts.restartBaseDelayMs,
        allowPrivateOutbound: opts.allowPrivateOutbound,
        outboundLookupFn: opts.outboundLookupFn,
    });
    await coordinator.init();
    const app = new Hono();
    const resolveClientIp = (c) => {
        const remoteAddr = c?.env?.incoming?.socket?.remoteAddress ?? "local";
        if (auth.config.trust_proxy) {
            return (c.req.header("x-real-ip")?.trim() ||
                c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
                remoteAddr);
        }
        return remoteAddr;
    };
    app.onError((err, c) => {
        const status = err instanceof HttpError ? err.status : 400;
        return c.json({ ok: false, error: err.message || "Internal Server Error" }, status);
    });
    // PWA PNG icons & Service Worker
    app.get("/icon-192.png", _c => new Response(new Uint8Array(PWA_ICON_192_PNG), {
        status: 200,
        headers: {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=86400",
        },
    }));
    app.get("/icon-512.png", _c => new Response(new Uint8Array(PWA_ICON_512_PNG), {
        status: 200,
        headers: {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=86400",
        },
    }));
    app.get("/sw.js", _c => new Response(SERVICE_WORKER_JS, {
        status: 200,
        headers: {
            "Content-Type": "text/javascript; charset=utf-8",
            "Cache-Control": "no-cache",
            "Service-Worker-Allowed": "/",
        },
    }));
    // PWA Web App Manifest
    app.get("/manifest.webmanifest", _c => {
        const manifest = {
            name: "Philia WebUI",
            short_name: "Philia",
            description: "Philia 通用聊天应用框架可视化管理控制台",
            start_url: "/",
            scope: "/",
            display: "standalone",
            orientation: "any",
            background_color: "#09090b",
            theme_color: "#4f46e5",
            icons: [
                {
                    src: "/icon-192.png",
                    sizes: "192x192",
                    type: "image/png",
                    purpose: "any maskable",
                },
                {
                    src: "/icon-512.png",
                    sizes: "512x512",
                    type: "image/png",
                    purpose: "any maskable",
                },
                {
                    src: PWA_ICON_SVG,
                    sizes: "192x192",
                    type: "image/svg+xml",
                    purpose: "any maskable",
                },
            ],
        };
        return new Response(JSON.stringify(manifest, null, 2), {
            status: 200,
            headers: {
                "Content-Type": "application/manifest+json; charset=utf-8",
                "Cache-Control": "no-cache",
            },
        });
    });
    // Magic login URL exchange: GET /?token=... -> mint HttpOnly cookie and 302 strip token from URL
    app.use("*", async (c, next) => {
        if (c.req.method === "GET" && c.req.path === "/") {
            const urlToken = c.req.query("token");
            if (urlToken) {
                const ip = resolveClientIp(c);
                if (!auth.checkRateLimit(ip)) {
                    return c.text("Too Many Login Attempts", 429);
                }
                const urlRole = auth.resolveTokenRole(urlToken);
                if (urlRole) {
                    auth.clearFailures(ip);
                    const { sid, maxAgeSec } = auth.createSession(ip, urlRole);
                    const isHttps = auth.isSecureRequest({
                        xForwardedProto: c.req.header("x-forwarded-proto"),
                    });
                    c.header("Set-Cookie", auth.buildSetCookieHeader(sid, maxAgeSec, isHttps));
                    return c.redirect("/", 302);
                }
                auth.recordFailure(ip);
            }
        }
        await next();
    });
    // Auth endpoints
    const handleSessionCheck = (c) => {
        const role = auth.getRequestRole({
            cookie: c.req.header("cookie"),
            authorization: c.req.header("authorization"),
        });
        return c.json({ ok: true, authenticated: role !== null, role });
    };
    app.get("/api/v1/auth/session", handleSessionCheck);
    app.get("/api/v1/auth/status", handleSessionCheck);
    app.post("/api/v1/auth/login", async (c) => {
        const ip = resolveClientIp(c);
        if (!auth.checkRateLimit(ip)) {
            return c.json({ ok: false, error: "登录尝试过于频繁，请 1 分钟后再试" }, 429);
        }
        const body = await c.req.json().catch(() => ({ token: "" }));
        const role = auth.resolveTokenRole(body.token);
        if (!role) {
            auth.recordFailure(ip);
            return c.json({ ok: false, error: "访问密钥 (Access Token) 无效" }, 401);
        }
        auth.clearFailures(ip);
        const { sid, maxAgeSec } = auth.createSession(ip, role);
        const isHttps = auth.isSecureRequest({
            xForwardedProto: c.req.header("x-forwarded-proto"),
        });
        c.header("Set-Cookie", auth.buildSetCookieHeader(sid, maxAgeSec, isHttps));
        return c.json({ ok: true, authenticated: true, role });
    });
    app.post("/api/v1/auth/logout", c => {
        const cookies = auth.parseCookieHeader(c.req.header("cookie"));
        auth.revokeSession(cookies.philia_webui_sid);
        c.header("Set-Cookie", auth.buildClearCookieHeader());
        return c.json({ ok: true });
    });
    app.post("/api/v1/auth/rotate-token", async (c) => {
        const role = auth.getRequestRole({
            cookie: c.req.header("cookie"),
            authorization: c.req.header("authorization"),
        });
        if (!role)
            return c.json({ ok: false, error: "Unauthorized" }, 401);
        if (role !== "admin")
            return c.json({ ok: false, error: "Forbidden: 需要管理员权限" }, 403);
        const body = await c.req.json().catch(() => ({ newToken: undefined }));
        const { token, revokedCount } = await auth.rotateToken(body.newToken);
        const ip = resolveClientIp(c);
        const { sid, maxAgeSec } = auth.createSession(ip, "admin");
        const isHttps = auth.isSecureRequest({
            xForwardedProto: c.req.header("x-forwarded-proto"),
        });
        c.header("Set-Cookie", auth.buildSetCookieHeader(sid, maxAgeSec, isHttps));
        auth.appendAuditLog({
            ip,
            role: "admin",
            method: "POST",
            path: "/api/v1/auth/rotate-token",
            status: 200,
        });
        return c.json({ ok: true, token, revokedSessions: revokedCount });
    });
    app.get("/api/v1/auth/viewer-token", c => {
        const role = auth.getRequestRole({
            cookie: c.req.header("cookie"),
            authorization: c.req.header("authorization"),
        });
        if (!role)
            return c.json({ ok: false, error: "Unauthorized" }, 401);
        if (role !== "admin")
            return c.json({ ok: false, error: "Forbidden: 需要管理员权限" }, 403);
        return c.json({ ok: true, ...auth.getViewerTokenStatus() });
    });
    app.post("/api/v1/auth/viewer-token", async (c) => {
        const role = auth.getRequestRole({
            cookie: c.req.header("cookie"),
            authorization: c.req.header("authorization"),
        });
        if (!role)
            return c.json({ ok: false, error: "Unauthorized" }, 401);
        if (role !== "admin")
            return c.json({ ok: false, error: "Forbidden: 需要管理员权限" }, 403);
        const body = await c.req
            .json()
            .catch(() => ({ newToken: undefined, enabled: undefined }));
        const res = await auth.updateViewerToken({
            newToken: body.newToken,
            enabled: body.enabled,
        });
        const ip = resolveClientIp(c);
        auth.appendAuditLog({
            ip,
            role: "admin",
            method: "POST",
            path: "/api/v1/auth/viewer-token",
            status: 200,
            detail: res.enabled ? "viewer_token_updated" : "viewer_token_disabled",
        });
        return c.json({
            ok: true,
            enabled: res.enabled,
            ...(res.token ? { token: res.token } : {}),
            revokedSessions: res.revokedCount,
        });
    });
    // Protect all other /api/v1/* endpoints, enforce admin role on mutating/secret routes, and append audit.jsonl
    app.use("/api/v1/*", async (c, next) => {
        if (c.req.path.startsWith("/api/v1/auth/"))
            return next();
        const role = auth.getRequestRole({
            cookie: c.req.header("cookie"),
            authorization: c.req.header("authorization"),
        });
        if (!role)
            return c.json({ ok: false, error: "Unauthorized" }, 401);
        const method = c.req.method.toUpperCase();
        const isMutating = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
        if (role !== "admin" && !isViewerAllowedRequest(method, c.req.path)) {
            return c.json({ ok: false, error: "Forbidden: 只读访客 (viewer) 无权访问该资源" }, 403);
        }
        await next();
        if (isMutating) {
            auth.appendAuditLog({
                ip: resolveClientIp(c),
                role,
                method,
                path: c.req.path,
                status: c.res.status,
            });
        }
    });
    app.get("/api/v1/audit", async (c) => {
        const limit = Number(c.req.query("limit") ?? 200) || 200;
        const entries = await auth.readAuditLogs(limit);
        return c.json({ ok: true, entries });
    });
    app.get("/api/v1/meta", c => c.json({
        ok: true,
        bootId: coordinator.bootId,
        backend: coordinator.hostMods ? "philia-ts" : "standalone",
        workspaceRoot,
        nodeVersion: process.version,
        platform: process.platform,
    }));
    app.get("/api/v1/settings", c => c.json({ ok: true, settings: auth.getSettings() }));
    app.put("/api/v1/settings", async (c) => {
        const body = await c.req.json();
        const settings = await auth.updateSettings(body);
        coordinator.updateSettings({
            autoRestart: settings.auto_restart,
            alertWebhookUrl: settings.alert_webhook_url,
            pluginRegistryUrl: settings.plugin_registry_url,
        });
        return c.json({ ok: true, settings });
    });
    app.get("/api/v1/templates", async (c) => {
        const templates = await coordinator.listTemplates();
        return c.json({ ok: true, templates });
    });
    app.get("/api/v1/schemas/:kind/:typeName", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        const bundle = await coordinator.getSchemaForType(kind, c.req.param("typeName"));
        return c.json({ ok: true, ...bundle });
    });
    // Workspace Backup Export & Import
    app.get("/api/v1/workspace/backup", async (c) => {
        const bundle = await coordinator.exportWorkspaceBackup();
        return c.json({ ok: true, bundle });
    });
    app.post("/api/v1/workspace/backup/import", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.importWorkspaceBackup(body);
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/projects", async (c) => {
        const projects = await coordinator.syncAllProjects();
        return c.json({ ok: true, projects });
    });
    app.post("/api/v1/projects", async (c) => {
        const body = await c.req.json();
        const kind = parseKindParam(body.kind);
        const created = await coordinator.createProject({
            kind,
            typeName: body.typeName,
            instanceName: body.instanceName,
            config: body.config ?? {},
        });
        if (body.autoStart) {
            await coordinator.startProject(kind, body.instanceName);
        }
        return c.json({ ok: true, project: created });
    });
    app.get("/api/v1/projects/:kind/:name/metrics", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        const metrics = await coordinator.getProjectMetrics(kind, c.req.param("name"));
        return c.json({ ok: true, metrics });
    });
    app.get("/api/v1/projects/:kind/:name/metrics/history", c => {
        const kind = parseKindParam(c.req.param("kind"));
        const win = c.req.query("window") === "15m" ? "15m" : "1h";
        const history = coordinator.getProjectMetricsHistory(kind, c.req.param("name"), win);
        return c.json({ ok: true, window: win, history });
    });
    app.get("/api/v1/projects/:kind/:name/subplugins", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        const subPlugins = await coordinator.listProjectSubPlugins(kind, c.req.param("name"));
        return c.json({ ok: true, subPlugins });
    });
    app.post("/api/v1/projects/:kind/:name/subplugins/toggle", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        const body = await c.req.json();
        const subPlugins = await coordinator.setProjectSubPluginEnabled(kind, c.req.param("name"), body);
        return c.json({ ok: true, subPlugins });
    });
    app.post("/api/v1/projects/:kind/:name/subplugins/reload", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        const subPlugins = await coordinator.reloadProjectSubPlugins(kind, c.req.param("name"));
        return c.json({ ok: true, subPlugins });
    });
    app.get("/api/v1/projects/:kind/:name/config", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        const data = await coordinator.getProjectConfig(kind, c.req.param("name"));
        return c.json({ ok: true, ...data });
    });
    app.post("/api/v1/projects/:kind/:name/config/validate", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        const body = await c.req.json();
        const res = await coordinator.validateCandidateConfig(kind, body.typeName, body.config);
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/projects/:kind/:name/config/probe", async (c) => {
        parseKindParam(c.req.param("kind"));
        const body = await c.req.json().catch(() => ({
            targetUrl: "",
            timeoutMs: 3000,
        }));
        const rawUrl = String(body.targetUrl ?? "").trim();
        if (!rawUrl) {
            return c.json({ ok: false, error: "缺少 probe targetUrl 参数" }, 400);
        }
        const parsed = await assertSafeOutboundUrl(rawUrl, ["http:", "https:", "ws:", "wss:"], {
            resolveDns: true,
            allowPrivate: true,
        });
        const timeoutMs = Math.min(5000, Math.max(300, Number(body.timeoutMs ?? 2500) || 2500));
        const start = Date.now();
        if (parsed.protocol === "ws:" || parsed.protocol === "wss:") {
            const result = await new Promise(resolve => {
                const ws = new WebSocket(parsed.toString(), {
                    handshakeTimeout: timeoutMs,
                    lookup: createSafeOutboundLookup({ allowPrivate: true }),
                });
                const timer = setTimeout(() => {
                    ws.terminate();
                    resolve({ reachable: false, latencyMs: Date.now() - start, error: "连接超时" });
                }, timeoutMs);
                ws.once("open", () => {
                    clearTimeout(timer);
                    ws.close();
                    resolve({ reachable: true, latencyMs: Date.now() - start });
                });
                ws.once("error", err => {
                    clearTimeout(timer);
                    resolve({ reachable: false, latencyMs: Date.now() - start, error: err.message });
                });
            });
            return c.json({ ok: true, ...result });
        }
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        try {
            const res = await safeOutboundFetch(parsed.toString(), {
                method: "GET",
                redirect: "manual",
                signal: controller.signal,
            }, { allowPrivate: true });
            return c.json({
                ok: true,
                reachable: true,
                status: res.status,
                latencyMs: Date.now() - start,
            });
        }
        catch (err) {
            return c.json({
                ok: true,
                reachable: false,
                latencyMs: Date.now() - start,
                error: err?.message ?? String(err),
            });
        }
        finally {
            clearTimeout(timer);
        }
    });
    app.put("/api/v1/projects/:kind/:name/config", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        const body = await c.req.json();
        const updated = await coordinator.saveProjectConfig(kind, c.req.param("name"), body);
        return c.json({ ok: true, ...updated });
    });
    app.post("/api/v1/projects/:kind/:name/start", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        await coordinator.startProject(kind, c.req.param("name"));
        return c.json({ ok: true });
    });
    app.post("/api/v1/projects/:kind/:name/stop", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        await coordinator.stopProject(kind, c.req.param("name"));
        return c.json({ ok: true });
    });
    app.post("/api/v1/projects/:kind/:name/restart", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        await coordinator.restartProject(kind, c.req.param("name"));
        return c.json({ ok: true });
    });
    app.post("/api/v1/projects/:kind/:name/reset-crash-loop", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        const body = await c.req.json().catch(() => ({ restart: true }));
        const shouldRestart = body.restart !== false;
        await coordinator.resetCrashLoop(kind, c.req.param("name"), shouldRestart);
        return c.json({ ok: true });
    });
    app.delete("/api/v1/projects/:kind/:name", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        await coordinator.deleteProject(kind, c.req.param("name"));
        return c.json({ ok: true });
    });
    // Logs & .log.zst archive reader
    app.get("/api/v1/projects/:kind/:name/logs/memory", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        const level = Number(c.req.query("level") ?? 0);
        const lines = Number(c.req.query("lines") ?? 300);
        const time = c.req.query("time") ? Number(c.req.query("time")) : -1;
        const events = await coordinator.getMemoryLogs(kind, c.req.param("name"), {
            level,
            lines,
            time,
        });
        return c.json({ ok: true, events });
    });
    app.get("/api/v1/projects/:kind/:name/logs/files", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        const categories = await coordinator.listLogFiles(kind, c.req.param("name"));
        return c.json({ ok: true, categories });
    });
    app.get("/api/v1/projects/:kind/:name/logs/files/:category/:file", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        const maxLines = Math.min(Number(c.req.query("lines") ?? 2000) || 2000, 10000);
        const res = await coordinator.readLogFileContent(kind, c.req.param("name"), c.req.param("category"), c.req.param("file"), maxLines);
        return c.json({ ok: true, ...res });
    });
    // Notices
    app.get("/api/v1/notices", async (c) => {
        const notices = await coordinator.listAllNotices();
        return c.json({ ok: true, notices });
    });
    app.post("/api/v1/notices/:kind/:name/:id/handle", async (c) => {
        const kind = parseKindParam(c.req.param("kind"));
        const body = await c.req.json();
        const res = await coordinator.handleNotice(kind, c.req.param("name"), c.req.param("id"), body);
        return c.json({ ok: true, ...res });
    });
    // Topology
    app.get("/api/v1/topology", async (c) => {
        const topology = await coordinator.buildTopologyGraph();
        return c.json({ ok: true, topology });
    });
    app.post("/api/v1/topology/link", async (c) => {
        const body = await c.req.json();
        const topology = await coordinator.linkTopologyProjects(body.implName, body.appName);
        return c.json({ ok: true, topology });
    });
    app.post("/api/v1/topology/unlink", async (c) => {
        const body = await c.req.json();
        const topology = await coordinator.unlinkTopologyEdge(body.clientKey, body.rawPath);
        return c.json({ ok: true, topology });
    });
    // Plugins & Git Market
    app.get("/api/v1/plugins", async (c) => {
        const plugins = await coordinator.listPlugins();
        return c.json({ ok: true, plugins });
    });
    app.get("/api/v1/plugins/market", async (c) => {
        const runtimeParam = c.req.query("runtime")?.toLowerCase();
        const runtime = runtimeParam === "typescript" || runtimeParam === "rust" ? runtimeParam : undefined;
        const kindParam = c.req.query("kind")?.toLowerCase();
        const kind = kindParam === "impl" || kindParam === "app" ? kindParam : undefined;
        const q = c.req.query("q")?.trim() || undefined;
        const catalog = await coordinator.listPluginMarket({ runtime, kind, q });
        return c.json({
            ok: true,
            catalog,
            ...(coordinator.lastRemoteRegistryWarning
                ? { remoteRegistryWarning: coordinator.lastRemoteRegistryWarning }
                : {}),
        });
    });
    app.post("/api/v1/plugins/install-git", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.installGitPlugin(body);
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/plugins/:name/check-update", async (c) => {
        const res = await coordinator.checkPluginUpdate(c.req.param("name"));
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/plugins/:name/update-git", async (c) => {
        const body = await c.req
            .json()
            .catch(() => ({ resetToRemote: false, build: false }));
        const res = await coordinator.updateGitPlugin(c.req.param("name"), body);
        return c.json({ ok: true, ...res });
    });
    app.delete("/api/v1/plugins/:name", async (c) => {
        const forceQuery = c.req.query("force") === "true";
        const body = await c.req.json().catch(() => ({ force: false }));
        const res = await coordinator.uninstallPlugin(c.req.param("name"), {
            force: forceQuery || Boolean(body.force),
        });
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/plugins/scaffold", async (c) => {
        const body = await c.req.json();
        const plugins = await coordinator.scaffoldPlugin(body);
        return c.json({ ok: true, plugins });
    });
    app.post("/api/v1/plugins/:name/build", async (c) => {
        const plugins = await coordinator.buildWorkspacePlugin(c.req.param("name"));
        return c.json({ ok: true, plugins });
    });
    // Philia-App-AI Control-Plane Manager RPC Proxy
    app.get("/api/v1/ai/:instance/overview", async (c) => {
        const overview = await coordinator.callAiRpc(c.req.param("instance"), "ai.getOverview");
        return c.json({ ok: true, overview });
    });
    app.get("/api/v1/ai/:instance/telemetry", async (c) => {
        const limit = c.req.query("limit") ? Number(c.req.query("limit")) : undefined;
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.getTelemetrySummary", {
            limit,
        });
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/providers", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listProviders");
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/providers", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.upsertProvider", body);
        return c.json({ ok: true, ...res });
    });
    app.delete("/api/v1/ai/:instance/providers/:id", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.deleteProvider", {
            id: c.req.param("id"),
        });
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/providers/probe", async (c) => {
        const body = await c.req.json();
        const rawUrl = typeof body?.provider?.baseUrl === "string" ? body.provider.baseUrl.trim() : "";
        if (rawUrl) {
            await assertSafeOutboundUrl(rawUrl, ["http:", "https:"], {
                resolveDns: true,
                allowPrivate: Boolean(body?.provider?.allowLocalhost),
            });
        }
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.probeProvider", body);
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/routing", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.getRouting");
        return c.json({ ok: true, ...res });
    });
    app.put("/api/v1/ai/:instance/routing", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.saveRouting", body);
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/builtins", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.getBuiltinConfig");
        return c.json({ ok: true, ...res });
    });
    app.put("/api/v1/ai/:instance/builtins", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.saveBuiltinConfig", body);
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/presets", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listPresets");
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/presets/:id/apply", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.applyPreset", {
            id: c.req.param("id"),
        });
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/reminders", async (c) => {
        const scope = c.req.query("scope") || undefined;
        const status = c.req.query("status") || undefined;
        const limit = c.req.query("limit") ? Number(c.req.query("limit")) : undefined;
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listReminders", {
            scope,
            status,
            limit,
        });
        return c.json({ ok: true, ...res });
    });
    app.delete("/api/v1/ai/:instance/reminders/:id", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.deleteReminder", {
            id: c.req.param("id"),
        });
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/personas", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listPersonas");
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/personas/templates", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listPersonaTemplates");
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/personas/templates/:id/apply", async (c) => {
        const body = await c.req.json().catch(() => ({}));
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.applyPersonaTemplate", {
            ...body,
            templateId: c.req.param("id"),
        });
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/personas/bindings", async (c) => {
        const scopeType = c.req.query("scopeType") || undefined;
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listPersonaBindings", {
            scopeType,
        });
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/personas/bindings", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.setPersonaBinding", body);
        return c.json({ ok: true, ...res });
    });
    app.delete("/api/v1/ai/:instance/personas/bindings", async (c) => {
        const scopeType = c.req.query("scopeType") || "global";
        const scopeId = c.req.query("scopeId") || "default";
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.deletePersonaBinding", {
            scopeType,
            scopeId,
        });
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/personas", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.upsertPersona", body);
        return c.json({ ok: true, ...res });
    });
    app.delete("/api/v1/ai/:instance/personas/:id", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.deletePersona", {
            id: c.req.param("id"),
        });
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/dry-run", async (c) => {
        const body = await c.req.json();
        const result = await coordinator.callAiRpc(c.req.param("instance"), "ai.dryRunChat", {
            ...body,
            executeLlm: Boolean(body?.executeLlm),
        });
        return c.json({ ok: true, result });
    });
    app.get("/api/v1/ai/:instance/groups", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listGroupPolicies");
        return c.json({ ok: true, ...res });
    });
    app.put("/api/v1/ai/:instance/groups/:groupId", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.saveGroupPolicy", {
            ...body,
            groupId: c.req.param("groupId"),
        });
        return c.json({ ok: true, ...res });
    });
    app.delete("/api/v1/ai/:instance/groups/:groupId", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.deleteGroupPolicy", {
            groupId: c.req.param("groupId"),
        });
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/delegates", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listDelegates");
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/delegates", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.upsertDelegate", body);
        return c.json({ ok: true, ...res });
    });
    app.delete("/api/v1/ai/:instance/delegates/:id", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.deleteDelegate", {
            id: c.req.param("id"),
        });
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/capabilities", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.discoverPeerCapabilities");
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/mcp", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listMcpServers");
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/mcp", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.upsertMcpServer", body);
        return c.json({ ok: true, ...res });
    });
    app.delete("/api/v1/ai/:instance/mcp/:id", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.deleteMcpServer", {
            id: c.req.param("id"),
        });
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/mcp/:id/sync", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.syncMcpServer", {
            id: c.req.param("id"),
        });
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/skills", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listSkills");
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/skills", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.upsertSkill", body);
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/skills/:id/toggle", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.setSkillEnabled", {
            id: c.req.param("id"),
            enabled: Boolean(body.enabled),
        });
        return c.json({ ok: true, ...res });
    });
    app.delete("/api/v1/ai/:instance/skills/:id", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.deleteSkill", {
            id: c.req.param("id"),
        });
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/knowledge", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listKnowledge");
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/knowledge", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.upsertKnowledge", body);
        return c.json({ ok: true, ...res });
    });
    app.delete("/api/v1/ai/:instance/knowledge/:id", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.deleteKnowledge", {
            id: c.req.param("id"),
        });
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/knowledge/reindex", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.ragReindex");
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/memory", async (c) => {
        const scope = c.req.query("scope") || undefined;
        const status = c.req.query("status") || undefined;
        const kind = c.req.query("kind") || undefined;
        const limit = c.req.query("limit") ? Number(c.req.query("limit")) : undefined;
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listMemory", {
            scope,
            status,
            kind,
            limit,
        });
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/memory", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.upsertMemory", body);
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/memory/:id/status", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.setMemoryStatus", {
            id: c.req.param("id"),
            status: body.status,
        });
        return c.json({ ok: true, ...res });
    });
    app.delete("/api/v1/ai/:instance/memory/:id", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.deleteMemory", {
            id: c.req.param("id"),
        });
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/profiles", async (c) => {
        const scope = c.req.query("scope") || undefined;
        const userId = c.req.query("userId") || undefined;
        const limit = c.req.query("limit") ? Number(c.req.query("limit")) : undefined;
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listUserProfiles", {
            scope,
            userId,
            limit,
        });
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/profiles", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.upsertUserProfile", body);
        return c.json({ ok: true, ...res });
    });
    app.delete("/api/v1/ai/:instance/profiles", async (c) => {
        const scope = c.req.query("scope") || "";
        const userId = c.req.query("userId") || "";
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.deleteUserProfile", {
            scope,
            userId,
        });
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/relationships", async (c) => {
        const scope = c.req.query("scope") || undefined;
        const limit = c.req.query("limit") ? Number(c.req.query("limit")) : undefined;
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listRelationships", {
            scope,
            limit,
        });
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/relationships", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.upsertRelationship", body);
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/mood", async (c) => {
        const scope = c.req.query("scope") || "global_public";
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.getMoodState", {
            scope,
        });
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/stickers", async (c) => {
        const scope = c.req.query("scope") || undefined;
        const status = c.req.query("status") || undefined;
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listStickers", {
            scope,
            status,
        });
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/stickers/candidates", async (c) => {
        const scope = c.req.query("scope") || undefined;
        const status = c.req.query("status") || undefined;
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listStickerCandidates", {
            scope,
            status,
        });
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/stickers", async (c) => {
        const body = await c.req.json();
        const rawSource = typeof body?.urlOrPath === "string" ? body.urlOrPath.trim() : "";
        if (rawSource && !rawSource.startsWith("base64://") && !rawSource.startsWith("data:")) {
            await assertSafeOutboundUrl(rawSource, ["http:", "https:"], {
                resolveDns: true,
                allowPrivate: false,
            });
        }
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.upsertSticker", body);
        return c.json({ ok: true, ...res });
    });
    app.delete("/api/v1/ai/:instance/stickers/:id", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.deleteSticker", {
            id: c.req.param("id"),
        });
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/artifacts", async (c) => {
        const scope = c.req.query("scope") || undefined;
        const limit = c.req.query("limit") ? Number(c.req.query("limit")) : undefined;
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listArtifacts", {
            scope,
            limit,
        });
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/artifacts/:id/content", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.getArtifactContent", {
            id: c.req.param("id"),
        });
        const safeFilename = String(res.meta?.filename || "artifact.txt").replace(/["\r\n\\]/g, "_");
        const rawMime = String(res.meta?.mimeType || "text/plain; charset=utf-8");
        const isSafeInline = rawMime.startsWith("text/plain") ||
            rawMime.startsWith("application/json") ||
            rawMime === "image/png" ||
            rawMime === "image/jpeg" ||
            rawMime === "image/webp";
        const disposition = `${isSafeInline ? "inline" : "attachment"}; filename="${safeFilename}"`;
        const bodyBuf = res.meta?.encoding === "base64"
            ? Buffer.from(res.content, "base64")
            : Buffer.from(res.content, "utf8");
        return new Response(new Uint8Array(bodyBuf), {
            status: 200,
            headers: {
                "Content-Type": isSafeInline ? rawMime : "application/octet-stream",
                "Content-Disposition": disposition,
                "Content-Security-Policy": "sandbox; default-src 'none'",
                "X-Content-Type-Options": "nosniff",
                "Cache-Control": "no-store",
            },
        });
    });
    app.delete("/api/v1/ai/:instance/artifacts/:id", async (c) => {
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.deleteArtifact", {
            id: c.req.param("id"),
        });
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/approvals", async (c) => {
        const status = c.req.query("status") || undefined;
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listApprovals", {
            status,
        });
        return c.json({ ok: true, ...res });
    });
    app.post("/api/v1/ai/:instance/approvals/:id/resolve", async (c) => {
        const body = await c.req.json();
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.resolveApproval", {
            id: c.req.param("id"),
            approve: Boolean(body.approve),
            resolverId: "webui_admin",
            resolverRole: "owner",
        });
        return c.json({ ok: true, ...res });
    });
    app.get("/api/v1/ai/:instance/traces", async (c) => {
        const sessionId = c.req.query("sessionId") || undefined;
        const limit = c.req.query("limit") ? Number(c.req.query("limit")) : undefined;
        const res = await coordinator.callAiRpc(c.req.param("instance"), "ai.listTraces", {
            sessionId,
            limit,
        });
        return c.json({ ok: true, ...res });
    });
    // Full-Event Web TTY Chat Sandbox
    app.get("/api/v1/tty/state", c => c.json({ ok: true, tty: coordinator.getTtyState() }));
    app.get("/api/v1/tty/targets", async (c) => c.json({ ok: true, targets: await coordinator.listTtyTargets() }));
    app.post("/api/v1/tty/start", async (c) => {
        const body = await c.req.json().catch(() => undefined);
        return c.json({ ok: true, tty: await coordinator.startTtySandbox(body) });
    });
    app.post("/api/v1/tty/stop", async (c) => c.json({ ok: true, tty: await coordinator.stopTtySandbox() }));
    app.post("/api/v1/tty/clear", c => c.json({ ok: true, tty: coordinator.clearTtySandboxMessages() }));
    app.post("/api/v1/tty/send", async (c) => {
        const body = await c.req.json();
        return c.json({ ok: true, tty: await coordinator.sendTtySandboxMessage(body) });
    });
    app.post("/api/v1/tty/event", async (c) => {
        const body = await c.req.json();
        return c.json({ ok: true, tty: await coordinator.simulateTtySandboxEvent(body) });
    });
    // Static SPA serving (isolated strictly inside dist/)
    app.get("*", async (c) => {
        if (c.req.path.startsWith("/api/"))
            return c.json({ ok: false, error: "Not Found" }, 404);
        if (!fss.existsSync(staticDir)) {
            return c.text("Philia-WebUI static bundle not built yet. Run pnpm build:web first.", 503);
        }
        const reqRel = c.req.path === "/" ? "index.html" : c.req.path.replace(/^\/+/, "");
        const segs = reqRel.split("/").filter(Boolean);
        let targetPath = null;
        try {
            const candidate = await resolveConfinedPath(staticDir, ...segs);
            if (fss.existsSync(candidate) && fss.statSync(candidate).isFile()) {
                targetPath = candidate;
            }
        }
        catch {
            return c.text("Forbidden", 403);
        }
        if (!targetPath) {
            if (Path.extname(reqRel))
                return c.text("Not Found", 404);
            targetPath = Path.join(staticDir, "index.html");
            if (!fss.existsSync(targetPath))
                return c.text("index.html missing", 503);
        }
        const ext = Path.extname(targetPath).toLowerCase();
        const contentType = MIME_MAP[ext] ?? "application/octet-stream";
        const cacheControl = targetPath.includes(`${Path.sep}assets${Path.sep}`)
            ? "public, max-age=31536000, immutable"
            : "no-cache";
        const buf = await fs.readFile(targetPath);
        return new Response(buf, {
            status: 200,
            headers: {
                "Content-Type": contentType,
                "Cache-Control": cacheControl,
                "X-Content-Type-Options": "nosniff",
            },
        });
    });
    const server = createAdaptorServer({ fetch: app.fetch });
    const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 });
    const wsRoles = new WeakMap();
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(serverCfg.port, serverCfg.host, () => {
            server.off("error", reject);
            resolve();
        });
    });
    const boundPort = server.address().port;
    const clientLogSubs = new Map();
    const clientPacketSubs = new Map();
    const clientAiTraceSubs = new Map();
    const MAX_WS_BUFFERED_BYTES = 4 * 1024 * 1024;
    const sendWs = (ws, frame) => {
        if (ws.readyState !== WebSocket.OPEN)
            return;
        const isStreamBatch = frame.type === "log_batch" || frame.type === "packet_batch" || frame.type === "ai_trace_batch";
        if (isStreamBatch && ws.bufferedAmount > MAX_WS_BUFFERED_BYTES)
            return;
        ws.send(JSON.stringify(frame));
    };
    const unsubBroadcast = coordinator.onBroadcast(frame => {
        for (const ws of wss.clients) {
            if (ws.readyState !== WebSocket.OPEN)
                continue;
            const wsRole = wsRoles.get(ws) ?? "viewer";
            if (frame.type === "log_batch") {
                if (wsRole !== "admin")
                    continue;
                const subs = clientLogSubs.get(ws);
                if (!subs?.has(frame.projectKey))
                    continue;
            }
            else if (frame.type === "packet_batch") {
                if (wsRole !== "admin")
                    continue;
                const psubs = clientPacketSubs.get(ws);
                if (!psubs?.has(frame.projectKey))
                    continue;
            }
            else if (frame.type === "ai_trace_batch") {
                if (wsRole !== "admin")
                    continue;
                const tsubs = clientAiTraceSubs.get(ws);
                if (!tsubs?.has(frame.projectKey))
                    continue;
            }
            else if (frame.type === "tty_updated" || frame.type === "notices_updated") {
                if (wsRole !== "admin")
                    continue;
            }
            sendWs(ws, frame);
        }
    });
    server.on("upgrade", (req, socket, head) => {
        let pathname = "/";
        try {
            pathname = new URL(req.url ?? "/", "http://localhost").pathname;
        }
        catch {
            socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
            socket.destroy();
            return;
        }
        if (pathname !== "/api/v1/ws") {
            socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
            socket.destroy();
            return;
        }
        if (!auth.verifyWebSocketUpgrade(req, boundPort)) {
            socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
            socket.destroy();
            return;
        }
        const role = auth.getRequestRole({
            cookie: req.headers.cookie,
            authorization: req.headers.authorization,
        }) ?? "viewer";
        wss.handleUpgrade(req, socket, head, ws => {
            wsRoles.set(ws, role);
            wss.emit("connection", ws, req);
        });
    });
    wss.on("connection", async (ws) => {
        ws.on("error", () => { });
        const wsRole = wsRoles.get(ws) ?? "viewer";
        const subs = new Set();
        const psubs = new Set();
        clientLogSubs.set(ws, subs);
        clientPacketSubs.set(ws, psubs);
        const tsubs = new Set();
        clientAiTraceSubs.set(ws, tsubs);
        const [projects, notices] = await Promise.all([
            coordinator.listProjects(),
            wsRole === "admin" ? coordinator.listAllNotices() : Promise.resolve([]),
        ]);
        sendWs(ws, {
            type: "hello",
            bootId: coordinator.bootId,
            serverTime: Date.now(),
            projects,
            notices: wsRole === "admin" ? notices : [],
            tty: wsRole === "admin" ? coordinator.getTtyState() : createEmptyTtyState(),
        });
        ws.on("message", async (raw) => {
            let msg;
            try {
                msg = JSON.parse(String(raw));
            }
            catch {
                return;
            }
            if (msg.op === "ping") {
                sendWs(ws, { type: "pong", ts: Date.now() });
            }
            else if (msg.op === "subscribe_logs") {
                if (wsRole !== "admin") {
                    sendWs(ws, { type: "error", message: "Forbidden: 只读访客 (viewer) 无权订阅该数据流" });
                    return;
                }
                if (msg.projectKey && !subs.has(msg.projectKey)) {
                    subs.add(msg.projectKey);
                    await coordinator.subscribeProjectLogs(msg.projectKey, msg.level ?? 0);
                }
            }
            else if (msg.op === "unsubscribe_logs" && msg.projectKey && subs.has(msg.projectKey)) {
                subs.delete(msg.projectKey);
                await coordinator.unsubscribeProjectLogs(msg.projectKey);
            }
            else if (msg.op === "subscribe_packets") {
                if (wsRole !== "admin") {
                    sendWs(ws, { type: "error", message: "Forbidden: 只读访客 (viewer) 无权订阅该数据流" });
                    return;
                }
                if (msg.projectKey && !psubs.has(msg.projectKey)) {
                    psubs.add(msg.projectKey);
                    await coordinator.subscribeProjectPackets(msg.projectKey, msg.includeHeartbeat ?? false);
                }
            }
            else if (msg.op === "unsubscribe_packets" && msg.projectKey && psubs.has(msg.projectKey)) {
                psubs.delete(msg.projectKey);
                await coordinator.unsubscribeProjectPackets(msg.projectKey);
            }
            else if (msg.op === "subscribe_ai_trace") {
                if (wsRole !== "admin") {
                    sendWs(ws, { type: "error", message: "Forbidden: 只读访客 (viewer) 无权订阅该数据流" });
                    return;
                }
                if (msg.projectKey && !tsubs.has(msg.projectKey)) {
                    tsubs.add(msg.projectKey);
                    await coordinator.subscribeProjectAiTrace(msg.projectKey);
                }
            }
            else if (msg.op === "unsubscribe_ai_trace" && msg.projectKey && tsubs.has(msg.projectKey)) {
                tsubs.delete(msg.projectKey);
                await coordinator.unsubscribeProjectAiTrace(msg.projectKey);
            }
        });
        ws.on("close", () => {
            clientLogSubs.delete(ws);
            clientPacketSubs.delete(ws);
            for (const projectKey of subs) {
                coordinator.unsubscribeProjectLogs(projectKey).catch(() => { });
            }
            clientAiTraceSubs.delete(ws);
            for (const projectKey of psubs) {
                coordinator.unsubscribeProjectPackets(projectKey).catch(() => { });
            }
            for (const projectKey of tsubs) {
                coordinator.unsubscribeProjectAiTrace(projectKey).catch(() => { });
            }
            subs.clear();
            psubs.clear();
            tsubs.clear();
        });
    });
    const displayHost = formatDisplayHost(serverCfg.host);
    const url = `http://${displayHost}:${boundPort}`;
    const loginUrl = `${url}/?token=${encodeURIComponent(serverCfg.access_token)}`;
    return {
        url,
        loginUrl,
        host: serverCfg.host,
        port: boundPort,
        token: serverCfg.access_token,
        coordinator,
        auth,
        async close() {
            unsubBroadcast();
            for (const ws of wss.clients)
                ws.terminate();
            await new Promise(resolve => wss.close(() => resolve()));
            await new Promise(resolve => server.close(() => resolve()));
            await coordinator.shutdown();
        },
    };
}
export default startWebUiServer;
