import child_process from "node:child_process";
import fss from "node:fs";
import fs from "node:fs/promises";
import Path from "node:path";
import stream from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { ulid } from "ulid";
import YAML from "yaml";
import { getFallbackProjectSchema, normalizeConfigWithSchema, redactConfigSecrets, restoreRedactedSecrets, SECRET_MASK, validateConfigSchema, } from "../shared/schema.js";
import { HttpError, safeOutboundFetch } from "./auth.js";
import { computeOverlongUdsCandidates, connectManagerRpc, tryLoadHostPhilia, } from "./host-bridge.js";
import { assertSafeSegment, computeConfigHash, resolveConfinedPath, writeYamlAtomicPreservingComments, } from "./yaml-store.js";
const execFileAsync = promisify(child_process.execFile);
const OFFICIAL_PLUGIN_MARKET = [
    {
        id: "Philia-Impl-ICQQ",
        name: "Philia-Impl-ICQQ",
        repoUrl: "https://github.com/TRSSo/Philia-Impl-ICQQ.git",
        runtime: "typescript",
        kinds: ["impl"],
        description: "ICQQ 协议实现端适配器，支持二维码、滑块验证与设备锁短信交互通知登录",
        official: true,
    },
    {
        id: "Philia-Impl-QQBot",
        name: "Philia-Impl-QQBot",
        repoUrl: "https://github.com/TRSSo/Philia-Impl-QQBot.git",
        runtime: "typescript",
        kinds: ["impl"],
        description: "腾讯 QQ 开放平台官方机器人原生实现端，支持 Webhook Ed25519 与 WebSocket 双模式，覆盖群聊、单聊与频道",
        official: true,
    },
    {
        id: "Philia-App-AI",
        name: "Philia-App-AI",
        repoUrl: "https://github.com/TRSSo/Philia-App-AI.git",
        runtime: "typescript",
        kinds: ["app"],
        description: "官方多模型智能体与跨插件能力编排插件，内置联网深读、定时提醒、多模态面板识图直发、四级隔离记忆与 MCP 网关",
        official: true,
    },
    {
        id: "Philia-App-Yunzai",
        name: "Philia-App-Yunzai",
        repoUrl: "https://github.com/TRSSo/Philia-App-Yunzai.git",
        runtime: "typescript",
        kinds: ["app"],
        description: "TRSS-Yunzai 云崽桥接与托管器，支持一键自动安装守护或连接外部 Yunzai",
        official: true,
    },
    {
        id: "philia-rs-app-gscore",
        name: "philia-rs-app-gscore",
        repoUrl: "https://github.com/TRSSo/philia-rs-app-gscore.git",
        runtime: "rust",
        kinds: ["app"],
        description: "GsCore 桥接与托管器，支持连接外部实例或一键自动安装守护",
        official: true,
    },
    {
        id: "Philia-App-Template",
        name: "Philia-App-Template",
        repoUrl: "https://github.com/TRSSo/Philia-App-Template.git",
        runtime: "typescript",
        kinds: ["app"],
        description: "TypeScript 模块化应用端插件模板，支持子插件热重载与 Draft 2020-12 配置声明",
        official: true,
    },
    {
        id: "philia-rs-app-template",
        name: "philia-rs-app-template",
        repoUrl: "https://github.com/TRSSo/philia-rs-app-template.git",
        runtime: "rust",
        kinds: ["app"],
        description: "Rust 原生高性能应用端插件工程模板，内置命令行 export-schema 与多协议支持",
        official: true,
    },
    {
        id: "Philia-WebUI",
        name: "Philia-WebUI",
        repoUrl: "https://github.com/TRSSo/Philia-WebUI.git",
        runtime: "typescript",
        kinds: ["app"],
        description: "Philia 通用聊天应用框架 WebUI 可视化管理控制台，支持多实例运维、拓扑与 PWA",
        official: true,
    },
];
function normalizeManifestKinds(rawTypeOrRole) {
    const norm = String(rawTypeOrRole ?? "")
        .trim()
        .toLowerCase();
    if (norm === "impl")
        return ["impl"];
    if (norm === "both" || norm === "all" || norm === "app,impl" || norm === "impl,app") {
        return ["impl", "app"];
    }
    return ["app"];
}
async function readPluginManifestFromDir(pDir) {
    for (const name of ["philia.yml", "philia.yaml"]) {
        const f = Path.join(pDir, name);
        if (fss.existsSync(f)) {
            const parsed = YAML.parse(await fs.readFile(f, "utf8").catch(() => ""));
            if (parsed && typeof parsed === "object")
                return parsed;
        }
    }
    const jsonFile = Path.join(pDir, "philia.json");
    if (fss.existsSync(jsonFile)) {
        try {
            const parsed = JSON.parse(await fs.readFile(jsonFile, "utf8"));
            if (parsed && typeof parsed === "object")
                return parsed;
        }
        catch { }
    }
    const pkgFile = Path.join(pDir, "package.json");
    if (fss.existsSync(pkgFile)) {
        try {
            const pkg = JSON.parse(await fs.readFile(pkgFile, "utf8"));
            if (pkg?.philia && typeof pkg.philia === "object")
                return pkg.philia;
        }
        catch { }
    }
    return {};
}
const CRASH_LOOP_WINDOW_MS = 120_000;
const CRASH_LOOP_MAX_ATTEMPTS = 5;
const MARKET_CACHE_TTL_MS = 5 * 60_000;
const METRICS_HISTORY_CAPACITY = 360;
const METRICS_SAMPLE_INTERVAL_MS = 10_000;
function normalizeLoopbackHost(host) {
    const clean = host
        .trim()
        .replace(/^\[|\]$/g, "")
        .toLowerCase();
    if (!clean || clean === "0.0.0.0" || clean === "::" || clean === "::1" || clean === "localhost") {
        return "127.0.0.1";
    }
    return clean;
}
function stripLocalRpcPrefix(raw) {
    let s = raw.trim();
    if (s.startsWith("\0"))
        s = s.slice(1);
    if (s.startsWith("unix://"))
        s = s.slice(7);
    else if (s.startsWith("file://")) {
        try {
            const u = new URL(s);
            s = decodeURIComponent(u.pathname);
            if (/^\/[A-Za-z]:[\\/]/.test(s))
                s = s.slice(1);
        }
        catch {
            s = s.slice(7);
        }
    }
    else if (s.startsWith("\\\\?\\pipe\\") || s.startsWith("\\\\.\\pipe\\")) {
        s = s.slice(9);
    }
    return s;
}
function parseWsOrHttpEndpoint(rawVal, defaultScheme = "ws") {
    if (typeof rawVal === "number" && Number.isInteger(rawVal) && rawVal >= 0 && rawVal <= 65535) {
        const base = `${defaultScheme}://127.0.0.1:${rawVal}`;
        return { display: base, tokens: [base, `${defaultScheme}-port:${rawVal}`], port: rawVal };
    }
    if (typeof rawVal !== "string" || !rawVal.trim())
        return null;
    const s = rawVal.trim();
    if (/^\d+$/.test(s)) {
        const p = Number(s);
        const base = `${defaultScheme}://127.0.0.1:${p}`;
        return { display: base, tokens: [base, `${defaultScheme}-port:${p}`], port: p };
    }
    const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s) ? s : `${defaultScheme}://${s}`;
    try {
        const u = new URL(withScheme);
        const scheme = u.protocol === "wss:" || u.protocol === "https:" ? defaultScheme : defaultScheme;
        const host = normalizeLoopbackHost(u.hostname);
        const port = u.port
            ? Number(u.port)
            : u.protocol === "wss:" || u.protocol === "https:"
                ? 443
                : 80;
        let pathEnd = u.pathname.length;
        while (pathEnd > 0 && u.pathname.charCodeAt(pathEnd - 1) === 47)
            pathEnd--;
        const cleanPath = u.pathname.slice(0, pathEnd);
        const canonical = `${scheme}://${host}:${port}${cleanPath}`;
        const tokens = [canonical];
        if (!cleanPath && host === "127.0.0.1") {
            tokens.push(`${defaultScheme}-port:${port}`);
        }
        return { display: canonical, tokens, port };
    }
    catch {
        return null;
    }
}
function isNonRpcServiceConfig(typeName, cfg) {
    if (cfg?.philia && typeof cfg.philia === "object")
        return false;
    return typeName.toLowerCase() === "philia-webui";
}
export class WorkspaceCoordinator {
    workspaceRoot;
    bootId = ulid();
    hostMods = null;
    runtimes = new Map();
    listeners = new Set();
    logBatchBuffers = new Map();
    logFlushTimer;
    packetBatchBuffers = new Map();
    packetFlushTimer;
    aiTraceBatchBuffers = new Map();
    aiTraceFlushTimer;
    pollTimer;
    metricsTimer;
    zstdActiveCount = 0;
    selfProjectKey;
    autoRestart;
    alertWebhookUrl;
    pluginRegistryUrl;
    allowPrivateOutbound;
    outboundLookupFn;
    restartBaseDelayMs;
    shuttingDown = false;
    lastRemoteRegistryWarning;
    remoteMarketCache;
    // Embedded Web TTY Sandbox state
    ttyImpl = null;
    ttyInstanceId = ulid();
    ttyMessages = [];
    ttyPendingRequests = [];
    ttyRunning = false;
    ttyListenPath = "";
    ttyWsPort;
    ttyRole = "Server";
    ttyTransport = "Socket";
    ttyTargetKey;
    ttyTargetEndpoint;
    ttyLastError;
    ttyLastOpenCount = 0;
    updateSettings(patch) {
        if (patch.autoRestart !== undefined) {
            this.autoRestart = Boolean(patch.autoRestart);
        }
        if ("alertWebhookUrl" in patch) {
            this.alertWebhookUrl = patch.alertWebhookUrl?.trim() || undefined;
        }
        if ("pluginRegistryUrl" in patch) {
            const next = patch.pluginRegistryUrl?.trim() || undefined;
            if (next !== this.pluginRegistryUrl) {
                this.pluginRegistryUrl = next;
                this.remoteMarketCache = undefined;
                this.lastRemoteRegistryWarning = undefined;
            }
        }
    }
    constructor(workspaceRoot, opts) {
        this.workspaceRoot = workspaceRoot;
        this.selfProjectKey = opts?.selfProjectKey;
        this.autoRestart = Boolean(opts?.autoRestart);
        this.alertWebhookUrl = opts?.alertWebhookUrl?.trim() || undefined;
        this.pluginRegistryUrl = opts?.pluginRegistryUrl?.trim() || undefined;
        this.allowPrivateOutbound = Boolean(opts?.allowPrivateOutbound);
        this.outboundLookupFn = opts?.outboundLookupFn;
        this.restartBaseDelayMs =
            typeof opts?.restartBaseDelayMs === "number" && opts.restartBaseDelayMs > 0
                ? opts.restartBaseDelayMs
                : 1000;
    }
    async init() {
        this.hostMods = await tryLoadHostPhilia(this.workspaceRoot);
        await fs.mkdir(Path.join(this.workspaceRoot, "Project", "Impl"), { recursive: true });
        await fs.mkdir(Path.join(this.workspaceRoot, "Project", "App"), { recursive: true });
        await this.syncAllProjects();
        this.pollTimer = setInterval(() => {
            this.syncAllProjects()
                .then(projects => this.emit({ type: "projects_updated", projects }))
                .catch(() => { });
            if (this.ttyRunning) {
                const curOpen = this.countOpenTtyClients();
                if (curOpen !== this.ttyLastOpenCount) {
                    this.ttyLastOpenCount = curOpen;
                    this.emit({ type: "tty_updated", tty: this.getTtyState() });
                }
            }
        }, 3000);
        this.pollTimer.unref?.();
        this.metricsTimer = setInterval(() => {
            for (const rec of this.runtimes.values()) {
                if (rec.conn?.open) {
                    this.sampleRuntimeMetrics(rec).catch(() => { });
                }
            }
        }, METRICS_SAMPLE_INTERVAL_MS);
        this.metricsTimer.unref?.();
    }
    async shutdown() {
        this.shuttingDown = true;
        if (this.pollTimer)
            clearInterval(this.pollTimer);
        if (this.metricsTimer)
            clearInterval(this.metricsTimer);
        if (this.logFlushTimer)
            clearTimeout(this.logFlushTimer);
        if (this.packetFlushTimer)
            clearTimeout(this.packetFlushTimer);
        if (this.aiTraceFlushTimer)
            clearTimeout(this.aiTraceFlushTimer);
        for (const r of this.runtimes.values()) {
            if (r.restartTimer) {
                clearTimeout(r.restartTimer);
                r.restartTimer = undefined;
            }
        }
        await this.stopTtySandbox().catch(() => { });
        await Promise.allSettled([...this.runtimes.values()].map(r => r.conn?.close()));
        this.runtimes.clear();
    }
    async sendAlertWebhook(event, payload) {
        if (!this.alertWebhookUrl)
            return false;
        try {
            const targetUrl = this.alertWebhookUrl.trim();
            const lower = targetUrl.toLowerCase();
            const isBark = lower.includes("api.day.app") || lower.includes("/bark/");
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5000);
            timer.unref?.();
            try {
                const outboundOpts = {
                    allowPrivate: this.allowPrivateOutbound,
                    lookupFn: this.outboundLookupFn,
                };
                if (isBark) {
                    let baseEnd = targetUrl.length;
                    while (baseEnd > 0 && targetUrl.charCodeAt(baseEnd - 1) === 47)
                        baseEnd--;
                    const cleanBase = targetUrl.slice(0, baseEnd);
                    const barkUrl = `${cleanBase}/${encodeURIComponent(payload.title)}/${encodeURIComponent(payload.body)}`;
                    await safeOutboundFetch(barkUrl, { method: "GET", redirect: "manual", signal: controller.signal }, outboundOpts);
                }
                else {
                    await safeOutboundFetch(targetUrl, {
                        method: "POST",
                        redirect: "manual",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                            event,
                            title: payload.title,
                            body: payload.body,
                            ...(payload.projectKey ? { projectKey: payload.projectKey } : {}),
                            ...(payload.noticeId ? { noticeId: payload.noticeId } : {}),
                            timestamp: Date.now(),
                        }),
                        signal: controller.signal,
                    }, outboundOpts);
                }
                return true;
            }
            finally {
                clearTimeout(timer);
            }
        }
        catch {
            return false;
        }
    }
    handleUnexpectedDisconnect(rec) {
        if (this.shuttingDown || rec.userStopped)
            return;
        if (rec.transientState === "STOPPING" || rec.transientState === "RESTARTING")
            return;
        if (this.selfProjectKey && rec.key === this.selfProjectKey)
            return;
        if (!this.autoRestart)
            return;
        const now = Date.now();
        rec.restartAttempts = rec.restartAttempts.filter(ts => now - ts < CRASH_LOOP_WINDOW_MS);
        if (rec.restartAttempts.length >= CRASH_LOOP_MAX_ATTEMPTS) {
            rec.transientState = "CRASH_LOOP";
            rec.lastError = `异常掉线自动重启已熔断（${Math.round(CRASH_LOOP_WINDOW_MS / 1000)}s 内连续失败 ${CRASH_LOOP_MAX_ATTEMPTS} 次）`;
            this.broadcastProjectsSnapshot().catch(() => { });
            this.sendAlertWebhook("crash_loop", {
                title: `Philia 崩溃熔断: ${rec.key}`,
                body: rec.lastError,
                projectKey: rec.key,
            }).catch(() => { });
            return;
        }
        rec.restartAttempts.push(now);
        const attempt = rec.restartAttempts.length;
        const backoffMs = Math.min(30_000, this.restartBaseDelayMs * 2 ** (attempt - 1));
        rec.transientState = "RESTARTING";
        rec.lastError = `连接意外断开，将于 ${(backoffMs / 1000).toFixed(1)}s 后尝试第 ${attempt}/${CRASH_LOOP_MAX_ATTEMPTS} 次自动拉起`;
        this.broadcastProjectsSnapshot().catch(() => { });
        if (rec.restartTimer)
            clearTimeout(rec.restartTimer);
        rec.restartTimer = setTimeout(() => {
            rec.restartTimer = undefined;
            if (this.shuttingDown || rec.userStopped)
                return;
            this.startProject(rec.kind, rec.instanceName).catch(err => {
                rec.transientState = "ERROR";
                rec.lastError = `自动重启失败: ${err?.message ?? String(err)}`;
                this.broadcastProjectsSnapshot().catch(() => { });
            });
        }, backoffMs);
        rec.restartTimer.unref?.();
    }
    onBroadcast(cb) {
        this.listeners.add(cb);
        return () => this.listeners.delete(cb);
    }
    emit(frame) {
        for (const fn of this.listeners) {
            try {
                fn(frame);
            }
            catch { }
        }
    }
    workspacePluginDirs() {
        return [Path.join(this.workspaceRoot, "plugin"), Path.join(this.workspaceRoot, "plugins")];
    }
    projectDir(kind, instanceName) {
        assertSafeSegment(instanceName, "项目名");
        return Path.join(this.workspaceRoot, "Project", kind === "impl" ? "Impl" : "App", instanceName);
    }
    projectKey(kind, instanceName) {
        return `${kind === "impl" ? "Impl" : "App"}/${instanceName}`;
    }
    ensureRuntimeRecord(kind, instanceName) {
        const key = this.projectKey(kind, instanceName);
        let rec = this.runtimes.get(key);
        if (!rec) {
            rec = {
                key,
                kind,
                instanceName,
                dir: this.projectDir(kind, instanceName),
                logSubCount: 0,
                followingRpc: false,
                packetSubCount: 0,
                followingPacketsRpc: false,
                includeHeartbeatPackets: false,
                aiTraceSubCount: 0,
                followingAiTraceRpc: false,
                metricsHistory: [],
                errorPacketCount: 0,
                rpcDurationsMs: [],
                restartAttempts: [],
                mutex: Promise.resolve(),
            };
            this.runtimes.set(key, rec);
        }
        return rec;
    }
    runWithProjectLock(rec, task) {
        const next = rec.mutex.then(task, task);
        rec.mutex = next.then(() => undefined, () => undefined);
        return next;
    }
    async attachManagerSocketIfRunning(rec) {
        if (rec.conn?.open)
            return true;
        try {
            const conn = await connectManagerRpc(rec.dir, this.hostMods);
            rec.conn = conn;
            rec.userStopped = false;
            if (!rec.activeConfigHash) {
                const cfg = await this.readRawConfigObj(rec.dir);
                if (cfg)
                    rec.activeConfigHash = computeConfigHash(cfg);
            }
            conn.onPush("newNotice", (notice) => {
                this.broadcastNoticesSnapshot().catch(() => { });
                this.broadcastProjectsSnapshot().catch(() => { });
                if (notice &&
                    typeof notice === "object" &&
                    (notice.priority === "urgent" || notice.kind === "qr" || notice.kind === "captcha")) {
                    this.sendAlertWebhook("notice", {
                        title: `Philia 紧急通知: ${rec.key}`,
                        body: String(notice.name ?? notice.desc ?? notice.kind ?? "需要人工处理"),
                        projectKey: rec.key,
                        noticeId: typeof notice.id === "string" ? notice.id : undefined,
                    }).catch(() => { });
                }
            });
            conn.onPush("updateNotice", () => {
                this.broadcastNoticesSnapshot().catch(() => { });
            });
            conn.onPush("resolveNotice", () => {
                this.broadcastNoticesSnapshot().catch(() => { });
                this.broadcastProjectsSnapshot().catch(() => { });
            });
            conn.onPush("receiveLog", (ev) => {
                this.enqueueLogEvent(rec.key, ev);
            });
            conn.onPush("receivePacket", (pkt) => {
                this.enqueuePacketEvent(rec.key, pkt);
            });
            conn.onPush("receiveAiTrace", (ev) => {
                this.enqueueAiTraceEvent(rec.key, ev);
            });
            conn.onClose(() => {
                if (rec.conn === conn) {
                    rec.conn = undefined;
                    rec.activeConfigHash = undefined;
                    rec.followingRpc = false;
                    rec.followingPacketsRpc = false;
                    rec.followingAiTraceRpc = false;
                    rec.latestMetrics = undefined;
                    rec.lastMetricsSample = undefined;
                    this.broadcastProjectsSnapshot().catch(() => { });
                    this.broadcastNoticesSnapshot().catch(() => { });
                    this.handleUnexpectedDisconnect(rec);
                }
            });
            if (rec.logSubCount > 0 && !rec.followingRpc) {
                rec.followingRpc = true;
                await conn.call("followLog", { level: 0, handle: "receiveLog" }).catch(() => { });
            }
            if (rec.packetSubCount > 0 && !rec.followingPacketsRpc) {
                rec.followingPacketsRpc = true;
                await conn
                    .call("followPackets", {
                    handle: "receivePacket",
                    includeHeartbeat: rec.includeHeartbeatPackets,
                })
                    .catch(() => { });
            }
            if (rec.aiTraceSubCount > 0 && !rec.followingAiTraceRpc) {
                rec.followingAiTraceRpc = true;
                await conn.call("ai.followTrace", { handle: "receiveAiTrace" }).catch(() => { });
            }
            return true;
        }
        catch {
            rec.conn = undefined;
            rec.followingRpc = false;
            rec.followingPacketsRpc = false;
            rec.followingAiTraceRpc = false;
            return false;
        }
    }
    enqueueLogEvent(projectKey, ev) {
        if (!ev || typeof ev !== "object")
            return;
        const item = {
            projectKey,
            name: String(ev.name ?? "Philia"),
            time: typeof ev.time === "number" ? ev.time : Date.now(),
            level: typeof ev.level === "number" ? ev.level : 3,
            data: Array.isArray(ev.data) ? ev.data.map(String) : [String(ev.data ?? "")],
        };
        let list = this.logBatchBuffers.get(projectKey);
        if (!list) {
            list = [];
            this.logBatchBuffers.set(projectKey, list);
        }
        list.push(item);
        if (!this.logFlushTimer) {
            this.logFlushTimer = setTimeout(() => {
                this.logFlushTimer = undefined;
                for (const [k, events] of this.logBatchBuffers) {
                    if (events.length)
                        this.emit({ type: "log_batch", projectKey: k, events });
                }
                this.logBatchBuffers.clear();
            }, 25);
        }
    }
    enqueuePacketEvent(projectKey, pkt) {
        if (!pkt || typeof pkt !== "object")
            return;
        const item = {
            projectKey,
            id: String(pkt.id ?? ulid()),
            ts: typeof pkt.ts === "number" ? pkt.ts : Date.now(),
            peerId: String(pkt.peerId ?? "peer"),
            ...(pkt.peerName ? { peerName: String(pkt.peerName) } : {}),
            direction: pkt.direction === "tx" ? "tx" : "rx",
            kind: pkt.kind === "response" || pkt.kind === "error" ? pkt.kind : "request",
            method: String(pkt.method ?? "unknown"),
            ...(typeof pkt.durationMs === "number" ? { durationMs: pkt.durationMs } : {}),
            sizeBytes: Number(pkt.sizeBytes ?? 0),
            previewJson: String(pkt.previewJson ?? ""),
        };
        const rec = this.runtimes.get(projectKey);
        if (rec) {
            if (item.kind === "error")
                rec.errorPacketCount++;
            if (typeof item.durationMs === "number" && Number.isFinite(item.durationMs)) {
                rec.rpcDurationsMs.push(item.durationMs);
                if (rec.rpcDurationsMs.length > 500) {
                    rec.rpcDurationsMs.splice(0, rec.rpcDurationsMs.length - 500);
                }
            }
        }
        let list = this.packetBatchBuffers.get(projectKey);
        if (!list) {
            list = [];
            this.packetBatchBuffers.set(projectKey, list);
        }
        list.push(item);
        if (!this.packetFlushTimer) {
            this.packetFlushTimer = setTimeout(() => {
                this.packetFlushTimer = undefined;
                for (const [k, packets] of this.packetBatchBuffers) {
                    if (packets.length)
                        this.emit({ type: "packet_batch", projectKey: k, packets });
                }
                this.packetBatchBuffers.clear();
            }, 40);
        }
    }
    async subscribeProjectLogs(projectKey, level = 0) {
        const rec = this.runtimes.get(projectKey);
        if (!rec)
            return;
        rec.logSubCount++;
        if (rec.conn?.open && !rec.followingRpc) {
            rec.followingRpc = true;
            await rec.conn.call("followLog", { level, handle: "receiveLog" }).catch(() => { });
        }
    }
    async unsubscribeProjectLogs(projectKey) {
        const rec = this.runtimes.get(projectKey);
        if (!rec)
            return;
        rec.logSubCount = Math.max(0, rec.logSubCount - 1);
        if (rec.logSubCount === 0 && rec.conn?.open && rec.followingRpc) {
            rec.followingRpc = false;
            await rec.conn.call("unfollowLog").catch(() => { });
        }
    }
    async subscribeProjectPackets(projectKey, includeHeartbeat = false) {
        const rec = this.runtimes.get(projectKey);
        if (!rec)
            return;
        rec.packetSubCount++;
        rec.includeHeartbeatPackets = rec.includeHeartbeatPackets || includeHeartbeat;
        await this.attachManagerSocketIfRunning(rec);
        if (rec.conn?.open && !rec.followingPacketsRpc) {
            rec.followingPacketsRpc = true;
            await rec.conn
                .call("followPackets", {
                handle: "receivePacket",
                includeHeartbeat: rec.includeHeartbeatPackets,
            })
                .catch(() => { });
        }
    }
    async unsubscribeProjectPackets(projectKey) {
        const rec = this.runtimes.get(projectKey);
        if (!rec)
            return;
        rec.packetSubCount = Math.max(0, rec.packetSubCount - 1);
        if (rec.packetSubCount === 0) {
            rec.includeHeartbeatPackets = false;
            if (rec.conn?.open && rec.followingPacketsRpc) {
                rec.followingPacketsRpc = false;
                await rec.conn.call("unfollowPackets").catch(() => { });
            }
        }
    }
    enqueueAiTraceEvent(projectKey, ev) {
        if (!ev || typeof ev !== "object")
            return;
        const validStages = new Set([
            "route",
            "context",
            "llm",
            "tool",
            "delegate",
            "artifact",
            "reply",
            "error",
        ]);
        const rawStage = String(ev.stage ?? "route");
        const item = {
            projectKey,
            id: String(ev.id ?? ulid()),
            ts: typeof ev.ts === "number" ? ev.ts : Date.now(),
            sessionId: String(ev.sessionId ?? "default"),
            scene: String(ev.scene ?? "default"),
            stage: (validStages.has(rawStage) ? rawStage : "route"),
            summary: String(ev.summary ?? ""),
            ...(typeof ev.durationMs === "number" ? { durationMs: ev.durationMs } : {}),
            ...(ev.providerId ? { providerId: String(ev.providerId) } : {}),
            ...(ev.model ? { model: String(ev.model) } : {}),
            ...(ev.tokenUsage && typeof ev.tokenUsage === "object" ? { tokenUsage: ev.tokenUsage } : {}),
            ...(ev.payloadJson ? { payloadJson: String(ev.payloadJson) } : {}),
        };
        let list = this.aiTraceBatchBuffers.get(projectKey);
        if (!list) {
            list = [];
            this.aiTraceBatchBuffers.set(projectKey, list);
        }
        list.push(item);
        if (!this.aiTraceFlushTimer) {
            this.aiTraceFlushTimer = setTimeout(() => {
                this.aiTraceFlushTimer = undefined;
                for (const [k, traces] of this.aiTraceBatchBuffers) {
                    if (traces.length)
                        this.emit({ type: "ai_trace_batch", projectKey: k, traces });
                }
                this.aiTraceBatchBuffers.clear();
            }, 40);
        }
    }
    async subscribeProjectAiTrace(projectKey) {
        const rec = this.runtimes.get(projectKey);
        if (!rec)
            return;
        rec.aiTraceSubCount++;
        await this.attachManagerSocketIfRunning(rec);
        if (rec.conn?.open && !rec.followingAiTraceRpc) {
            rec.followingAiTraceRpc = true;
            await rec.conn.call("ai.followTrace", { handle: "receiveAiTrace" }).catch(() => { });
        }
    }
    async unsubscribeProjectAiTrace(projectKey) {
        const rec = this.runtimes.get(projectKey);
        if (!rec)
            return;
        rec.aiTraceSubCount = Math.max(0, rec.aiTraceSubCount - 1);
        if (rec.aiTraceSubCount === 0 && rec.conn?.open && rec.followingAiTraceRpc) {
            rec.followingAiTraceRpc = false;
            await rec.conn.call("ai.unfollowTrace").catch(() => { });
        }
    }
    async callAiRpc(instanceName, method, params) {
        const safeName = assertSafeSegment(instanceName, "AI 实例名称");
        const cfgFile = Path.join(this.projectDir("app", safeName), "config.yml");
        if (!fss.existsSync(cfgFile)) {
            throw new HttpError(404, `未找到 AI 应用实例 App/${safeName}`);
        }
        const rec = this.ensureRuntimeRecord("app", safeName);
        await this.attachManagerSocketIfRunning(rec);
        if (!rec.conn?.open) {
            throw new HttpError(503, `AI 实例 App/${safeName} 当前未运行，请先启动该实例`);
        }
        try {
            return await rec.conn.call(method, params);
        }
        catch (err) {
            const msg = err?.message ?? String(err);
            if (/timeout/i.test(msg)) {
                throw new HttpError(504, msg);
            }
            throw err;
        }
    }
    async sampleRuntimeMetrics(rec) {
        if (!rec.conn?.open) {
            rec.latestMetrics = undefined;
            rec.lastMetricsSample = undefined;
            return undefined;
        }
        try {
            const raw = await rec.conn.call("getMetrics");
            if (!raw || typeof raw !== "object")
                return rec.latestMetrics;
            const now = Date.now();
            const rxFrames = Number(raw.rxFrames ?? 0);
            const txFrames = Number(raw.txFrames ?? 0);
            const totalFrames = rxFrames + txFrames;
            const cpuUserMicros = typeof raw.cpuUserMicros === "number" ? raw.cpuUserMicros : undefined;
            const cpuSystemMicros = typeof raw.cpuSystemMicros === "number" ? raw.cpuSystemMicros : undefined;
            const cpuTotalMicros = (cpuUserMicros ?? 0) + (cpuSystemMicros ?? 0);
            let cpuPercent = rec.latestMetrics?.cpuPercent;
            let mps = rec.latestMetrics?.mps ?? 0;
            if (rec.lastMetricsSample) {
                const dtMs = now - rec.lastMetricsSample.ts;
                if (dtMs >= 200) {
                    const dFrames = Math.max(0, totalFrames - rec.lastMetricsSample.totalFrames);
                    mps = Math.round(((dFrames * 1000) / dtMs) * 10) / 10;
                    if (cpuUserMicros !== undefined || cpuSystemMicros !== undefined) {
                        const dCpuMicros = Math.max(0, cpuTotalMicros - rec.lastMetricsSample.cpuTotalMicros);
                        cpuPercent = Math.round((dCpuMicros / (dtMs * 1000)) * 1000) / 10;
                    }
                    rec.lastMetricsSample = { ts: now, cpuTotalMicros, totalFrames };
                }
            }
            else {
                rec.lastMetricsSample = { ts: now, cpuTotalMicros, totalFrames };
                if (cpuUserMicros !== undefined || cpuSystemMicros !== undefined) {
                    const upMs = Math.max(Number(raw.uptimeMs ?? 1), 1);
                    cpuPercent = Math.round((cpuTotalMicros / (upMs * 1000)) * 1000) / 10;
                }
            }
            const dto = {
                pid: Number(raw.pid ?? 0),
                startedAt: Number(raw.startedAt ?? now),
                uptimeMs: Number(raw.uptimeMs ?? 0),
                ...(typeof raw.rssBytes === "number" ? { rssBytes: raw.rssBytes } : {}),
                ...(typeof raw.heapUsedBytes === "number" ? { heapUsedBytes: raw.heapUsedBytes } : {}),
                ...(cpuUserMicros !== undefined ? { cpuUserMicros } : {}),
                ...(cpuSystemMicros !== undefined ? { cpuSystemMicros } : {}),
                ...(cpuPercent !== undefined ? { cpuPercent } : {}),
                mps,
                rxFrames,
                txFrames,
                inboundEvents: Number(raw.inboundEvents ?? 0),
                apiCalls: Number(raw.apiCalls ?? 0),
            };
            rec.latestMetrics = dto;
            const lastPoint = rec.metricsHistory[rec.metricsHistory.length - 1];
            if (!lastPoint || now - lastPoint.ts >= METRICS_SAMPLE_INTERVAL_MS - 500) {
                let p95RpcMs;
                if (rec.rpcDurationsMs.length > 0) {
                    const sorted = [...rec.rpcDurationsMs].sort((a, b) => a - b);
                    const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95));
                    p95RpcMs = Math.round(sorted[idx] * 10) / 10;
                    rec.rpcDurationsMs.length = 0;
                }
                rec.metricsHistory.push({
                    ts: now,
                    ...(dto.rssBytes !== undefined ? { rssBytes: dto.rssBytes } : {}),
                    ...(dto.cpuPercent !== undefined ? { cpuPercent: dto.cpuPercent } : {}),
                    mps: dto.mps ?? 0,
                    inboundEvents: dto.inboundEvents,
                    apiCalls: dto.apiCalls,
                    errorPackets: rec.errorPacketCount,
                    ...(p95RpcMs !== undefined ? { p95RpcMs } : {}),
                });
                if (rec.metricsHistory.length > METRICS_HISTORY_CAPACITY) {
                    rec.metricsHistory.splice(0, rec.metricsHistory.length - METRICS_HISTORY_CAPACITY);
                }
            }
            return dto;
        }
        catch {
            return rec.latestMetrics;
        }
    }
    async getProjectMetrics(kind, instanceName) {
        const rec = this.ensureRuntimeRecord(kind, instanceName);
        if (!(await this.attachManagerSocketIfRunning(rec)))
            return null;
        return (await this.sampleRuntimeMetrics(rec)) ?? null;
    }
    getProjectMetricsHistory(kind, instanceName, windowKey = "1h") {
        const key = this.projectKey(kind, instanceName);
        const rec = this.runtimes.get(key);
        if (!rec)
            return [];
        const cutoffMs = windowKey === "15m" ? 15 * 60_000 : 60 * 60_000;
        const minTs = Date.now() - cutoffMs;
        return rec.metricsHistory.filter(pt => pt.ts >= minTs);
    }
    async readRawConfigObj(dir) {
        const file = Path.join(dir, "config.yml");
        if (!fss.existsSync(file))
            return null;
        try {
            const parsed = YAML.parse(await fs.readFile(file, "utf8"));
            return parsed && typeof parsed === "object" ? parsed : null;
        }
        catch {
            return null;
        }
    }
    async findLocalPluginManifest(typeName) {
        for (const dirName of ["plugin", "plugins"]) {
            const pDir = Path.join(this.workspaceRoot, dirName, typeName);
            if (!fss.existsSync(pDir) || !fss.statSync(pDir).isDirectory())
                continue;
            const hasCargo = fss.existsSync(Path.join(pDir, "Cargo.toml"));
            const manifest = await readPluginManifestFromDir(pDir);
            return { dir: pDir, hasCargo, manifest };
        }
        return null;
    }
    async syncAllProjects() {
        if (this.hostMods?.ProjectRegistry?.refreshPlugins) {
            await this.hostMods.ProjectRegistry.refreshPlugins(this.workspacePluginDirs()).catch(() => { });
        }
        const seenKeys = new Set();
        for (const kind of ["impl", "app"]) {
            const base = Path.join(this.workspaceRoot, "Project", kind === "impl" ? "Impl" : "App");
            const entries = await fs.readdir(base, { withFileTypes: true }).catch(() => []);
            for (const ent of entries) {
                if (!ent.isDirectory())
                    continue;
                const cfgFile = Path.join(base, ent.name, "config.yml");
                if (!fss.existsSync(cfgFile))
                    continue;
                const rec = this.ensureRuntimeRecord(kind, ent.name);
                seenKeys.add(rec.key);
                await this.attachManagerSocketIfRunning(rec);
            }
        }
        for (const [k, rec] of this.runtimes) {
            if (!seenKeys.has(k)) {
                await rec.conn?.close().catch(() => { });
                this.runtimes.delete(k);
            }
        }
        return this.listProjects();
    }
    async listProjects() {
        const items = [];
        const sorted = [...this.runtimes.values()].sort((a, b) => a.kind === b.kind ? a.instanceName.localeCompare(b.instanceName) : a.kind === "impl" ? -1 : 1);
        for (const rec of sorted) {
            const cfg = (await this.readRawConfigObj(rec.dir)) ?? {};
            const diskHash = computeConfigHash(cfg);
            const isRunning = Boolean(rec.conn?.open);
            const dirty = Boolean(isRunning && rec.activeConfigHash && rec.activeConfigHash !== diskHash);
            let state = "STOPPED";
            if (rec.transientState === "STARTING" ||
                rec.transientState === "STOPPING" ||
                rec.transientState === "RESTARTING") {
                state = rec.transientState;
            }
            else if (isRunning) {
                state = dirty ? "RUNNING_DIRTY" : "RUNNING_CLEAN";
            }
            else if (rec.transientState === "CRASH_LOOP" || rec.transientState === "ERROR") {
                state = rec.transientState;
            }
            let noticeCount = 0;
            let metrics;
            if (rec.conn?.open) {
                const [cnt, sampled] = await Promise.all([
                    rec.conn.call("countNotice").catch(() => 0),
                    this.sampleRuntimeMetrics(rec),
                ]);
                noticeCount = Number(cnt) || 0;
                metrics = sampled;
            }
            const typeName = String(cfg.plugin ?? cfg.name ?? rec.instanceName);
            const pluginInfo = this.hostMods?.ProjectRegistry?.getPluginInfo?.(typeName);
            const localPlugin = !pluginInfo ? await this.findLocalPluginManifest(typeName) : null;
            const runtime = pluginInfo
                ? pluginInfo.runtime === "rust"
                    ? "rust"
                    : "typescript"
                : localPlugin
                    ? localPlugin.hasCargo || localPlugin.manifest.runtime === "rust"
                        ? "rust"
                        : "typescript"
                    : "builtin";
            const rpcPath = cfg.philia?.path;
            const rpcTarget = Array.isArray(rpcPath)
                ? rpcPath.join(", ")
                : rpcPath !== undefined
                    ? String(rpcPath)
                    : cfg.philia?.name;
            const isSelf = Boolean((this.selfProjectKey && rec.key === this.selfProjectKey) ||
                (typeName.toLowerCase() === "philia-webui" && metrics?.pid === process.pid));
            const rawCaps = pluginInfo?.manifest?.capabilities ?? localPlugin?.manifest?.capabilities;
            const capabilities = Array.isArray(rawCaps)
                ? rawCaps.map(String)
                : typeName.toLowerCase() === "philia-app-ai"
                    ? ["ai"]
                    : undefined;
            items.push({
                id: String(cfg.id ?? rec.key),
                kind: rec.kind,
                instanceName: rec.instanceName,
                typeName,
                runtime,
                state,
                noticeCount,
                rpcType: cfg.philia?.type,
                rpcRole: cfg.philia?.role,
                rpcTarget,
                dirtyConfig: dirty,
                ...(isSelf ? { isSelf: true } : {}),
                ...(rec.lastError ? { lastError: rec.lastError } : {}),
                ...(rec.restartAttempts.length > 0
                    ? { restartAttemptCount: rec.restartAttempts.length }
                    : {}),
                ...(metrics ? { metrics } : {}),
                ...(capabilities?.length ? { capabilities } : {}),
            });
        }
        return items;
    }
    async broadcastProjectsSnapshot() {
        const projects = await this.listProjects();
        this.emit({ type: "projects_updated", projects });
    }
    async broadcastNoticesSnapshot() {
        const notices = await this.listAllNotices();
        this.emit({ type: "notices_updated", notices });
    }
    async listTemplates() {
        const out = [];
        if (this.hostMods?.ProjectRegistry) {
            await this.hostMods.ProjectRegistry.refreshPlugins(this.workspacePluginDirs()).catch(() => { });
            for (const kind of ["impl", "app"]) {
                const reg = this.hostMods.ProjectRegistry[kind] ?? {};
                for (const typeName of Object.keys(reg)) {
                    const p = this.hostMods.ProjectRegistry.getPluginInfo?.(typeName);
                    out.push({
                        kind,
                        typeName,
                        label: p
                            ? `[${p.runtime === "rust" ? "Rust" : "TS"}] ${typeName}`
                            : `${typeName} (内置协议)`,
                        runtime: p ? (p.runtime === "rust" ? "rust" : "typescript") : "builtin",
                        built: p ? Boolean(p.built) : true,
                        description: p?.description ??
                            (kind === "impl" ? "Philia 标准实现端协议适配器" : "Philia 标准应用端协议桥接器"),
                    });
                }
            }
            return out;
        }
        const builtins = [
            {
                kind: "impl",
                typeName: "OneBotv11",
                label: "OneBotv11 (内置协议)",
                runtime: "builtin",
                built: true,
                description: "Philia 标准实现端协议适配器",
            },
            {
                kind: "impl",
                typeName: "Milky",
                label: "Milky (内置协议)",
                runtime: "builtin",
                built: true,
                description: "Philia 标准实现端协议适配器",
            },
            {
                kind: "app",
                typeName: "OneBotv11",
                label: "OneBotv11 (内置协议)",
                runtime: "builtin",
                built: true,
                description: "Philia 标准应用端协议桥接器",
            },
        ];
        const discovered = await this.listPlugins();
        for (const p of discovered) {
            for (const kind of p.kinds) {
                builtins.push({
                    kind,
                    typeName: p.name,
                    label: `[${p.runtime === "rust" ? "Rust" : "TS"}] ${p.name}`,
                    runtime: p.runtime,
                    built: p.built,
                    description: p.description ?? "Philia 模块化插件包",
                });
            }
        }
        return builtins;
    }
    async resolveDynamicSources() {
        const implServers = [];
        const appServers = [];
        for (const rec of this.runtimes.values()) {
            const cfg = await this.readRawConfigObj(rec.dir);
            if (cfg?.philia?.type === "Socket" && cfg.philia.role === "Server") {
                const item = {
                    value: rec.key,
                    label: `${rec.instanceName} (${rec.key})`,
                };
                if (rec.kind === "impl")
                    implServers.push(item);
                else
                    appServers.push(item);
            }
        }
        if (this.ttyRunning &&
            this.ttyRole === "Server" &&
            this.ttyTransport === "Socket" &&
            this.ttyListenPath) {
            implServers.unshift({
                value: `file://${this.ttyListenPath}`,
                label: "WebTTY 调试沙盒 (内置虚拟实现端)",
            });
        }
        return {
            "socket-servers-impl": implServers,
            "impl-projects": implServers,
            "socket-servers-app": appServers,
            "app-projects": appServers,
        };
    }
    async getSchemaForType(kind, typeName) {
        const sources = await this.resolveDynamicSources();
        if (this.hostMods?.ProjectRegistry && this.hostMods?.SchemaMod) {
            const loader = this.hostMods.ProjectRegistry[kind]?.[typeName];
            if (loader) {
                const mod = await loader();
                const Cls = mod.Project;
                const connectTarget = kind === "impl" ? "App" : "Impl";
                const rawSchema = typeof Cls?.getConfigSchema === "function"
                    ? Cls.getConfigSchema(typeName, connectTarget)
                    : Cls?.configSchema;
                if (rawSchema) {
                    return {
                        kind,
                        typeName,
                        schema: this.hostMods.SchemaMod.toPlainJsonSchema(rawSchema),
                        sources,
                    };
                }
            }
        }
        // Standalone & Rust philia.yml manifest `schema` lookup
        const localPlugin = await this.findLocalPluginManifest(typeName);
        if (localPlugin?.manifest?.schema &&
            typeof localPlugin.manifest.schema === "object" &&
            !Array.isArray(localPlugin.manifest.schema)) {
            return {
                kind,
                typeName,
                schema: localPlugin.manifest.schema,
                sources,
            };
        }
        return {
            kind,
            typeName,
            schema: getFallbackProjectSchema(kind, typeName),
            sources,
        };
    }
    async validateCandidateConfig(kind, typeName, candidate, instanceDir) {
        const { schema } = await this.getSchemaForType(kind, typeName);
        const normalized = normalizeConfigWithSchema(schema, candidate, {
            isCreate: !candidate.id,
            applyDefaults: !candidate.id,
        });
        const res = validateConfigSchema(schema, normalized);
        if (!res.valid)
            return { valid: false, errors: res.errors, normalized };
        if (this.hostMods?.ProjectRegistry) {
            const loader = this.hostMods.ProjectRegistry[kind]?.[typeName];
            if (loader) {
                try {
                    const ProjectClass = (await loader()).Project;
                    const prevCwd = process.cwd();
                    try {
                        if (instanceDir && fss.existsSync(instanceDir))
                            process.chdir(instanceDir);
                        new ProjectClass(structuredClone(normalized));
                    }
                    finally {
                        process.chdir(prevCwd);
                    }
                }
                catch (err) {
                    return {
                        valid: false,
                        errors: [{ path: "/", message: err?.message ?? String(err) }],
                        normalized,
                    };
                }
            }
        }
        return { valid: true, errors: [], normalized };
    }
    async createProject(opts) {
        const instanceName = assertSafeSegment(opts.instanceName, "项目实例名称");
        const dir = this.projectDir(opts.kind, instanceName);
        if (fss.existsSync(dir))
            throw Error(`项目实例 ${opts.kind}/${instanceName} 已存在`);
        const localPlugin = await this.findLocalPluginManifest(opts.typeName);
        const pluginInfo = this.hostMods?.ProjectRegistry?.getPluginInfo?.(opts.typeName);
        const isExternalPlugin = Boolean(pluginInfo || localPlugin);
        const { schema } = await this.getSchemaForType(opts.kind, opts.typeName);
        const schemaHasPhilia = Boolean(schema?.properties?.philia);
        const shouldIncludePhilia = Boolean(schemaHasPhilia || opts.config.philia);
        const draft = {
            ...opts.config,
            id: opts.config.id || ulid(),
            name: opts.config.name || opts.typeName,
            ...(isExternalPlugin && !opts.config.plugin ? { plugin: opts.typeName } : {}),
            ...(shouldIncludePhilia
                ? {
                    philia: {
                        name: "Philia",
                        ...opts.config.philia,
                        opts: {
                            ...opts.config.philia?.opts,
                            meta: { id: ulid(), ...opts.config.philia?.opts?.meta },
                        },
                    },
                }
                : {}),
        };
        if ((pluginInfo?.runtime === "rust" || localPlugin?.hasCargo) &&
            draft.philia &&
            this.hostMods?.ProjectRegistry?.normalizeSocketClientPaths) {
            this.hostMods.ProjectRegistry.normalizeSocketClientPaths(draft.philia, dir);
        }
        const check = await this.validateCandidateConfig(opts.kind, opts.typeName, draft);
        if (!check.valid) {
            throw Error(check.errors.map(e => `${e.path}: ${e.message}`).join("; "));
        }
        await fs.mkdir(dir, { recursive: true });
        try {
            await writeYamlAtomicPreservingComments(Path.join(dir, "config.yml"), check.normalized);
        }
        catch (err) {
            await fs.rm(dir, { recursive: true, force: true }).catch(() => { });
            throw err;
        }
        await this.syncAllProjects();
        await this.broadcastProjectsSnapshot();
        const list = await this.listProjects();
        return list.find(p => p.kind === opts.kind && p.instanceName === instanceName);
    }
    async getProjectConfig(kind, instanceName) {
        const dir = this.projectDir(kind, instanceName);
        const cfgFile = Path.join(dir, "config.yml");
        if (!fss.existsSync(cfgFile))
            throw Error(`未找到项目 ${kind}/${instanceName}`);
        const rawText = await fs.readFile(cfgFile, "utf8");
        const parsed = (YAML.parse(rawText) ?? {});
        const typeName = String(parsed.plugin ?? parsed.name ?? instanceName);
        const { schema, sources } = await this.getSchemaForType(kind, typeName);
        const redactedObj = redactConfigSecrets(schema, parsed);
        const redactedYaml = writeRedactedYamlPreview(rawText, redactedObj);
        const projects = await this.listProjects();
        const summary = projects.find(p => p.kind === kind && p.instanceName === instanceName);
        return {
            kind,
            instanceName,
            typeName,
            state: summary?.state ?? "STOPPED",
            dirtyConfig: summary?.dirtyConfig ?? false,
            config: redactedObj,
            rawYaml: redactedYaml,
            schema,
            sources,
        };
    }
    async saveProjectConfig(kind, instanceName, payload) {
        const rec = this.ensureRuntimeRecord(kind, instanceName);
        return this.runWithProjectLock(rec, async () => {
            const cfgFile = Path.join(rec.dir, "config.yml");
            if (!fss.existsSync(cfgFile))
                throw Error(`未找到项目 ${kind}/${instanceName}`);
            const existingRaw = await fs.readFile(cfgFile, "utf8");
            const existingObj = (YAML.parse(existingRaw) ?? {});
            const typeName = String(existingObj.plugin ?? existingObj.name ?? instanceName);
            const { schema } = await this.getSchemaForType(kind, typeName);
            let incomingObj;
            let baseRawForAst = existingRaw;
            if (typeof payload.rawYaml === "string") {
                const doc = YAML.parseDocument(payload.rawYaml);
                if (doc.errors.length > 0) {
                    throw Error(`YAML 语法错误: ${doc.errors[0].message}`);
                }
                const js = doc.toJS({ maxAliasCount: 50 });
                if (!js || typeof js !== "object" || Array.isArray(js)) {
                    throw Error("YAML 根节点必须为映射对象");
                }
                incomingObj = js;
                baseRawForAst = payload.rawYaml;
            }
            else if (payload.config && typeof payload.config === "object") {
                incomingObj = payload.config;
            }
            else {
                throw Error("缺少 config 或 rawYaml 参数");
            }
            const restored = restoreRedactedSecrets(schema, incomingObj, existingObj);
            const check = await this.validateCandidateConfig(kind, typeName, restored, rec.dir);
            if (!check.valid) {
                throw Error(check.errors.map(e => `${e.path}: ${e.message}`).join("; "));
            }
            await writeYamlAtomicPreservingComments(cfgFile, check.normalized, baseRawForAst);
            await this.broadcastProjectsSnapshot();
            return this.getProjectConfig(kind, instanceName);
        });
    }
    assertNotSelfHostedTarget(rec, actionLabel) {
        if ((this.selfProjectKey && rec.key === this.selfProjectKey) ||
            rec.latestMetrics?.pid === process.pid) {
            throw Error(`当前实例 (${rec.key}) 正在承载本次 WebUI 控制台会话，无法在页面内直接${actionLabel}，请在宿主 TUI 或终端执行`);
        }
    }
    async startProject(kind, instanceName) {
        const rec = this.ensureRuntimeRecord(kind, instanceName);
        return this.runWithProjectLock(rec, async () => {
            await this.startProjectUnlocked(rec);
        });
    }
    async startProjectUnlocked(rec) {
        rec.userStopped = false;
        if (rec.restartTimer) {
            clearTimeout(rec.restartTimer);
            rec.restartTimer = undefined;
        }
        if (await this.attachManagerSocketIfRunning(rec))
            return;
        const cfg = await this.readRawConfigObj(rec.dir);
        if (!cfg)
            throw Error("未找到有效的 config.yml");
        const typeName = String(cfg.plugin ?? cfg.name ?? rec.instanceName);
        const plugin = this.hostMods?.ProjectRegistry?.getPluginInfo?.(typeName);
        if (plugin && !plugin.built && this.hostMods?.ProjectRegistry?.buildPlugin) {
            await this.hostMods.ProjectRegistry.buildPlugin(plugin);
        }
        rec.transientState = "STARTING";
        rec.lastError = undefined;
        await this.broadcastProjectsSnapshot();
        const runEntry = await this.resolvePhiliaRunCommand(rec.dir, typeName);
        const child = child_process.spawn(runEntry.cmd, runEntry.args, {
            cwd: runEntry.cwd ?? this.workspaceRoot,
            detached: true,
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
        });
        let errTail = "";
        child.stderr?.on("data", chunk => {
            errTail = (errTail + String(chunk)).slice(-1500);
        });
        for (let i = 0; i < 30; i++) {
            await delay(300);
            if (child.exitCode !== null)
                break;
            if (await this.attachManagerSocketIfRunning(rec)) {
                await rec.conn?.call("closeConsole").catch(() => { });
                child.stdout?.destroy();
                child.stderr?.destroy();
                child.unref();
                rec.activeConfigHash = computeConfigHash(cfg);
                rec.transientState = undefined;
                await this.broadcastProjectsSnapshot();
                return;
            }
        }
        try {
            child.kill("SIGKILL");
        }
        catch { }
        rec.transientState = "ERROR";
        rec.lastError = errTail.trim() || `启动超时或进程提前退出 (code=${child.exitCode ?? "timeout"})`;
        await this.broadcastProjectsSnapshot();
        throw Error(rec.lastError);
    }
    async resolvePhiliaRunCommand(projectDir, typeName) {
        const tsCandidates = [
            Path.join(this.workspaceRoot, "lib", "bin", "run.js"),
            Path.resolve(this.workspaceRoot, "../..", "lib", "bin", "run.js"),
        ];
        for (const script of tsCandidates) {
            if (fss.existsSync(script)) {
                return { cmd: process.execPath, args: [script, projectDir] };
            }
        }
        // Standalone Rust plugin binary check
        const localPlugin = await this.findLocalPluginManifest(typeName);
        if (localPlugin?.hasCargo) {
            const binName = String(localPlugin.manifest.bin ?? localPlugin.manifest.name ?? typeName);
            const ext = process.platform === "win32" ? ".exe" : "";
            for (const profile of ["release", "debug"]) {
                const binPath = Path.join(localPlugin.dir, "target", profile, `${binName}${ext}`);
                if (fss.existsSync(binPath)) {
                    return {
                        cmd: binPath,
                        args: ["run", "--config", Path.join(projectDir, "config.yml")],
                        cwd: projectDir,
                    };
                }
            }
        }
        const rsBin = process.env.PHILIA_RS_BIN || "philia-rs";
        return { cmd: rsBin, args: ["run", projectDir] };
    }
    async stopProject(kind, instanceName) {
        const rec = this.ensureRuntimeRecord(kind, instanceName);
        this.assertNotSelfHostedTarget(rec, "停止");
        return this.runWithProjectLock(rec, async () => {
            await this.stopProjectUnlocked(rec);
        });
    }
    async stopProjectUnlocked(rec) {
        rec.userStopped = true;
        if (rec.restartTimer) {
            clearTimeout(rec.restartTimer);
            rec.restartTimer = undefined;
        }
        if (!(await this.attachManagerSocketIfRunning(rec)) || !rec.conn) {
            rec.transientState = undefined;
            await this.broadcastProjectsSnapshot();
            return;
        }
        this.assertNotSelfHostedTarget(rec, "停止");
        rec.transientState = "STOPPING";
        await this.broadcastProjectsSnapshot();
        const closed = new Promise(resolve => {
            rec.conn.onClose(resolve);
            setTimeout(resolve, 6000).unref?.();
        });
        await rec.conn.call("stop").catch(() => { });
        await closed;
        await rec.conn?.close().catch(() => { });
        rec.conn = undefined;
        rec.activeConfigHash = undefined;
        rec.followingRpc = false;
        rec.followingPacketsRpc = false;
        rec.latestMetrics = undefined;
        rec.lastMetricsSample = undefined;
        rec.transientState = undefined;
        await this.broadcastProjectsSnapshot();
    }
    async restartProject(kind, instanceName) {
        const rec = this.ensureRuntimeRecord(kind, instanceName);
        this.assertNotSelfHostedTarget(rec, "重启");
        return this.runWithProjectLock(rec, async () => {
            const cfg = await this.readRawConfigObj(rec.dir);
            if (!cfg)
                throw Error("未找到有效的 config.yml");
            const typeName = String(cfg.plugin ?? cfg.name ?? instanceName);
            const check = await this.validateCandidateConfig(kind, typeName, cfg, rec.dir);
            if (!check.valid) {
                throw Error(`磁盘配置校验未通过，已中止重启: ${check.errors.map(e => e.message).join("; ")}`);
            }
            rec.transientState = "RESTARTING";
            await this.broadcastProjectsSnapshot();
            await this.stopProjectUnlocked(rec);
            await this.startProjectUnlocked(rec);
        });
    }
    async resetCrashLoop(kind, instanceName, restart = true) {
        const rec = this.ensureRuntimeRecord(kind, instanceName);
        this.assertNotSelfHostedTarget(rec, "重置熔断");
        await this.runWithProjectLock(rec, async () => {
            if (rec.restartTimer) {
                clearTimeout(rec.restartTimer);
                rec.restartTimer = undefined;
            }
            rec.restartAttempts = [];
            rec.lastError = undefined;
            rec.userStopped = !restart;
            if (rec.transientState === "CRASH_LOOP" || rec.transientState === "ERROR") {
                rec.transientState = undefined;
            }
            await this.broadcastProjectsSnapshot();
            if (restart) {
                await this.startProjectUnlocked(rec);
            }
        });
    }
    async deleteProject(kind, instanceName) {
        const rec = this.ensureRuntimeRecord(kind, instanceName);
        this.assertNotSelfHostedTarget(rec, "删除");
        await this.runWithProjectLock(rec, async () => {
            await this.stopProjectUnlocked(rec);
            await fs.rm(rec.dir, { recursive: true, force: true });
            this.runtimes.delete(rec.key);
        });
        await this.broadcastProjectsSnapshot();
    }
    // ==================== Running App Sub-Plugin Management ====================
    async listProjectSubPlugins(kind, instanceName) {
        const rec = this.ensureRuntimeRecord(kind, instanceName);
        if (!(await this.attachManagerSocketIfRunning(rec)) || !rec.conn) {
            throw Error("目标项目未运行");
        }
        const list = await rec.conn.call("listSubPlugins");
        return Array.isArray(list) ? list : [];
    }
    async setProjectSubPluginEnabled(kind, instanceName, payload) {
        const rec = this.ensureRuntimeRecord(kind, instanceName);
        if (!(await this.attachManagerSocketIfRunning(rec)) || !rec.conn) {
            throw Error("目标项目未运行");
        }
        const list = await rec.conn.call("setSubPluginEnabled", payload);
        return Array.isArray(list) ? list : [];
    }
    async reloadProjectSubPlugins(kind, instanceName) {
        const rec = this.ensureRuntimeRecord(kind, instanceName);
        if (!(await this.attachManagerSocketIfRunning(rec)) || !rec.conn) {
            throw Error("目标项目未运行");
        }
        const list = await rec.conn.call("reloadSubPlugins");
        return Array.isArray(list) ? list : [];
    }
    // ==================== Workspace Config Backup Export & Import ====================
    async exportWorkspaceBackup() {
        await this.syncAllProjects();
        const projects = [];
        const sorted = [...this.runtimes.values()].sort((a, b) => a.kind === b.kind ? a.instanceName.localeCompare(b.instanceName) : a.kind === "impl" ? -1 : 1);
        for (const rec of sorted) {
            const cfgFile = Path.join(rec.dir, "config.yml");
            if (!fss.existsSync(cfgFile))
                continue;
            const rawText = await fs.readFile(cfgFile, "utf8");
            const parsed = (YAML.parse(rawText) ?? {});
            const typeName = String(parsed.plugin ?? parsed.name ?? rec.instanceName);
            const { schema } = await this.getSchemaForType(rec.kind, typeName);
            const redactedObj = redactConfigSecrets(schema, parsed);
            const redactedYaml = writeRedactedYamlPreview(rawText, redactedObj);
            projects.push({
                kind: rec.kind,
                instanceName: rec.instanceName,
                typeName,
                config: redactedObj,
                rawYaml: redactedYaml,
            });
        }
        return {
            version: 1,
            exportedAt: Date.now(),
            redacted: true,
            projects,
        };
    }
    async importWorkspaceBackup(payload) {
        const bundle = payload?.bundle;
        if (bundle?.version !== 1 || !Array.isArray(bundle.projects)) {
            throw Error("无效的工作区备份包格式 (需为 version: 1)");
        }
        const overwrite = payload.overwrite ?? true;
        const imported = [];
        const skipped = [];
        for (const entry of bundle.projects) {
            const kind = entry.kind === "impl" ? "impl" : "app";
            const instanceName = assertSafeSegment(entry.instanceName, "备份项目名");
            const dir = this.projectDir(kind, instanceName);
            const cfgFile = Path.join(dir, "config.yml");
            const exists = fss.existsSync(cfgFile);
            if (exists && !overwrite) {
                skipped.push(`${kind === "impl" ? "Impl" : "App"}/${instanceName}`);
                continue;
            }
            const existingRaw = exists ? await fs.readFile(cfgFile, "utf8") : undefined;
            const existingObj = existingRaw
                ? (YAML.parse(existingRaw) ?? {})
                : {};
            const typeName = String(entry.typeName || entry.config?.plugin || entry.config?.name || instanceName);
            const { schema } = await this.getSchemaForType(kind, typeName);
            const incoming = structuredClone(entry.config ?? {});
            const restored = exists
                ? restoreRedactedSecrets(schema, incoming, existingObj)
                : stripUnresolvedSecretMasks(incoming);
            if (!restored.id)
                restored.id = ulid();
            if (!restored.name)
                restored.name = typeName;
            const check = await this.validateCandidateConfig(kind, typeName, restored, exists ? dir : undefined);
            if (!check.valid) {
                throw Error(`导入 ${kind}/${instanceName} 配置校验未通过: ${check.errors
                    .map(e => `${e.path}: ${e.message}`)
                    .join("; ")}`);
            }
            await fs.mkdir(dir, { recursive: true });
            const baseAst = typeof entry.rawYaml === "string" && entry.rawYaml.trim() ? entry.rawYaml : existingRaw;
            await writeYamlAtomicPreservingComments(cfgFile, check.normalized, baseAst);
            imported.push(`${kind === "impl" ? "Impl" : "App"}/${instanceName}`);
        }
        await this.syncAllProjects();
        await this.broadcastProjectsSnapshot();
        return { imported, skipped };
    }
    // ==================== Logs & .log.zst Streaming ====================
    async getMemoryLogs(kind, instanceName, opts) {
        const rec = this.ensureRuntimeRecord(kind, instanceName);
        if (!(await this.attachManagerSocketIfRunning(rec)) || !rec.conn)
            return [];
        const raw = await rec.conn.call("getLog", {
            level: opts.level ?? 0,
            lines: opts.lines ?? 300,
            time: opts.time ?? -1,
        });
        if (!Array.isArray(raw))
            return [];
        return raw.map(ev => ({
            projectKey: rec.key,
            name: String(ev.name ?? rec.instanceName),
            time: Number(ev.time ?? Date.now()),
            level: Number(ev.level ?? 3),
            data: Array.isArray(ev.data) ? ev.data.map(String) : [String(ev.data ?? "")],
        }));
    }
    async listLogFiles(kind, instanceName) {
        const dir = Path.join(this.projectDir(kind, instanceName), "Log");
        const cats = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
        const out = [];
        for (const c of cats) {
            if (!c.isDirectory())
                continue;
            const catPath = Path.join(dir, c.name);
            const files = await fs.readdir(catPath, { withFileTypes: true }).catch(() => []);
            const fileItems = [];
            for (const f of files) {
                if (!f.isFile())
                    continue;
                const st = await fs.stat(Path.join(catPath, f.name)).catch(() => null);
                if (!st)
                    continue;
                fileItems.push({
                    name: f.name,
                    size: st.size,
                    mtimeMs: st.mtimeMs,
                    compressed: f.name.endsWith(".zst"),
                });
            }
            fileItems.sort((a, b) => b.mtimeMs - a.mtimeMs);
            out.push({ category: c.name, files: fileItems });
        }
        return out.sort((a, b) => a.category.localeCompare(b.category));
    }
    async readLogFileContent(kind, instanceName, category, fileName, maxLines = 2000) {
        const logRoot = Path.join(this.projectDir(kind, instanceName), "Log");
        const targetFile = await resolveConfinedPath(logRoot, category, fileName);
        if (!fss.existsSync(targetFile))
            throw Error("日志文件不存在");
        let text = "";
        if (fileName.endsWith(".zst")) {
            if (this.zstdActiveCount >= 4)
                throw Error("压缩日志并发解压队列繁忙，请稍后重试");
            this.zstdActiveCount++;
            try {
                const chunks = [];
                let totalBytes = 0;
                const maxBytes = 16 * 1024 * 1024;
                const decompressor = zlib.createZstdDecompress();
                const source = fss.createReadStream(targetFile);
                decompressor.on("data", (chunk) => {
                    totalBytes += chunk.length;
                    if (totalBytes <= maxBytes)
                        chunks.push(chunk);
                    else
                        source.destroy();
                });
                await stream.pipeline(source, decompressor).catch(err => {
                    if (totalBytes <= maxBytes)
                        throw err;
                });
                text = Buffer.concat(chunks).toString("utf8");
            }
            finally {
                this.zstdActiveCount--;
            }
        }
        else {
            const st = await fs.stat(targetFile);
            const maxPlainBytes = 16 * 1024 * 1024;
            if (st.size > maxPlainBytes) {
                const fh = await fs.open(targetFile, "r");
                try {
                    const buf = Buffer.allocUnsafe(maxPlainBytes);
                    const { bytesRead } = await fh.read(buf, 0, maxPlainBytes, st.size - maxPlainBytes);
                    const slice = buf.subarray(0, bytesRead).toString("utf8");
                    const nl = slice.indexOf("\n");
                    text = nl >= 0 ? slice.slice(nl + 1) : slice;
                }
                finally {
                    await fh.close();
                }
            }
            else {
                text = await fs.readFile(targetFile, "utf8");
            }
        }
        const allLines = text.split(/\r?\n/);
        if (allLines.at(-1) === "")
            allLines.pop();
        const totalLines = allLines.length;
        const truncated = totalLines > maxLines;
        const sliced = truncated ? allLines.slice(-maxLines) : allLines;
        return { content: sliced.join("\n"), truncated, totalLines };
    }
    // ==================== Interactive Notices ====================
    async listAllNotices() {
        const out = [];
        for (const rec of this.runtimes.values()) {
            if (!rec.conn?.open)
                continue;
            const list = await rec.conn.call("listNotice").catch(() => []);
            if (!Array.isArray(list))
                continue;
            for (const item of list) {
                out.push({
                    projectKey: rec.key,
                    projectKind: rec.kind,
                    instanceName: rec.instanceName,
                    ...item,
                });
            }
        }
        return out;
    }
    async handleNotice(kind, instanceName, noticeId, payload) {
        const rec = this.ensureRuntimeRecord(kind, instanceName);
        if (!(await this.attachManagerSocketIfRunning(rec)) || !rec.conn) {
            throw Error("目标项目未运行");
        }
        try {
            const res = await rec.conn.call("handleNotice", {
                id: noticeId,
                data: payload.data,
                revision: payload.revision,
                action: payload.action ?? "submit",
            });
            await this.broadcastNoticesSnapshot();
            await this.broadcastProjectsSnapshot();
            return { ...(res ? { result: String(res) } : {}) };
        }
        catch (err) {
            await this.broadcastNoticesSnapshot();
            throw err;
        }
    }
    // ==================== Bipartite Impl <-> App Topology ====================
    buildServerEndpointInfo(projectKey, projectDir, philiaCfg) {
        const rawType = String(philiaCfg?.type ?? "Socket");
        const rpcType = rawType === "WebSocket" ? "WebSocket" : rawType === "Http" ? "Http" : "Socket";
        const rpcRole = philiaCfg?.role === "Client" ? "Client" : "Server";
        const tokens = new Set();
        if (rpcRole === "Client") {
            return { rpcType, rpcRole, display: "客户端主动连接", tokens };
        }
        if (rpcType === "WebSocket" || rpcType === "Http") {
            const scheme = rpcType === "Http" ? "http" : "ws";
            const parsed = parseWsOrHttpEndpoint(philiaCfg?.path, scheme);
            if (parsed) {
                for (const t of parsed.tokens)
                    tokens.add(t);
                return { rpcType, rpcRole, display: parsed.display, tokens, wsPort: parsed.port };
            }
            return { rpcType, rpcRole, display: `${scheme}://127.0.0.1`, tokens };
        }
        // Socket Server
        const rawPath = philiaCfg?.path;
        if (typeof rawPath === "number" && Number.isInteger(rawPath)) {
            const tcp = `tcp://127.0.0.1:${rawPath}`;
            tokens.add(tcp);
            return { rpcType, rpcRole, display: tcp, tokens };
        }
        if (typeof rawPath === "string" && rawPath.trim().startsWith("tcp://")) {
            try {
                const u = new URL(rawPath.trim());
                const tcp = `tcp://${normalizeLoopbackHost(u.hostname)}:${u.port}`;
                tokens.add(tcp);
                return { rpcType, rpcRole, display: tcp, tokens };
            }
            catch { }
        }
        const rpcName = String(philiaCfg?.name || "Philia");
        const defaultSockAbs = Path.resolve(projectDir, rpcName);
        let resolvedSockAbs = defaultSockAbs;
        if (typeof rawPath === "string" && rawPath.trim()) {
            const stripped = stripLocalRpcPrefix(rawPath);
            resolvedSockAbs = Path.isAbsolute(stripped)
                ? Path.resolve(stripped)
                : Path.resolve(projectDir, stripped);
        }
        const normAbs = resolvedSockAbs.replace(/\\/g, "/");
        tokens.add(`sock:${normAbs}`);
        for (const fb of computeOverlongUdsCandidates(resolvedSockAbs)) {
            tokens.add(`sock:${fb.replace(/\\/g, "/")}`);
        }
        if (resolvedSockAbs === defaultSockAbs || !rawPath) {
            tokens.add(`proj:${projectKey}`);
        }
        else {
            // Also allow shorthand `Impl/<name>` / `App/<name>` because Philia.Project.resolveSocketClientPath
            // reads target's config.yml `philia.path`!
            tokens.add(`proj:${projectKey}`);
        }
        const display = typeof rawPath === "string" && rawPath.trim() ? rawPath.trim() : `${projectKey}/${rpcName}`;
        return { rpcType, rpcRole, display, tokens };
    }
    buildClientTargetTokens(clientDir, rawTarget, transport) {
        const tokens = new Set();
        const trimmed = rawTarget.trim();
        if (!trimmed)
            return tokens;
        if (transport === "WebSocket" || transport === "Http") {
            const scheme = transport === "Http" ? "http" : "ws";
            const parsed = parseWsOrHttpEndpoint(trimmed, scheme);
            if (parsed) {
                for (const t of parsed.tokens)
                    tokens.add(t);
            }
            return tokens;
        }
        // Socket Client
        if (/^(Impl|App)\/[^/\\]+$/.test(trimmed)) {
            tokens.add(`proj:${trimmed}`);
            const [kPart, instName] = trimmed.split("/");
            const targetDir = this.projectDir(kPart === "Impl" ? "impl" : "app", instName);
            tokens.add(`sock:${Path.resolve(targetDir, "Philia").replace(/\\/g, "/")}`);
            return tokens;
        }
        if (trimmed === "TTY/WebTTY" || trimmed === "Project/TTY/Philia") {
            const ttySock = Path.resolve(this.workspaceRoot, "Project", "TTY", "Philia");
            tokens.add(`sock:${ttySock.replace(/\\/g, "/")}`);
            for (const fb of computeOverlongUdsCandidates(ttySock)) {
                tokens.add(`sock:${fb.replace(/\\/g, "/")}`);
            }
            return tokens;
        }
        if (trimmed.startsWith("tcp://")) {
            try {
                const u = new URL(trimmed);
                tokens.add(`tcp://${normalizeLoopbackHost(u.hostname)}:${u.port}`);
            }
            catch { }
            return tokens;
        }
        const stripped = stripLocalRpcPrefix(trimmed);
        const resolved = Path.isAbsolute(stripped)
            ? Path.resolve(stripped)
            : stripped.startsWith("./") || stripped.startsWith("../")
                ? Path.resolve(clientDir, stripped)
                : Path.resolve(this.workspaceRoot, stripped);
        tokens.add(`sock:${resolved.replace(/\\/g, "/")}`);
        for (const fb of computeOverlongUdsCandidates(resolved)) {
            tokens.add(`sock:${fb.replace(/\\/g, "/")}`);
        }
        return tokens;
    }
    async queryLiveConnectionsMap() {
        const out = new Map();
        await Promise.all([...this.runtimes.values()].map(async (rec) => {
            if (!rec.conn?.open)
                return;
            try {
                const snap = await Promise.race([
                    rec.conn.call("listConnections"),
                    delay(800).then(() => null),
                ]);
                if (snap && typeof snap === "object" && Array.isArray(snap.peers)) {
                    out.set(rec.key, {
                        activeCount: Number(snap.activeCount) || 0,
                        peers: snap.peers
                            .filter((p) => p && typeof p === "object")
                            .map((p) => ({
                            id: String(p.id ?? ""),
                            name: String(p.name ?? "Philia"),
                            open: Boolean(p.open),
                        })),
                    });
                }
            }
            catch { }
        }));
        return out;
    }
    async buildTopologyGraph() {
        const implNodes = [];
        const appNodes = [];
        const edges = [];
        const warnings = [];
        const summaries = await this.listProjects();
        const summaryMap = new Map(summaries.map(s => [`${s.kind === "impl" ? "Impl" : "App"}/${s.instanceName}`, s]));
        const liveConnMap = await this.queryLiveConnectionsMap();
        const rawConfigs = new Map();
        const projectDirs = new Map();
        const serverTokensByKey = new Map();
        const projectMetaIdByKey = new Map();
        for (const rec of this.runtimes.values()) {
            const cfg = (await this.readRawConfigObj(rec.dir)) ?? {};
            const sum = summaryMap.get(rec.key);
            const typeName = sum?.typeName ?? String(cfg.plugin ?? cfg.name ?? rec.instanceName);
            if (isNonRpcServiceConfig(typeName, cfg)) {
                // Control-plane service plugins (such as Philia-WebUI itself) do not participate in RPC data-plane topology
                continue;
            }
            rawConfigs.set(rec.key, cfg);
            projectDirs.set(rec.key, rec.dir);
            const metaId = cfg.philia?.opts?.meta?.id;
            if (typeof metaId === "string" && metaId) {
                projectMetaIdByKey.set(rec.key, metaId);
            }
            const epInfo = this.buildServerEndpointInfo(rec.key, rec.dir, cfg.philia);
            serverTokensByKey.set(rec.key, epInfo.tokens);
            const liveSnap = liveConnMap.get(rec.key);
            const node = {
                key: rec.key,
                kind: rec.kind,
                instanceName: rec.instanceName,
                typeName,
                state: sum?.state ?? "STOPPED",
                rpcType: epInfo.rpcType,
                rpcRole: epInfo.rpcRole,
                listenEndpoint: epInfo.display,
                ...(liveSnap ? { activeConnections: liveSnap.activeCount } : {}),
            };
            if (rec.kind === "impl")
                implNodes.push(node);
            else
                appNodes.push(node);
        }
        // Check if any disk config points to WebTTY (`Project/TTY`) even when WebTTY is currently stopped
        const ttyDefaultDir = Path.join(this.workspaceRoot, "Project", "TTY");
        const ttyDefaultSock = Path.join(ttyDefaultDir, "Philia");
        const ttyReferencedByConfig = [...rawConfigs.values()].some(cfg => {
            const rawP = cfg.philia?.path;
            const arr = Array.isArray(rawP) ? rawP : rawP ? [rawP] : [];
            return arr.some(x => String(x).replace(/\\/g, "/").includes("Project/TTY"));
        });
        let webTtyNode;
        if (this.ttyRunning || ttyReferencedByConfig) {
            const openCount = this.countOpenTtyClients();
            const ttyPlaceKind = this.ttyRunning && this.ttyRole === "Client" && this.ttyTargetKey?.startsWith("Impl/")
                ? "app"
                : "impl";
            const ttyState = !this.ttyRunning
                ? "STOPPED"
                : this.ttyLastError
                    ? "ERROR"
                    : this.ttyRole === "Client" && openCount === 0
                        ? "STARTING"
                        : "RUNNING_CLEAN";
            const ttyDisplayEndpoint = this.ttyRole === "Client"
                ? this.ttyTargetEndpoint || this.ttyTargetKey || "客户端主动连接"
                : this.ttyTransport === "WebSocket"
                    ? `ws://127.0.0.1:${this.ttyWsPort ?? 0}`
                    : this.ttyListenPath || ttyDefaultSock;
            webTtyNode = {
                key: "TTY/WebTTY",
                kind: ttyPlaceKind,
                instanceName: "WebTTY 调试沙盒",
                typeName: "内置协议沙盒",
                state: ttyState,
                rpcType: this.ttyRunning ? this.ttyTransport : "Socket",
                rpcRole: this.ttyRunning ? this.ttyRole : "Server",
                listenEndpoint: ttyDisplayEndpoint,
                virtual: true,
                activeConnections: openCount,
            };
            const ttyTokens = new Set();
            if (!this.ttyRunning || this.ttyRole === "Server") {
                if (this.ttyRunning && this.ttyTransport === "WebSocket" && this.ttyWsPort) {
                    ttyTokens.add(`ws://127.0.0.1:${this.ttyWsPort}`);
                    ttyTokens.add(`ws-port:${this.ttyWsPort}`);
                }
                else {
                    const sockAbs = Path.resolve(this.ttyListenPath || ttyDefaultSock);
                    ttyTokens.add(`sock:${sockAbs.replace(/\\/g, "/")}`);
                    for (const fb of computeOverlongUdsCandidates(sockAbs)) {
                        ttyTokens.add(`sock:${fb.replace(/\\/g, "/")}`);
                    }
                }
            }
            serverTokensByKey.set("TTY/WebTTY", ttyTokens);
            projectDirs.set("TTY/WebTTY", ttyDefaultDir);
            projectMetaIdByKey.set("TTY/WebTTY", this.ttyInstanceId);
            if (ttyPlaceKind === "impl")
                implNodes.unshift(webTtyNode);
            else
                appNodes.unshift(webTtyNode);
        }
        const allNodes = [...implNodes, ...appNodes];
        const nodeByKey = new Map(allNodes.map(n => [n.key, n]));
        const accountedServerPeers = new Map();
        const recordEdge = (opts) => {
            const { clientNode, serverNode, transport, rawPath, virtual } = opts;
            const fromKey = clientNode.kind === "impl" && serverNode.kind === "app"
                ? clientNode.key
                : serverNode.kind === "impl" && clientNode.kind === "app"
                    ? serverNode.key
                    : clientNode.key;
            const toKey = fromKey === clientNode.key ? serverNode.key : clientNode.key;
            const roleConflict = serverNode.rpcRole !== "Server";
            const typeConflict = serverNode.rpcType !== transport;
            const warn = roleConflict
                ? `${serverNode.key} 当前并非 Server 角色`
                : typeConflict
                    ? `协议不匹配 (${transport} vs ${serverNode.rpcType})`
                    : undefined;
            if (warn)
                warnings.push(`${clientNode.key} -> ${serverNode.key}: ${warn}`);
            const clientRunning = clientNode.state === "RUNNING_CLEAN" ||
                clientNode.state === "RUNNING_DIRTY" ||
                clientNode.state === "STARTING";
            const serverRunning = serverNode.state === "RUNNING_CLEAN" || serverNode.state === "RUNNING_DIRTY";
            let liveStatus = "STOPPED";
            if (warn) {
                liveStatus = "CONFLICT";
            }
            else if (clientNode.key === "TTY/WebTTY") {
                liveStatus =
                    this.ttyRunning && this.countOpenTtyClients() > 0 && serverRunning
                        ? "CONNECTED"
                        : this.ttyRunning || serverRunning
                            ? "WAITING"
                            : "STOPPED";
            }
            else if (serverNode.key === "TTY/WebTTY") {
                liveStatus =
                    this.ttyRunning && this.countOpenTtyClients() > 0 && clientRunning
                        ? "CONNECTED"
                        : this.ttyRunning || clientRunning
                            ? "WAITING"
                            : "STOPPED";
            }
            else if (clientRunning && serverRunning) {
                const srvSnap = liveConnMap.get(serverNode.key);
                const cliSnap = liveConnMap.get(clientNode.key);
                const cliMetaId = projectMetaIdByKey.get(clientNode.key);
                const peerMatched = (srvSnap &&
                    (srvSnap.peers.some(p => p.open && cliMetaId && p.id === cliMetaId) ||
                        srvSnap.activeCount > 0)) ||
                    (cliSnap && cliSnap.activeCount > 0);
                liveStatus = peerMatched || (!srvSnap && !cliSnap) ? "CONNECTED" : "WAITING";
            }
            else if (clientRunning || serverRunning) {
                liveStatus = "WAITING";
            }
            if (liveStatus === "CONNECTED") {
                accountedServerPeers.set(serverNode.key, (accountedServerPeers.get(serverNode.key) ?? 0) + 1);
            }
            edges.push({
                id: `${clientNode.key}->${serverNode.key}:${rawPath}`,
                fromKey,
                toKey,
                clientKey: clientNode.key,
                transport,
                rawPath,
                healthy: !warn,
                liveStatus,
                ...(virtual ? { virtual: true } : {}),
                ...(warn ? { warning: warn } : {}),
            });
        };
        // 1. Match all disk Client projects -> Server nodes
        for (const [clientKey, cfg] of rawConfigs) {
            const ph = cfg.philia;
            if (ph?.role !== "Client")
                continue;
            const clientNode = nodeByKey.get(clientKey);
            if (!clientNode)
                continue;
            const transport = (ph.type ?? "Socket");
            const paths = Array.isArray(ph.path)
                ? ph.path.map(String)
                : typeof ph.path === "string" || typeof ph.path === "number"
                    ? [String(ph.path)]
                    : [];
            for (const rawPath of paths) {
                const matchedServer = this.matchTopologyTarget(clientKey, projectDirs.get(clientKey) ?? this.workspaceRoot, rawPath, transport, allNodes, serverTokensByKey);
                if (matchedServer) {
                    recordEdge({ clientNode, serverNode: matchedServer, transport, rawPath });
                }
                else {
                    warnings.push(`${clientKey} 引用了外部或未找到的目标地址: ${rawPath}`);
                }
            }
        }
        // 2. Match WebTTY running in Client mode -> target Server node!
        if (this.ttyRunning && this.ttyRole === "Client" && webTtyNode) {
            const rawRef = this.ttyTargetKey || this.ttyTargetEndpoint || "";
            let matchedServer = this.ttyTargetKey ? nodeByKey.get(this.ttyTargetKey) : undefined;
            if (!matchedServer && rawRef) {
                matchedServer = this.matchTopologyTarget("TTY/WebTTY", ttyDefaultDir, rawRef, this.ttyTransport, allNodes, serverTokensByKey);
            }
            if (matchedServer) {
                recordEdge({
                    clientNode: webTtyNode,
                    serverNode: matchedServer,
                    transport: this.ttyTransport,
                    rawPath: this.ttyTargetEndpoint || rawRef,
                    virtual: true,
                });
            }
            else if (rawRef) {
                // External target endpoint connected by WebTTY Client
                const extKey = "External/WebTTY-Target";
                const extNode = {
                    key: extKey,
                    kind: webTtyNode.kind === "impl" ? "app" : "impl",
                    instanceName: rawRef,
                    typeName: "外部 RPC 服务端",
                    state: this.countOpenTtyClients() > 0 ? "RUNNING_CLEAN" : "STOPPED",
                    rpcType: this.ttyTransport,
                    rpcRole: "Server",
                    listenEndpoint: rawRef,
                    external: true,
                };
                if (extNode.kind === "impl")
                    implNodes.push(extNode);
                else
                    appNodes.push(extNode);
                nodeByKey.set(extKey, extNode);
                recordEdge({
                    clientNode: webTtyNode,
                    serverNode: extNode,
                    transport: this.ttyTransport,
                    rawPath: rawRef,
                    virtual: true,
                });
            }
        }
        // 3. Synthesize live external connected peers (e.g., Yunzai-Bot, CLI `node . tty`, external Rust plugins)
        const knownMetaIds = new Set(projectMetaIdByKey.values());
        for (const [serverKey, snap] of liveConnMap.entries()) {
            const serverNode = nodeByKey.get(serverKey);
            if (serverNode?.rpcRole !== "Server")
                continue;
            const openPeers = snap.peers.filter(p => p.open);
            const accounted = accountedServerPeers.get(serverKey) ?? 0;
            if (openPeers.length <= accounted)
                continue;
            let remainingUnaccounted = openPeers.length - accounted;
            for (const peer of openPeers) {
                if (peer.id && knownMetaIds.has(peer.id))
                    continue;
                if (peer.name === "Philia-WebTTY" && webTtyNode)
                    continue;
                if (remainingUnaccounted <= 0)
                    break;
                remainingUnaccounted--;
                const shortId = peer.id ? peer.id.slice(-6) : String(remainingUnaccounted);
                const extKey = `External/${peer.id || `${serverKey}-${shortId}`}`;
                if (!nodeByKey.has(extKey)) {
                    const extKind = serverNode.kind === "impl" ? "app" : "impl";
                    const extNode = {
                        key: extKey,
                        kind: extKind,
                        instanceName: peer.name && peer.name !== "Philia"
                            ? `${peer.name} (${shortId})`
                            : `外部客户端 (${shortId})`,
                        typeName: "实时外部接入节点",
                        state: "RUNNING_CLEAN",
                        rpcType: serverNode.rpcType,
                        rpcRole: "Client",
                        listenEndpoint: "外部进程直连",
                        external: true,
                        activeConnections: 1,
                    };
                    if (extKind === "impl")
                        implNodes.push(extNode);
                    else
                        appNodes.push(extNode);
                    nodeByKey.set(extKey, extNode);
                }
                const extNode = nodeByKey.get(extKey);
                const fromKey = serverNode.kind === "impl" ? serverNode.key : extNode.key;
                const toKey = fromKey === serverNode.key ? extNode.key : serverNode.key;
                edges.push({
                    id: `${extNode.key}->${serverNode.key}:live`,
                    fromKey,
                    toKey,
                    clientKey: extNode.key,
                    transport: serverNode.rpcType || "Socket",
                    rawPath: serverNode.listenEndpoint,
                    healthy: true,
                    liveStatus: "CONNECTED",
                    livePeerName: peer.name,
                    virtual: true,
                });
            }
        }
        return { implNodes, appNodes, edges, warnings };
    }
    matchTopologyTarget(clientKey, clientDir, rawPath, transport, allNodes, serverTokensByKey) {
        const clientTokens = this.buildClientTargetTokens(clientDir, rawPath, transport);
        // Pass 1: prefer matching a node configured as `Server`
        for (const passRole of ["Server", "any"]) {
            for (const node of allNodes) {
                if (node.key === clientKey)
                    continue;
                if (passRole === "Server" && node.rpcRole !== "Server")
                    continue;
                const srvTokens = serverTokensByKey.get(node.key);
                if (!srvTokens)
                    continue;
                for (const ct of clientTokens) {
                    if (srvTokens.has(ct))
                        return node;
                }
            }
        }
        return undefined;
    }
    async allocateUnusedWsPort(preferred = 2536) {
        const used = new Set();
        for (const rec of this.runtimes.values()) {
            const cfg = await this.readRawConfigObj(rec.dir);
            const parsed = parseWsOrHttpEndpoint(cfg?.philia?.path, "ws");
            if (parsed?.port)
                used.add(parsed.port);
        }
        if (this.ttyRunning && this.ttyWsPort)
            used.add(this.ttyWsPort);
        let p = preferred;
        while (used.has(p) && p < 65530)
            p++;
        return p;
    }
    async linkTopologyProjects(implName, appName) {
        if (implName === "WebTTY 调试沙盒" || implName === "WebTTY") {
            await this.startTtySandbox({ targetKey: `App/${appName}` });
            return this.buildTopologyGraph();
        }
        const implDir = this.projectDir("impl", implName);
        const appDir = this.projectDir("app", appName);
        const implCfg = await this.readRawConfigObj(implDir);
        const appCfg = await this.readRawConfigObj(appDir);
        if (!implCfg || !appCfg)
            throw Error("连接的实现端或应用端项目不存在");
        const implRole = implCfg.philia?.role ?? "Server";
        if (implRole === "Server") {
            const wsInfo = implCfg.philia?.type === "WebSocket"
                ? parseWsOrHttpEndpoint(implCfg.philia.path, "ws")
                : null;
            const targetExpr = implCfg.philia?.type === "WebSocket"
                ? (wsInfo?.display ?? `ws://127.0.0.1:${implCfg.philia.path}`)
                : `Impl/${implName}`;
            const nextPaths = new Set(Array.isArray(appCfg.philia?.path) && appCfg.philia?.role === "Client"
                ? appCfg.philia.path.map(String)
                : []);
            nextPaths.add(targetExpr);
            appCfg.philia = {
                ...appCfg.philia,
                name: appCfg.philia?.name ?? "Philia",
                type: implCfg.philia?.type ?? "Socket",
                role: "Client",
                path: [...nextPaths],
            };
            const appType = String(appCfg.plugin ?? appCfg.name ?? appName);
            const check = await this.validateCandidateConfig("app", appType, appCfg, appDir);
            if (!check.valid) {
                throw Error(check.errors.map(e => `${e.path}: ${e.message}`).join("; "));
            }
            await writeYamlAtomicPreservingComments(Path.join(appDir, "config.yml"), check.normalized);
        }
        else {
            if (appCfg.philia?.role !== "Server") {
                const freePort = await this.allocateUnusedWsPort(2536);
                appCfg.philia = {
                    ...appCfg.philia,
                    name: appCfg.philia?.name ?? "Philia",
                    type: implCfg.philia?.type ?? "Socket",
                    role: "Server",
                    ...(implCfg.philia?.type === "WebSocket"
                        ? {
                            path: typeof appCfg.philia?.path === "number" ? appCfg.philia.path : freePort,
                        }
                        : {}),
                };
                await writeYamlAtomicPreservingComments(Path.join(appDir, "config.yml"), appCfg);
            }
            const appWsInfo = appCfg.philia?.type === "WebSocket" ? parseWsOrHttpEndpoint(appCfg.philia.path, "ws") : null;
            const targetExpr = appCfg.philia?.type === "WebSocket" && appCfg.philia?.role === "Server"
                ? (appWsInfo?.display ?? `ws://127.0.0.1:${appCfg.philia.path}`)
                : `App/${appName}`;
            const nextPaths = new Set(Array.isArray(implCfg.philia?.path) ? implCfg.philia.path.map(String) : []);
            nextPaths.add(targetExpr);
            implCfg.philia = {
                ...implCfg.philia,
                role: "Client",
                path: [...nextPaths],
            };
            await writeYamlAtomicPreservingComments(Path.join(implDir, "config.yml"), implCfg);
        }
        await this.broadcastProjectsSnapshot();
        return this.buildTopologyGraph();
    }
    async unlinkTopologyEdge(clientKey, rawPath) {
        if (clientKey === "TTY/WebTTY") {
            await this.stopTtySandbox();
            return this.buildTopologyGraph();
        }
        if (clientKey.startsWith("External/")) {
            throw Error("外部进程直连连接无法从配置文件移除，请在外部进程侧断开");
        }
        const [kindRaw, instanceName] = clientKey.split("/");
        const kind = kindRaw.toLowerCase() === "impl" ? "impl" : "app";
        const dir = this.projectDir(kind, instanceName);
        const cfg = await this.readRawConfigObj(dir);
        if (!cfg?.philia)
            return this.buildTopologyGraph();
        const currentPaths = Array.isArray(cfg.philia.path)
            ? cfg.philia.path.map(String)
            : typeof cfg.philia.path === "string"
                ? [cfg.philia.path]
                : [];
        if (!currentPaths.length)
            return this.buildTopologyGraph();
        const filtered = currentPaths.filter((p) => p !== rawPath);
        if (filtered.length > 0) {
            cfg.philia.path = filtered;
        }
        else {
            cfg.philia.role = "Server";
            if (cfg.philia.type === "WebSocket") {
                cfg.philia.path = await this.allocateUnusedWsPort(2536);
            }
            else {
                delete cfg.philia.path;
            }
        }
        await writeYamlAtomicPreservingComments(Path.join(dir, "config.yml"), cfg);
        await this.broadcastProjectsSnapshot();
        return this.buildTopologyGraph();
    }
    // ==================== Workspace Plugins & Git Plugin Market ====================
    async inspectPluginGitMeta(pluginDir) {
        if (!fss.existsSync(Path.join(pluginDir, ".git")))
            return {};
        try {
            const [remoteRes, branchRes, commitRes] = await Promise.all([
                execFileAsync("git", ["-C", pluginDir, "remote", "get-url", "origin"], {
                    timeout: 4000,
                }).catch(() => ({ stdout: "" })),
                execFileAsync("git", ["-C", pluginDir, "rev-parse", "--abbrev-ref", "HEAD"], {
                    timeout: 4000,
                }).catch(() => ({ stdout: "" })),
                execFileAsync("git", ["-C", pluginDir, "rev-parse", "--short", "HEAD"], {
                    timeout: 4000,
                }).catch(() => ({ stdout: "" })),
            ]);
            const gitRemoteUrl = remoteRes.stdout.trim() || undefined;
            const gitBranch = branchRes.stdout.trim() || undefined;
            const gitCommit = commitRes.stdout.trim() || undefined;
            return {
                ...(gitRemoteUrl ? { gitRemoteUrl } : {}),
                ...(gitBranch ? { gitBranch } : {}),
                ...(gitCommit ? { gitCommit } : {}),
            };
        }
        catch {
            return {};
        }
    }
    async listPlugins() {
        if (this.hostMods?.ProjectRegistry?.refreshPlugins) {
            const list = await this.hostMods.ProjectRegistry.refreshPlugins(this.workspacePluginDirs());
            const filtered = list.filter((p) => p.name !== "Philia-WebUI" && p.name !== "philia-webui");
            return Promise.all(filtered.map(async (p) => {
                const pDir = p.dir || Path.join(this.workspaceRoot, p.sourceDir || "plugin", p.name);
                const gitMeta = await this.inspectPluginGitMeta(pDir);
                return {
                    name: p.name,
                    sourceDir: p.sourceDir || Path.basename(Path.dirname(pDir)),
                    runtime: p.runtime,
                    kinds: p.kinds,
                    built: Boolean(p.built),
                    hasCargo: Boolean(p.hasCargo),
                    description: p.description,
                    manifest: p.manifest ?? {},
                    ...gitMeta,
                };
            }));
        }
        const out = [];
        for (const dirName of ["plugin", "plugins"]) {
            const root = Path.join(this.workspaceRoot, dirName);
            const entries = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
            for (const e of entries) {
                if (!e.isDirectory() || e.name === "Philia-WebUI")
                    continue;
                const pDir = Path.join(root, e.name);
                const hasCargo = fss.existsSync(Path.join(pDir, "Cargo.toml"));
                const manifest = await readPluginManifestFromDir(pDir);
                const gitMeta = await this.inspectPluginGitMeta(pDir);
                out.push({
                    name: e.name,
                    sourceDir: dirName,
                    runtime: hasCargo || String(manifest.runtime ?? "").toLowerCase() === "rust"
                        ? "rust"
                        : "typescript",
                    kinds: normalizeManifestKinds(manifest.type ?? manifest.role),
                    built: hasCargo
                        ? fss.existsSync(Path.join(pDir, "target", "release")) ||
                            fss.existsSync(Path.join(pDir, "target", "debug"))
                        : fss.existsSync(Path.join(pDir, "lib")),
                    hasCargo,
                    description: manifest.desc ?? manifest.description,
                    manifest,
                    ...gitMeta,
                });
            }
        }
        return out;
    }
    async fetchRemotePluginRegistry() {
        if (!this.pluginRegistryUrl) {
            this.lastRemoteRegistryWarning = undefined;
            return [];
        }
        const now = Date.now();
        if (this.remoteMarketCache &&
            this.remoteMarketCache.url === this.pluginRegistryUrl &&
            now - this.remoteMarketCache.fetchedAt < MARKET_CACHE_TTL_MS) {
            return this.remoteMarketCache.items;
        }
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5000);
            timer.unref?.();
            try {
                const res = await safeOutboundFetch(this.pluginRegistryUrl, {
                    redirect: "manual",
                    headers: { Accept: "application/json" },
                    signal: controller.signal,
                }, {
                    allowPrivate: this.allowPrivateOutbound,
                    lookupFn: this.outboundLookupFn,
                });
                if (!res.ok) {
                    this.lastRemoteRegistryWarning = `远程插件市场索引请求失败 (HTTP ${res.status}): ${this.pluginRegistryUrl}`;
                    return this.remoteMarketCache?.url === this.pluginRegistryUrl
                        ? this.remoteMarketCache.items
                        : [];
                }
                const raw = await res.json();
                const arr = Array.isArray(raw)
                    ? raw
                    : raw && typeof raw === "object" && Array.isArray(raw.plugins)
                        ? raw.plugins
                        : null;
                if (!arr) {
                    this.lastRemoteRegistryWarning = `远程插件市场索引格式无效 (期望 JSON 数组或 { plugins: [] }): ${this.pluginRegistryUrl}`;
                    return this.remoteMarketCache?.url === this.pluginRegistryUrl
                        ? this.remoteMarketCache.items
                        : [];
                }
                const items = [];
                for (const entry of arr) {
                    if (!entry || typeof entry !== "object")
                        continue;
                    const repoUrl = typeof entry.repoUrl === "string" ? entry.repoUrl.trim() : "";
                    const name = typeof entry.name === "string" ? entry.name.trim() : "";
                    if (!repoUrl || !name)
                        continue;
                    const runtime = entry.runtime === "rust" ? "rust" : "typescript";
                    const kinds = Array.isArray(entry.kinds)
                        ? entry.kinds.filter((k) => k === "impl" || k === "app")
                        : ["app"];
                    items.push({
                        id: typeof entry.id === "string" && entry.id.trim() ? entry.id.trim() : name,
                        name,
                        repoUrl,
                        runtime,
                        kinds: kinds.length > 0 ? kinds : ["app"],
                        description: typeof entry.description === "string" ? entry.description : "",
                        official: Boolean(entry.official),
                    });
                }
                this.lastRemoteRegistryWarning = undefined;
                this.remoteMarketCache = { url: this.pluginRegistryUrl, fetchedAt: now, items };
                return items;
            }
            finally {
                clearTimeout(timer);
            }
        }
        catch (err) {
            this.lastRemoteRegistryWarning = `远程插件市场索引拉取失败: ${err?.message ?? String(err)}`;
            return this.remoteMarketCache?.url === this.pluginRegistryUrl
                ? this.remoteMarketCache.items
                : [];
        }
    }
    async listPluginMarket(filter) {
        const [installed, remoteItems] = await Promise.all([
            this.listPlugins(),
            this.fetchRemotePluginRegistry(),
        ]);
        const installedNames = new Set(installed.map(p => p.name.toLowerCase()));
        const installedUrls = new Set(installed.map(p => p.gitRemoteUrl?.replace(/\.git$/i, "").toLowerCase()).filter(Boolean));
        const mergedMap = new Map();
        for (const item of OFFICIAL_PLUGIN_MARKET) {
            mergedMap.set(item.name.toLowerCase(), item);
        }
        for (const item of remoteItems) {
            mergedMap.set(item.name.toLowerCase(), item);
        }
        const keyword = filter?.q?.trim().toLowerCase();
        const out = [];
        for (const item of mergedMap.values()) {
            if (filter?.runtime && item.runtime !== filter.runtime)
                continue;
            if (filter?.kind && !item.kinds.includes(filter.kind))
                continue;
            if (keyword) {
                const hay = `${item.id} ${item.name} ${item.description} ${item.repoUrl}`.toLowerCase();
                if (!hay.includes(keyword))
                    continue;
            }
            const cleanUrl = item.repoUrl.replace(/\.git$/i, "").toLowerCase();
            out.push({
                ...item,
                installed: installedNames.has(item.name.toLowerCase()) || installedUrls.has(cleanUrl),
            });
        }
        return out;
    }
    validateGitRepoUrl(rawUrl) {
        const trimmed = rawUrl.trim();
        if (!trimmed || trimmed.startsWith("-")) {
            throw Error("非法的 Git 仓库地址");
        }
        let parsed;
        try {
            parsed = new URL(trimmed);
        }
        catch {
            throw Error("Git 仓库地址必须为完整的 https:// 或 file:// URL");
        }
        if (parsed.protocol !== "https:" && parsed.protocol !== "file:") {
            throw Error("仅允许 https:// (或本地测试 file://) Git 仓库协议");
        }
        const base = Path.basename(parsed.pathname).replace(/\.git$/i, "");
        if (!base)
            throw Error("无法从 URL 推断插件仓库目录名");
        const derivedName = assertSafeSegment(base, "插件仓库目录名");
        return { url: trimmed, derivedName };
    }
    async installGitPlugin(opts) {
        const { url, derivedName } = this.validateGitRepoUrl(opts.repoUrl);
        const pluginName = opts.name?.trim()
            ? assertSafeSegment(opts.name.trim(), "插件目录名")
            : derivedName;
        if (opts.branch && (opts.branch.startsWith("-") || !/^[A-Za-z0-9._/-]+$/.test(opts.branch))) {
            throw Error("非法的 Git 分支名称");
        }
        const pluginRoot = Path.join(this.workspaceRoot, "plugin");
        await fs.mkdir(pluginRoot, { recursive: true });
        const targetDir = Path.join(pluginRoot, pluginName);
        if (fss.existsSync(targetDir)) {
            throw Error(`插件目录 plugin/${pluginName} 已存在`);
        }
        let selectedBranch = opts.branch?.trim() || "";
        if (!selectedBranch) {
            // Probe prebuilt `lib` branch first (standard TRSSo precompiled TS plugin convention)
            const probe = await execFileAsync("git", ["ls-remote", "--heads", url, "lib"], {
                timeout: 20000,
            }).catch(() => ({ stdout: "" }));
            if (probe.stdout.includes("refs/heads/lib")) {
                selectedBranch = "lib";
            }
        }
        const cloneArgs = ["clone", "--depth", "1"];
        if (selectedBranch) {
            cloneArgs.push("--branch", selectedBranch, "--single-branch");
        }
        cloneArgs.push("--", url, targetDir);
        await execFileAsync("git", cloneArgs, { timeout: 60000 });
        const gitMeta = await this.inspectPluginGitMeta(targetDir);
        const plugins = await this.listPlugins();
        return {
            pluginName,
            branch: gitMeta.gitBranch || selectedBranch || "main",
            plugins,
        };
    }
    findPluginDir(safeName) {
        for (const dirName of ["plugin", "plugins"]) {
            const candidate = Path.join(this.workspaceRoot, dirName, safeName);
            if (fss.existsSync(candidate) && fss.statSync(candidate).isDirectory()) {
                return candidate;
            }
        }
        return "";
    }
    async isGitWorkingTreeDirty(targetDir) {
        try {
            const { stdout } = await execFileAsync("git", ["-C", targetDir, "status", "--porcelain"], {
                timeout: 15000,
            });
            return stdout.trim().length > 0;
        }
        catch {
            return false;
        }
    }
    async checkPluginUpdate(name) {
        const safeName = assertSafeSegment(name, "插件名");
        const targetDir = this.findPluginDir(safeName);
        if (!targetDir || !fss.existsSync(Path.join(targetDir, ".git"))) {
            throw Error(`插件 ${safeName} 不是通过 Git 克隆安装的仓库`);
        }
        const meta = await this.inspectPluginGitMeta(targetDir);
        const dirty = await this.isGitWorkingTreeDirty(targetDir);
        const branch = meta.gitBranch || "HEAD";
        let remoteCommit;
        try {
            const ref = branch === "HEAD" ? "HEAD" : `refs/heads/${branch}`;
            const { stdout } = await execFileAsync("git", ["-C", targetDir, "ls-remote", "origin", ref], {
                timeout: 20000,
            });
            const firstLine = stdout.trim().split(/\r?\n/)[0] ?? "";
            const sha = firstLine.split(/\s+/)[0] ?? "";
            if (sha)
                remoteCommit = sha.slice(0, 7);
        }
        catch { }
        const updateAvailable = Boolean(remoteCommit && meta.gitCommit && remoteCommit !== meta.gitCommit);
        return {
            branch: meta.gitBranch,
            localCommit: meta.gitCommit,
            remoteCommit,
            updateAvailable,
            dirty,
        };
    }
    async updateGitPlugin(name, opts) {
        const safeName = assertSafeSegment(name, "插件名");
        const targetDir = this.findPluginDir(safeName);
        if (!targetDir || !fss.existsSync(Path.join(targetDir, ".git"))) {
            throw Error(`插件 ${safeName} 不是通过 Git 克隆安装的仓库`);
        }
        const beforeMeta = await this.inspectPluginGitMeta(targetDir);
        const prevCommit = beforeMeta.gitCommit;
        let resetPerformed = false;
        try {
            await execFileAsync("git", ["-C", targetDir, "pull", "--ff-only"], { timeout: 60000 });
        }
        catch (err) {
            if (!opts?.resetToRemote)
                throw err;
            const dirty = await this.isGitWorkingTreeDirty(targetDir);
            if (dirty) {
                throw Error(`插件 ${safeName} 存在未提交的本地修改，已拒绝 resetToRemote 覆盖`);
            }
            const branch = beforeMeta.gitBranch && beforeMeta.gitBranch !== "HEAD" ? beforeMeta.gitBranch : "HEAD";
            await execFileAsync("git", ["-C", targetDir, "fetch", "--depth", "1", "origin", branch], {
                timeout: 60000,
            });
            await execFileAsync("git", ["-C", targetDir, "reset", "--hard", "FETCH_HEAD"], {
                timeout: 30000,
            });
            resetPerformed = true;
        }
        let built = false;
        if (opts?.build && this.hostMods?.ProjectRegistry) {
            await this.buildWorkspacePlugin(safeName);
            built = true;
        }
        const gitMeta = await this.inspectPluginGitMeta(targetDir);
        const plugins = await this.listPlugins();
        return {
            prevCommit,
            branch: gitMeta.gitBranch,
            commit: gitMeta.gitCommit,
            resetPerformed,
            built,
            plugins,
        };
    }
    async uninstallPlugin(name, opts) {
        const safeName = assertSafeSegment(name, "插件名");
        let targetDir = "";
        let matchedBase = "";
        for (const dirName of ["plugin", "plugins"]) {
            const baseDir = Path.join(this.workspaceRoot, dirName);
            if (!fss.existsSync(baseDir))
                continue;
            const candidate = await resolveConfinedPath(baseDir, safeName);
            if (fss.existsSync(candidate) && fss.statSync(candidate).isDirectory()) {
                targetDir = candidate;
                matchedBase = baseDir;
                break;
            }
        }
        if (!targetDir || !matchedBase) {
            throw Error(`未找到已安装的插件 ${safeName}`);
        }
        const referencingProjects = [];
        for (const kind of ["impl", "app"]) {
            const base = Path.join(this.workspaceRoot, "Project", kind === "impl" ? "Impl" : "App");
            const entries = await fs.readdir(base, { withFileTypes: true }).catch(() => []);
            for (const ent of entries) {
                if (!ent.isDirectory())
                    continue;
                const cfg = await this.readRawConfigObj(Path.join(base, ent.name));
                if (cfg && String(cfg.name ?? "") === safeName) {
                    referencingProjects.push(this.projectKey(kind, ent.name));
                }
            }
        }
        if (referencingProjects.length > 0 && !opts?.force) {
            throw Error(`插件 ${safeName} 正被以下项目引用: ${referencingProjects.join(", ")}（如需强制卸载请传入 force: true）`);
        }
        await fs.rm(targetDir, { recursive: true, force: true });
        if (this.hostMods?.ProjectRegistry?.refreshPlugins) {
            await this.hostMods.ProjectRegistry.refreshPlugins(this.workspacePluginDirs()).catch(() => { });
        }
        const plugins = await this.listPlugins();
        return { removed: safeName, referencingProjects, plugins };
    }
    async scaffoldPlugin(opts) {
        const safeName = assertSafeSegment(opts.name, "插件目录名");
        const targetDir = Path.join(this.workspaceRoot, "plugin", safeName);
        if (fss.existsSync(targetDir))
            throw Error(`插件 ${safeName} 已存在`);
        if (this.hostMods?.ProjectRegistry) {
            if (opts.runtime === "rust") {
                await this.hostMods.ProjectRegistry.scaffoldRustPlugin(targetDir, { name: safeName });
            }
            else {
                await this.hostMods.ProjectRegistry.scaffoldTsPlugin(targetDir, { name: safeName });
            }
        }
        else {
            await fs.mkdir(Path.join(targetDir, "src"), { recursive: true });
            await writeYamlAtomicPreservingComments(Path.join(targetDir, "philia.yml"), {
                name: safeName,
                displayName: safeName,
                runtime: opts.runtime,
                type: "app",
                role: "app",
                ...(opts.runtime === "typescript" ? { entry: "./lib/app.js" } : {}),
                desc: `${safeName} plugin`,
            });
        }
        return this.listPlugins();
    }
    async buildWorkspacePlugin(name) {
        assertSafeSegment(name, "插件名");
        if (!this.hostMods?.ProjectRegistry)
            throw Error("当前独立模式未加载宿主构建器");
        const list = await this.hostMods.ProjectRegistry.refreshPlugins(this.workspacePluginDirs());
        const target = list.find((p) => p.name === name);
        if (!target)
            throw Error(`未找到插件 ${name}`);
        await this.hostMods.ProjectRegistry.buildPlugin(target);
        return this.listPlugins();
    }
    // ==================== Built-in Full-Event Web TTY Chat Sandbox ====================
    countOpenTtyClients() {
        const clients = this.ttyImpl?.philia?.clients;
        if (!clients)
            return 0;
        let open = 0;
        for (const c of clients) {
            if (c?.open)
                open++;
        }
        return open;
    }
    collectTtyPeers() {
        const clients = this.ttyImpl?.philia?.clients;
        if (!clients)
            return [];
        const peers = [];
        for (const c of clients) {
            peers.push({
                id: String(c?.meta?.remote?.id ?? ""),
                name: String(c?.meta?.remote?.name ?? "Philia"),
                open: Boolean(c?.open),
            });
        }
        return peers;
    }
    getTtyState() {
        const openCount = this.countOpenTtyClients();
        const peers = this.collectTtyPeers();
        let connectionStatus = "stopped";
        if (this.ttyRunning) {
            if (this.ttyLastError) {
                connectionStatus = "error";
            }
            else if (this.ttyRole === "Server") {
                connectionStatus = openCount > 0 ? "connected" : "listening";
            }
            else {
                connectionStatus = openCount > 0 ? "connected" : "connecting";
            }
        }
        return {
            running: this.ttyRunning,
            role: this.ttyRole,
            transport: this.ttyTransport,
            ...(this.ttyTargetKey ? { targetKey: this.ttyTargetKey } : {}),
            ...(this.ttyTargetEndpoint ? { targetEndpoint: this.ttyTargetEndpoint } : {}),
            connectionStatus,
            ...(this.ttyLastError ? { lastError: this.ttyLastError } : {}),
            listenPath: this.ttyListenPath,
            ...(this.ttyWsPort ? { wsPort: this.ttyWsPort } : {}),
            connectedClients: openCount,
            peers,
            botSelf: this.ttyImpl?.self ?? { id: "10000", name: "Philia 沙盒机器人" },
            messages: this.ttyMessages.slice(-200),
            pendingRequests: this.ttyPendingRequests.slice(-50),
        };
    }
    clearTtySandboxMessages() {
        this.ttyMessages = [];
        this.ttyPendingRequests = [];
        const state = this.getTtyState();
        this.emit({ type: "tty_updated", tty: state });
        return state;
    }
    async listTtyTargets() {
        const summaries = await this.listProjects();
        const sumMap = new Map(summaries.map(s => [`${s.kind === "impl" ? "Impl" : "App"}/${s.instanceName}`, s]));
        const targets = [];
        for (const rec of this.runtimes.values()) {
            const cfg = (await this.readRawConfigObj(rec.dir)) ?? {};
            const sum = sumMap.get(rec.key);
            const typeName = sum?.typeName ?? String(cfg.plugin ?? cfg.name ?? rec.instanceName);
            if (isNonRpcServiceConfig(typeName, cfg))
                continue;
            const rpcTypeRaw = String(cfg.philia?.type ?? "Socket");
            if (rpcTypeRaw !== "Socket" && rpcTypeRaw !== "WebSocket")
                continue;
            const rpcType = rpcTypeRaw;
            const rpcRole = cfg.philia?.role === "Client" ? "Client" : "Server";
            let endpoint = "";
            if (rpcRole === "Server") {
                const resolved = this.resolveConnectTargetForServerProject(rec.dir, cfg.philia);
                endpoint = resolved.endpoint;
            }
            else {
                const rawArr = Array.isArray(cfg.philia?.path)
                    ? cfg.philia.path
                    : cfg.philia?.path !== undefined
                        ? [cfg.philia.path]
                        : [];
                endpoint = rawArr.length > 0 ? String(rawArr[0]) : "";
            }
            targets.push({
                key: rec.key,
                kind: rec.kind,
                instanceName: rec.instanceName,
                typeName,
                state: sum?.state ?? "STOPPED",
                rpcType,
                rpcRole,
                endpoint,
                suggestedTtyRole: rpcRole === "Server" ? "Client" : "Server",
            });
        }
        // Sort: running Server targets first, then stopped Server targets, then Client targets
        targets.sort((a, b) => {
            const aSrv = a.rpcRole === "Server" ? 0 : 1;
            const bSrv = b.rpcRole === "Server" ? 0 : 1;
            if (aSrv !== bSrv)
                return aSrv - bSrv;
            const aRun = a.state === "RUNNING_CLEAN" || a.state === "RUNNING_DIRTY" ? 0 : 1;
            const bRun = b.state === "RUNNING_CLEAN" || b.state === "RUNNING_DIRTY" ? 0 : 1;
            if (aRun !== bRun)
                return aRun - bRun;
            return a.key.localeCompare(b.key);
        });
        return targets;
    }
    resolveConnectTargetForServerProject(targetDir, philiaCfg) {
        const transport = philiaCfg?.type === "WebSocket" ? "WebSocket" : "Socket";
        if (transport === "WebSocket") {
            const parsed = parseWsOrHttpEndpoint(philiaCfg?.path, "ws");
            return {
                transport: "WebSocket",
                endpoint: parsed?.display ?? `ws://127.0.0.1:${philiaCfg?.path ?? 2536}`,
            };
        }
        const rawPath = philiaCfg?.path;
        if (typeof rawPath === "number" && Number.isInteger(rawPath)) {
            return { transport: "Socket", endpoint: `tcp://127.0.0.1:${rawPath}` };
        }
        if (typeof rawPath === "string" && rawPath.trim().startsWith("tcp://")) {
            try {
                const u = new URL(rawPath.trim());
                return {
                    transport: "Socket",
                    endpoint: `tcp://${normalizeLoopbackHost(u.hostname)}:${u.port}`,
                };
            }
            catch { }
        }
        const rpcName = String(philiaCfg?.name || "Philia");
        let absSock = Path.resolve(targetDir, rpcName);
        let explicitUnix = false;
        if (typeof rawPath === "string" && rawPath.trim()) {
            explicitUnix = rawPath.trim().startsWith("unix://");
            const stripped = stripLocalRpcPrefix(rawPath);
            absSock = Path.isAbsolute(stripped)
                ? Path.resolve(stripped)
                : Path.resolve(targetDir, stripped);
        }
        // Prefer existing overlong filesystem UDS (`/tmp/philia-ipc-<sha256_24>.sock`) when present
        for (const fb of computeOverlongUdsCandidates(absSock)) {
            if (fss.existsSync(fb)) {
                return {
                    transport: "Socket",
                    endpoint: process.platform === "linux" ? `unix://${fb}` : fb,
                };
            }
        }
        if (explicitUnix) {
            return { transport: "Socket", endpoint: `unix://${absSock}` };
        }
        if (process.platform === "linux" && fss.existsSync(absSock)) {
            try {
                if (fss.lstatSync(absSock).isSocket()) {
                    return { transport: "Socket", endpoint: `unix://${absSock}` };
                }
            }
            catch { }
        }
        return { transport: "Socket", endpoint: absSock };
    }
    appendTtyBubble(bubble) {
        this.ttyMessages.push(bubble);
        if (this.ttyMessages.length > 300)
            this.ttyMessages.shift();
        this.emit({ type: "tty_updated", tty: this.getTtyState() });
    }
    async startTtySandbox(reqCfg) {
        const hasExplicitCfg = Boolean(reqCfg &&
            (reqCfg.role !== undefined ||
                reqCfg.type !== undefined ||
                reqCfg.path !== undefined ||
                (reqCfg.targetKey !== undefined && reqCfg.targetKey !== "")));
        if (this.ttyRunning && !hasExplicitCfg) {
            return this.getTtyState();
        }
        if (!this.hostMods?.TtyImplClass || !this.hostMods?.LoggerMod) {
            throw Error("需在 Philia 宿主工作区下启用内置 TTY 协议沙盒");
        }
        if (this.ttyRunning) {
            await this.stopTtySandbox();
        }
        const ttyDir = Path.join(this.workspaceRoot, "Project", "TTY");
        await fs.mkdir(ttyDir, { recursive: true });
        const defaultSockPath = Path.join(ttyDir, "Philia");
        let nextRole = reqCfg?.role ?? "Server";
        let nextType = reqCfg?.type ?? "Socket";
        let nextTargetKey = reqCfg?.targetKey?.trim() || undefined;
        let resolvedClientTarget = "";
        let serverListenTarget = defaultSockPath;
        if (nextTargetKey) {
            const [kindPart, ...rest] = nextTargetKey.split("/");
            const instName = rest.join("/");
            if (!instName || (kindPart !== "Impl" && kindPart !== "App")) {
                throw Error(`无效的目标配置键: ${nextTargetKey}`);
            }
            const targetDir = this.projectDir(kindPart === "Impl" ? "impl" : "app", instName);
            const targetCfg = await this.readRawConfigObj(targetDir);
            if (!targetCfg?.philia) {
                throw Error(`目标配置 ${nextTargetKey} 未包含有效的 philia RPC 配置段`);
            }
            const targetRole = targetCfg.philia.role === "Client" ? "Client" : "Server";
            if (reqCfg?.role) {
                nextRole = reqCfg.role;
            }
            else {
                nextRole = targetRole === "Server" ? "Client" : "Server";
            }
            if (nextRole === "Client") {
                if (targetRole !== "Server" && reqCfg?.path === undefined) {
                    throw Error(`目标配置 ${nextTargetKey} 的角色是 Client（主动连接方），无法作为服务端被连接；请改选 Server 角色项目或切换 WebTTY 为 Server 监听模式`);
                }
                const resolved = this.resolveConnectTargetForServerProject(targetDir, targetCfg.philia);
                nextType = reqCfg?.type ?? resolved.transport;
                resolvedClientTarget =
                    reqCfg?.path !== undefined && String(reqCfg.path).trim() !== ""
                        ? String(reqCfg.path).trim()
                        : resolved.endpoint;
            }
            else {
                // Server mode matching an existing Client config's target endpoint
                nextType = reqCfg?.type ?? (targetCfg.philia.type === "WebSocket" ? "WebSocket" : "Socket");
                const firstRaw = Array.isArray(targetCfg.philia.path)
                    ? targetCfg.philia.path[0]
                    : targetCfg.philia.path;
                if (nextType === "WebSocket") {
                    const parsed = parseWsOrHttpEndpoint(reqCfg?.path ?? firstRaw, "ws");
                    serverListenTarget = parsed?.port ?? 2536;
                }
                else if (reqCfg?.path !== undefined && String(reqCfg.path).trim()) {
                    serverListenTarget = stripLocalRpcPrefix(String(reqCfg.path).trim());
                }
                else if (typeof firstRaw === "string" && firstRaw.trim()) {
                    const stripped = stripLocalRpcPrefix(firstRaw.trim());
                    serverListenTarget = Path.isAbsolute(stripped)
                        ? stripped
                        : Path.resolve(targetDir, stripped);
                }
            }
        }
        else if (nextRole === "Client") {
            if (reqCfg?.path === undefined || String(reqCfg.path).trim() === "") {
                throw Error("客户端模式必须选择目标配置或填写目标连接地址");
            }
            const raw = String(reqCfg.path).trim();
            if (nextType === "WebSocket") {
                const parsed = parseWsOrHttpEndpoint(raw, "ws");
                if (!parsed)
                    throw Error(`无效的 WebSocket 地址: ${raw}`);
                resolvedClientTarget = parsed.display;
            }
            else if (/^(Impl|App)\/[^/\\]+$/.test(raw)) {
                nextTargetKey = raw;
                const [kPart, instName] = raw.split("/");
                const tDir = this.projectDir(kPart === "Impl" ? "impl" : "app", instName);
                const tCfg = await this.readRawConfigObj(tDir);
                const resolved = this.resolveConnectTargetForServerProject(tDir, tCfg?.philia);
                resolvedClientTarget = resolved.endpoint;
            }
            else {
                resolvedClientTarget = raw;
            }
        }
        else {
            // Server mode without targetKey
            if (nextType === "WebSocket") {
                const portNum = reqCfg?.path !== undefined && String(reqCfg.path).trim() !== "" ? Number(reqCfg.path) : 0;
                if (!Number.isInteger(portNum) || portNum < 0 || portNum > 65535) {
                    throw Error("WebSocket 监听端口必须在 0-65535 之间");
                }
                serverListenTarget = portNum;
            }
            else if (reqCfg?.path !== undefined && String(reqCfg.path).trim() !== "") {
                serverListenTarget = String(reqCfg.path).trim();
            }
        }
        const logger = this.hostMods.LoggerMod.getLogger("WEB-TTY");
        const philiaConfig = nextRole === "Client"
            ? {
                name: "Philia",
                type: nextType,
                role: "Client",
                path: [resolvedClientTarget],
                opts: {
                    meta: { id: this.ttyInstanceId, name: "Philia-WebTTY" },
                },
            }
            : {
                name: "Philia",
                type: nextType,
                role: "Server",
                path: serverListenTarget,
                opts: {
                    meta: { id: this.ttyInstanceId, name: "Philia-WebTTY" },
                },
            };
        const impl = new this.hostMods.TtyImplClass(logger, philiaConfig);
        impl.path = ttyDir;
        impl.self = { id: "10000", name: "Philia 沙盒机器人" };
        impl.user = { id: "20001", name: "测试开发者" };
        impl.group = { id: "80001", name: "Philia 插件测试群" };
        // 1. Intercept outbound bot sendMsg calls
        const origSendMsg = impl.handle.sendMsg.bind(impl.handle);
        impl.handle.sendMsg = async (req) => {
            const ret = await origSendMsg(req);
            const stored = impl.event_message_map.get(ret.id);
            const segs = Array.isArray(req.data) ? req.data : [req.data];
            this.appendTtyBubble({
                id: ret.id,
                direction: "outbound",
                scene: req.scene === "group" ? "group" : "user",
                senderId: impl.self.id,
                senderName: impl.self.name,
                ...(req.scene === "group" ? { groupId: req.id, groupName: impl.group.name } : {}),
                summary: stored?.summary ??
                    segs.map((s) => (typeof s === "string" ? s : (s?.data ?? `[${s?.type}]`))).join(""),
                segments: segs.map((s) => (typeof s === "string" ? { type: "text", data: s } : s)),
                timestamp: Date.now(),
            });
            return ret;
        };
        // 1b. Intercept outbound sendMultiMsg (forward message bundle)
        if (typeof impl.handle.sendMultiMsg === "function") {
            const origSendMulti = impl.handle.sendMultiMsg.bind(impl.handle);
            impl.handle.sendMultiMsg = async (req) => {
                const ret = await origSendMulti(req);
                const nodes = Array.isArray(req?.data) ? req.data : [];
                this.appendTtyBubble({
                    id: typeof ret?.id === "string" ? ret.id : ulid(),
                    direction: "outbound",
                    scene: req?.scene === "group" ? "group" : "user",
                    senderId: impl.self.id,
                    senderName: impl.self.name,
                    ...(req?.scene === "group" ? { groupId: req.id, groupName: impl.group.name } : {}),
                    summary: `[合并转发消息 · 共 ${nodes.length} 条记录]`,
                    segments: nodes,
                    timestamp: Date.now(),
                });
                return ret;
            };
        }
        // 2. Intercept outbound bot delMsg (recall)
        if (typeof impl.handle.delMsg === "function") {
            const origDelMsg = impl.handle.delMsg.bind(impl.handle);
            impl.handle.delMsg = async (req) => {
                const targetId = typeof req === "string" ? req : String(req?.id ?? "");
                const ret = await origDelMsg(req);
                const msg = this.ttyMessages.find(m => m.id === targetId);
                if (msg)
                    msg.recalled = true;
                this.appendTtyBubble({
                    id: ulid(),
                    direction: "system",
                    scene: msg?.scene ?? "group",
                    senderId: impl.self.id,
                    senderName: impl.self.name,
                    summary: `机器人撤回了消息 (${targetId.slice(-6) || "unknown"})`,
                    segments: [],
                    timestamp: Date.now(),
                    systemKind: "recall",
                });
                return ret;
            };
        }
        // 3. Intercept outbound bot sendPoke
        const origSendPoke = typeof impl.handle.sendPoke === "function"
            ? impl.handle.sendPoke.bind(impl.handle)
            : async () => true;
        impl.handle.sendPoke = async (req) => {
            const ret = await origSendPoke(req);
            const scene = req?.scene === "group" ? "group" : "user";
            const targetUser = req?.tid ?? req?.uid ?? req?.id ?? impl.user.id;
            this.appendTtyBubble({
                id: ulid(),
                direction: "system",
                scene,
                senderId: impl.self.id,
                senderName: impl.self.name,
                ...(scene === "group"
                    ? { groupId: req?.id ?? impl.group.id, groupName: impl.group.name }
                    : {}),
                summary: `机器人戳了戳用户 ${targetUser}`,
                segments: [],
                timestamp: Date.now(),
                systemKind: "poke",
            });
            return ret;
        };
        // 4. Intercept outbound bot setRequest (approve / reject friend & group requests)
        if (typeof impl.handle.setRequest === "function") {
            const origSetRequest = impl.handle.setRequest.bind(impl.handle);
            impl.handle.setRequest = async (req) => {
                const reqId = String(req?.id ?? "");
                const approve = req?.result !== false && req?.approve !== false;
                const pending = this.ttyPendingRequests.find(r => r.id === reqId);
                if (pending) {
                    pending.status = approve ? "approved" : "rejected";
                }
                const ret = await origSetRequest(req).catch(() => true);
                this.appendTtyBubble({
                    id: ulid(),
                    direction: "system",
                    scene: pending?.groupId ? "group" : "user",
                    senderId: impl.self.id,
                    senderName: impl.self.name,
                    summary: `机器人已${approve ? "同意" : "拒绝"}请求 (${pending?.requestType ?? "request"} #${reqId.slice(-6)})`,
                    segments: [],
                    timestamp: Date.now(),
                    systemKind: "request_handled",
                });
                return ret;
            };
        }
        this.ttyLastError = undefined;
        await impl.start();
        // Hook client close/connect callbacks on live Client instances so UI updates immediately
        const notifyTtyState = () => {
            this.ttyLastOpenCount = this.countOpenTtyClients();
            this.emit({ type: "tty_updated", tty: this.getTtyState() });
        };
        if (impl.philia?.clients) {
            for (const cli of impl.philia.clients) {
                const prevConn = cli.connected_fn;
                cli.connected_fn = (...args) => {
                    prevConn?.apply(cli, args);
                    notifyTtyState();
                };
                const prevClosed = cli.closed_fn;
                cli.closed_fn = (...args) => {
                    prevClosed?.apply(cli, args);
                    notifyTtyState();
                };
            }
        }
        this.ttyImpl = impl;
        this.ttyRunning = true;
        this.ttyRole = nextRole;
        this.ttyTransport = nextType;
        this.ttyTargetKey = nextTargetKey;
        this.ttyTargetEndpoint = nextRole === "Client" ? resolvedClientTarget : undefined;
        if (nextRole === "Server") {
            if (nextType === "WebSocket") {
                const addr = impl.philia?.server?.server?.address?.();
                const boundPort = typeof addr === "object" && addr && typeof addr.port === "number"
                    ? addr.port
                    : Number(serverListenTarget) || undefined;
                this.ttyWsPort = boundPort;
                this.ttyListenPath = boundPort ? `ws://127.0.0.1:${boundPort}` : "";
            }
            else {
                this.ttyWsPort = undefined;
                this.ttyListenPath = String(serverListenTarget);
            }
        }
        else {
            this.ttyWsPort = undefined;
            this.ttyListenPath = resolvedClientTarget;
        }
        this.ttyLastOpenCount = this.countOpenTtyClients();
        const state = this.getTtyState();
        this.emit({ type: "tty_updated", tty: state });
        return state;
    }
    async stopTtySandbox() {
        if (this.ttyImpl) {
            await this.ttyImpl.philia?.stop?.().catch(() => { });
            this.ttyImpl = null;
        }
        this.ttyRunning = false;
        this.ttyWsPort = undefined;
        this.ttyLastError = undefined;
        this.ttyLastOpenCount = 0;
        const state = this.getTtyState();
        this.emit({ type: "tty_updated", tty: state });
        return state;
    }
    async ensureTtyReadyForDispatch() {
        if (!this.ttyRunning || !this.ttyImpl) {
            if (this.ttyRole === "Client" || this.ttyTargetKey) {
                throw Error("WebTTY 客户端尚未启动，请先选择目标配置并点击建立连接");
            }
            await this.startTtySandbox();
        }
        if (this.ttyRole === "Client" && this.countOpenTtyClients() === 0) {
            throw Error(`WebTTY 客户端尚未连上目标服务端 (${this.ttyTargetKey || this.ttyTargetEndpoint || "unknown"})，请确认目标项目已启动并处于 Server 监听状态`);
        }
        return this.ttyImpl;
    }
    async sendTtySandboxMessage(input) {
        const impl = await this.ensureTtyReadyForDispatch();
        const senderId = input.senderId?.trim() || "20001";
        const senderName = input.senderName?.trim() || "测试开发者";
        const groupId = input.groupId?.trim() || "80001";
        const groupName = input.groupName?.trim() || "Philia 插件测试群";
        impl.user = {
            id: senderId,
            name: senderName,
            ...(input.senderRole ? { role: input.senderRole } : {}),
        };
        impl.group = { id: groupId, name: groupName };
        const philiaSegs = input.segments.map(seg => {
            if (seg.type === "mention") {
                return seg.targetId === "all"
                    ? { type: "mention", data: "all" }
                    : {
                        type: "mention",
                        data: "user",
                        id: seg.targetId || impl.self.id,
                        name: seg.targetName || impl.self.name,
                    };
            }
            if (seg.type === "reply") {
                return { type: "reply", data: seg.targetId || "" };
            }
            if (seg.type === "image") {
                if (seg.base64Data) {
                    const cleanB64 = seg.base64Data.replace(/^data:[^;]+;base64,/, "");
                    if (cleanB64.length > 12 * 1024 * 1024) {
                        throw Error("上传图片大小超出沙盒限制 (最大 8MB)");
                    }
                    return {
                        type: "image",
                        name: seg.name || "upload.png",
                        mimeType: seg.mimeType || "image/png",
                        data: `base64://${cleanB64}`,
                    };
                }
                return { type: "image", name: seg.name || "sandbox.png", data: "url", url: seg.url || "" };
            }
            if (seg.type === "file") {
                const cleanB64 = (seg.base64Data || "").replace(/^data:[^;]+;base64,/, "");
                if (cleanB64.length > 12 * 1024 * 1024) {
                    throw Error("上传文件大小超出沙盒限制 (最大 8MB)");
                }
                return {
                    type: "file",
                    name: seg.name || "attachment.bin",
                    mimeType: seg.mimeType || "application/octet-stream",
                    data: cleanB64 ? `base64://${cleanB64}` : seg.url || "",
                };
            }
            return { type: "text", data: seg.text ?? "" };
        });
        const summary = philiaSegs
            .map(s => s.type === "text"
            ? s.data
            : s.type === "mention"
                ? `@${s.data === "all" ? "全体成员" : s.name}`
                : s.type === "file"
                    ? `[文件: ${s.name}]`
                    : s.type === "image"
                        ? `[图片: ${s.name}]`
                        : `[${s.type}]`)
            .join("");
        const msgId = ulid();
        const event = {
            id: msgId,
            type: "message",
            time: Math.floor(Date.now() / 1000),
            scene: input.scene,
            user: impl.user,
            ...(input.scene === "group"
                ? {
                    group: impl.group,
                    member: {
                        id: senderId,
                        name: senderName,
                        card: senderName,
                        role: input.senderRole ?? "member",
                    },
                }
                : {}),
            message: philiaSegs,
            summary,
        };
        this.ttyMessages.push({
            id: msgId,
            direction: "inbound",
            scene: input.scene,
            senderId,
            senderName,
            senderRole: input.senderRole,
            ...(input.scene === "group" ? { groupId, groupName } : {}),
            summary,
            segments: philiaSegs,
            timestamp: Date.now(),
        });
        if (this.ttyMessages.length > 300)
            this.ttyMessages.shift();
        impl.event_message_map.set(msgId, event);
        await impl.event_handle.handle(event);
        const state = this.getTtyState();
        this.emit({ type: "tty_updated", tty: state });
        return state;
    }
    async simulateTtySandboxEvent(input) {
        const impl = await this.ensureTtyReadyForDispatch();
        const scene = input.scene ?? "group";
        const senderId = input.senderId?.trim() || "20001";
        const senderName = input.senderName?.trim() || "测试开发者";
        const groupId = input.groupId?.trim() || "80001";
        const groupName = input.groupName?.trim() || "Philia 插件测试群";
        const nowSec = Math.floor(Date.now() / 1000);
        const evId = ulid();
        impl.user = { id: senderId, name: senderName };
        impl.group = { id: groupId, name: groupName };
        if (input.eventKind === "group_recall" || input.eventKind === "friend_recall") {
            const targetMsg = (input.messageId && this.ttyMessages.find(m => m.id === input.messageId)) ||
                [...this.ttyMessages].reverse().find(m => m.direction === "inbound" && !m.recalled);
            if (targetMsg)
                targetMsg.recalled = true;
            const targetMsgId = targetMsg?.id ?? input.messageId ?? ulid();
            const recallScene = input.eventKind === "group_recall" ? "group" : "user";
            const noticeEvent = {
                id: evId,
                type: "notice",
                name: input.eventKind,
                time: nowSec,
                scene: recallScene,
                user: { id: senderId, name: senderName },
                operator: { id: senderId, name: senderName },
                message_id: targetMsgId,
                ...(recallScene === "group" ? { group: { id: groupId, name: groupName } } : {}),
            };
            await impl.event_handle.handle(noticeEvent);
            this.appendTtyBubble({
                id: evId,
                direction: "system",
                scene: recallScene,
                senderId,
                senderName,
                ...(recallScene === "group" ? { groupId, groupName } : {}),
                summary: `${senderName} 撤回了一条消息 (${targetMsgId.slice(-6)})`,
                segments: [],
                timestamp: Date.now(),
                systemKind: "recall",
            });
            return this.getTtyState();
        }
        if (input.eventKind === "poke") {
            const targetId = input.targetId?.trim() || impl.self.id;
            const noticeEvent = {
                id: evId,
                type: "notice",
                name: scene === "group" ? "group_poke" : "friend_poke",
                time: nowSec,
                scene,
                user: { id: senderId, name: senderName },
                operator: { id: senderId, name: senderName },
                target: { id: targetId, name: targetId === impl.self.id ? impl.self.name : targetId },
                ...(scene === "group" ? { group: { id: groupId, name: groupName } } : {}),
            };
            await impl.event_handle.handle(noticeEvent);
            this.appendTtyBubble({
                id: evId,
                direction: "system",
                scene,
                senderId,
                senderName,
                ...(scene === "group" ? { groupId, groupName } : {}),
                summary: `${senderName} 戳了戳 ${targetId === impl.self.id ? impl.self.name : targetId}`,
                segments: [],
                timestamp: Date.now(),
                systemKind: "poke",
            });
            return this.getTtyState();
        }
        if (input.eventKind === "group_member_increase") {
            const noticeEvent = {
                id: evId,
                type: "notice",
                name: "group_member_increase",
                time: nowSec,
                scene: "group",
                user: { id: senderId, name: senderName },
                operator: { id: senderId, name: senderName },
                group: { id: groupId, name: groupName },
            };
            await impl.event_handle.handle(noticeEvent);
            this.appendTtyBubble({
                id: evId,
                direction: "system",
                scene: "group",
                senderId,
                senderName,
                groupId,
                groupName,
                summary: `${senderName} (${senderId}) 加入了群聊 ${groupName}`,
                segments: [],
                timestamp: Date.now(),
                systemKind: "member_increase",
            });
            return this.getTtyState();
        }
        if (input.eventKind === "friend_request" ||
            input.eventKind === "group_add_request" ||
            input.eventKind === "group_invite_request") {
            const reqType = input.eventKind === "friend_request"
                ? "friend"
                : input.eventKind === "group_add_request"
                    ? "group_add"
                    : "group_invite";
            const reqScene = reqType === "friend" ? "user" : "group";
            const comment = input.comment?.trim() || "请求通过验证";
            const reqEvent = {
                id: evId,
                type: "request",
                name: reqType,
                time: nowSec,
                scene: reqScene,
                user: { id: senderId, name: senderName },
                comment,
                ...(reqScene === "group" ? { group: { id: groupId, name: groupName } } : {}),
            };
            impl.event_request_map?.set?.(evId, reqEvent);
            this.ttyPendingRequests.push({
                id: evId,
                requestType: reqType,
                senderId,
                senderName,
                ...(reqScene === "group" ? { groupId, groupName } : {}),
                comment,
                status: "pending",
                timestamp: Date.now(),
            });
            await impl.event_handle.handle(reqEvent);
            const labelMap = {
                friend: "好友添加申请",
                group_add: "加群验证申请",
                group_invite: "邀请机器人入群申请",
            };
            this.appendTtyBubble({
                id: evId,
                direction: "system",
                scene: reqScene,
                senderId,
                senderName,
                ...(reqScene === "group" ? { groupId, groupName } : {}),
                summary: `[${labelMap[reqType]}] ${senderName}: ${comment}`,
                segments: [],
                timestamp: Date.now(),
                systemKind: "request",
            });
            return this.getTtyState();
        }
        if (input.eventKind === "button_callback") {
            const cbData = input.callbackData ?? "";
            this.appendTtyBubble({
                id: ulid(),
                direction: "system",
                scene,
                senderId,
                senderName,
                ...(scene === "group" ? { groupId, groupName } : {}),
                summary: `${senderName} 点击了交互按钮回调: ${cbData}`,
                segments: [],
                timestamp: Date.now(),
                systemKind: "callback",
            });
            return this.sendTtySandboxMessage({
                scene,
                senderId,
                senderName,
                groupId,
                groupName,
                segments: [{ type: "text", text: cbData }],
            });
        }
        return this.getTtyState();
    }
}
function stripUnresolvedSecretMasks(obj) {
    if (Array.isArray(obj))
        return obj.map(stripUnresolvedSecretMasks);
    if (!obj || typeof obj !== "object")
        return obj;
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
        if (v === SECRET_MASK)
            continue;
        out[k] = stripUnresolvedSecretMasks(v);
    }
    return out;
}
function writeRedactedYamlPreview(rawText, redactedObj) {
    try {
        const doc = YAML.parseDocument(rawText);
        if (doc.errors.length > 0)
            return YAML.stringify(redactedObj);
        const syncSecrets = (cur, red, path) => {
            if (!red || typeof red !== "object")
                return;
            if (Array.isArray(red)) {
                for (let idx = 0; idx < red.length; idx++) {
                    const v = red[idx];
                    const nextPath = [...path, idx];
                    if (v === SECRET_MASK && cur?.[idx] !== undefined) {
                        doc.setIn(nextPath, SECRET_MASK);
                    }
                    else if (v && typeof v === "object") {
                        syncSecrets(cur?.[idx], v, nextPath);
                    }
                }
                return;
            }
            for (const [k, v] of Object.entries(red)) {
                const nextPath = [...path, k];
                if (v === SECRET_MASK && cur?.[k] !== undefined) {
                    doc.setIn(nextPath, SECRET_MASK);
                }
                else if (v && typeof v === "object") {
                    syncSecrets(cur?.[k], v, nextPath);
                }
            }
        };
        syncSecrets(doc.toJS({ maxAliasCount: 50 }), redactedObj, []);
        return doc.toString();
    }
    catch {
        return YAML.stringify(redactedObj);
    }
}
