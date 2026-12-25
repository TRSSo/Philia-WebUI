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
import { connectManagerRpc, tryLoadHostPhilia, } from "./host-bridge.js";
import { assertSafeSegment, computeConfigHash, resolveConfinedPath, writeYamlAtomicPreservingComments, } from "./yaml-store.js";
const execFileAsync = promisify(child_process.execFile);
const OFFICIAL_PLUGIN_MARKET = [
    {
        id: "Philia-Impl-ICQQ",
        name: "Philia-Impl-ICQQ",
        repoUrl: "https://github.com/TRSSo/Philia-Impl-ICQQ.git",
        runtime: "typescript",
        kinds: ["impl"],
        description: "ICQQ 协议实现端适配器，支持二维码、滑块验证与设备锁短信 Notice v2 交互登录",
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
];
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
    pollTimer;
    zstdActiveCount = 0;
    // Embedded Web TTY Sandbox state
    ttyImpl = null;
    ttyMessages = [];
    ttyPendingRequests = [];
    ttyRunning = false;
    ttyListenPath = "";
    constructor(workspaceRoot) {
        this.workspaceRoot = workspaceRoot;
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
        }, 3000);
        this.pollTimer.unref?.();
    }
    async shutdown() {
        if (this.pollTimer)
            clearInterval(this.pollTimer);
        if (this.logFlushTimer)
            clearTimeout(this.logFlushTimer);
        if (this.packetFlushTimer)
            clearTimeout(this.packetFlushTimer);
        await this.stopTtySandbox().catch(() => { });
        await Promise.allSettled([...this.runtimes.values()].map(r => r.conn?.close()));
        this.runtimes.clear();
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
            if (!rec.activeConfigHash) {
                const cfg = await this.readRawConfigObj(rec.dir);
                if (cfg)
                    rec.activeConfigHash = computeConfigHash(cfg);
            }
            conn.onPush("newNotice", () => {
                this.broadcastNoticesSnapshot().catch(() => { });
                this.broadcastProjectsSnapshot().catch(() => { });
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
            conn.onClose(() => {
                if (rec.conn === conn) {
                    rec.conn = undefined;
                    rec.followingRpc = false;
                    rec.followingPacketsRpc = false;
                    rec.latestMetrics = undefined;
                    rec.lastMetricsSample = undefined;
                    this.broadcastProjectsSnapshot().catch(() => { });
                    this.broadcastNoticesSnapshot().catch(() => { });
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
            return true;
        }
        catch {
            rec.conn = undefined;
            rec.followingRpc = false;
            rec.followingPacketsRpc = false;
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
            const manifestFile = Path.join(pDir, "philia.yml");
            const manifest = fss.existsSync(manifestFile)
                ? (YAML.parse(await fs.readFile(manifestFile, "utf8").catch(() => "")) ?? {})
                : {};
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
            else if (rec.transientState === "ERROR") {
                state = "ERROR";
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
                ...(rec.lastError ? { lastError: rec.lastError } : {}),
                ...(metrics ? { metrics } : {}),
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
        if (this.ttyRunning && this.ttyListenPath) {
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
        const draft = {
            ...opts.config,
            id: opts.config.id || ulid(),
            name: opts.config.name || opts.typeName,
            ...(isExternalPlugin && !opts.config.plugin ? { plugin: opts.typeName } : {}),
            philia: {
                name: "Philia",
                ...opts.config.philia,
                opts: {
                    ...opts.config.philia?.opts,
                    meta: { id: ulid(), ...opts.config.philia?.opts?.meta },
                },
            },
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
    async startProject(kind, instanceName) {
        const rec = this.ensureRuntimeRecord(kind, instanceName);
        return this.runWithProjectLock(rec, async () => {
            if (await this.attachManagerSocketIfRunning(rec))
                return;
            const cfg = await this.readRawConfigObj(rec.dir);
            if (!cfg)
                throw Error("未找到有效的 config.yml");
            const typeName = String(cfg.plugin ?? cfg.name ?? instanceName);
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
            rec.lastError =
                errTail.trim() || `启动超时或进程提前退出 (code=${child.exitCode ?? "timeout"})`;
            await this.broadcastProjectsSnapshot();
            throw Error(rec.lastError);
        });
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
        return this.runWithProjectLock(rec, async () => {
            await this.stopProjectUnlocked(rec);
        });
    }
    async stopProjectUnlocked(rec) {
        if (!(await this.attachManagerSocketIfRunning(rec)) || !rec.conn) {
            rec.transientState = undefined;
            await this.broadcastProjectsSnapshot();
            return;
        }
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
        rec.followingRpc = false;
        rec.followingPacketsRpc = false;
        rec.latestMetrics = undefined;
        rec.lastMetricsSample = undefined;
        rec.transientState = undefined;
        await this.broadcastProjectsSnapshot();
    }
    async restartProject(kind, instanceName) {
        const rec = this.ensureRuntimeRecord(kind, instanceName);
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
        }).then(() => this.startProject(kind, instanceName));
    }
    async deleteProject(kind, instanceName) {
        const rec = this.ensureRuntimeRecord(kind, instanceName);
        await this.runWithProjectLock(rec, async () => {
            if (rec.conn?.open) {
                await this.stopProjectUnlocked(rec);
            }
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
            text = await fs.readFile(targetFile, "utf8");
        }
        const allLines = text.split(/\r?\n/);
        if (allLines.at(-1) === "")
            allLines.pop();
        const totalLines = allLines.length;
        const truncated = totalLines > maxLines;
        const sliced = truncated ? allLines.slice(-maxLines) : allLines;
        return { content: sliced.join("\n"), truncated, totalLines };
    }
    // ==================== Notices v2 ====================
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
    async buildTopologyGraph() {
        const implNodes = [];
        const appNodes = [];
        const edges = [];
        const warnings = [];
        const summaries = await this.listProjects();
        const summaryMap = new Map(summaries.map(s => [`${s.kind === "impl" ? "Impl" : "App"}/${s.instanceName}`, s]));
        const rawConfigs = new Map();
        for (const rec of this.runtimes.values()) {
            const cfg = (await this.readRawConfigObj(rec.dir)) ?? {};
            rawConfigs.set(rec.key, cfg);
            const sum = summaryMap.get(rec.key);
            const rpcType = String(cfg.philia?.type ?? "Socket");
            const rpcRole = String(cfg.philia?.role ?? "Server");
            const listenEndpoint = rpcRole === "Server"
                ? rpcType === "WebSocket"
                    ? `ws://127.0.0.1:${cfg.philia?.path}`
                    : String(cfg.philia?.path || `${rec.key}/Philia`)
                : "客户端主动连接";
            const node = {
                key: rec.key,
                kind: rec.kind,
                instanceName: rec.instanceName,
                typeName: sum?.typeName ?? rec.instanceName,
                state: sum?.state ?? "STOPPED",
                rpcType,
                rpcRole,
                listenEndpoint,
            };
            if (rec.kind === "impl")
                implNodes.push(node);
            else
                appNodes.push(node);
        }
        const allNodes = [...implNodes, ...appNodes];
        for (const [clientKey, cfg] of rawConfigs) {
            const ph = cfg.philia;
            if (ph?.role !== "Client")
                continue;
            const transport = (ph.type ?? "Socket");
            const paths = Array.isArray(ph.path)
                ? ph.path.map(String)
                : typeof ph.path === "string"
                    ? [ph.path]
                    : [];
            for (const rawPath of paths) {
                const matchedServer = this.matchTopologyTarget(clientKey, rawPath, transport, allNodes, rawConfigs);
                if (matchedServer) {
                    const fromKey = clientKey.startsWith("Impl/") ? clientKey : matchedServer.key;
                    const toKey = clientKey.startsWith("App/") ? clientKey : matchedServer.key;
                    const roleConflict = matchedServer.rpcRole !== "Server";
                    const typeConflict = matchedServer.rpcType !== transport;
                    const warn = roleConflict
                        ? `${matchedServer.key} 当前并非 Server 角色`
                        : typeConflict
                            ? `协议不匹配 (${transport} vs ${matchedServer.rpcType})`
                            : undefined;
                    if (warn)
                        warnings.push(`${clientKey} -> ${matchedServer.key}: ${warn}`);
                    edges.push({
                        id: `${clientKey}->${matchedServer.key}:${rawPath}`,
                        fromKey,
                        toKey,
                        clientKey,
                        transport,
                        rawPath,
                        healthy: !warn,
                        ...(warn ? { warning: warn } : {}),
                    });
                }
                else {
                    warnings.push(`${clientKey} 引用了外部或未找到的目标地址: ${rawPath}`);
                }
            }
        }
        return { implNodes, appNodes, edges, warnings };
    }
    matchTopologyTarget(clientKey, rawPath, transport, allNodes, rawConfigs) {
        const clean = rawPath.replace(/\\/g, "/").replace(/^(file|unix):\/\//, "");
        for (const node of allNodes) {
            if (node.key === clientKey)
                continue;
            if (clean === node.key ||
                clean.endsWith(`/${node.key}/Philia`) ||
                clean.includes(`../${node.key}/`)) {
                return node;
            }
            const cfg = rawConfigs.get(node.key);
            if (transport === "WebSocket" &&
                cfg?.philia?.type === "WebSocket" &&
                cfg.philia.role === "Server") {
                if (clean.endsWith(`:${cfg.philia.path}`) || clean.endsWith(`:${cfg.philia.path}/`)) {
                    return node;
                }
            }
        }
        return undefined;
    }
    async linkTopologyProjects(implName, appName) {
        const implDir = this.projectDir("impl", implName);
        const appDir = this.projectDir("app", appName);
        const implCfg = await this.readRawConfigObj(implDir);
        const appCfg = await this.readRawConfigObj(appDir);
        if (!implCfg || !appCfg)
            throw Error("连接的实现端或应用端项目不存在");
        const implRole = implCfg.philia?.role ?? "Server";
        if (implRole === "Server") {
            const targetExpr = implCfg.philia?.type === "WebSocket"
                ? `ws://127.0.0.1:${implCfg.philia.path}`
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
            await writeYamlAtomicPreservingComments(Path.join(appDir, "config.yml"), appCfg);
        }
        else {
            const targetExpr = appCfg.philia?.type === "WebSocket" && appCfg.philia?.role === "Server"
                ? `ws://127.0.0.1:${appCfg.philia.path}`
                : `App/${appName}`;
            const nextPaths = new Set(Array.isArray(implCfg.philia?.path) ? implCfg.philia.path.map(String) : []);
            nextPaths.add(targetExpr);
            implCfg.philia = {
                ...implCfg.philia,
                role: "Client",
                path: [...nextPaths],
            };
            if (appCfg.philia?.role !== "Server") {
                appCfg.philia = {
                    ...appCfg.philia,
                    name: appCfg.philia?.name ?? "Philia",
                    type: implCfg.philia?.type ?? "Socket",
                    role: "Server",
                    ...(implCfg.philia?.type === "WebSocket"
                        ? { path: typeof appCfg.philia?.path === "number" ? appCfg.philia.path : 2536 }
                        : {}),
                };
                await writeYamlAtomicPreservingComments(Path.join(appDir, "config.yml"), appCfg);
            }
            await writeYamlAtomicPreservingComments(Path.join(implDir, "config.yml"), implCfg);
        }
        await this.broadcastProjectsSnapshot();
        return this.buildTopologyGraph();
    }
    async unlinkTopologyEdge(clientKey, rawPath) {
        const [kindRaw, instanceName] = clientKey.split("/");
        const kind = kindRaw.toLowerCase() === "impl" ? "impl" : "app";
        const dir = this.projectDir(kind, instanceName);
        const cfg = await this.readRawConfigObj(dir);
        if (!cfg?.philia || !Array.isArray(cfg.philia.path))
            return this.buildTopologyGraph();
        const filtered = cfg.philia.path.map(String).filter((p) => p !== rawPath);
        if (filtered.length > 0) {
            cfg.philia.path = filtered;
        }
        else {
            cfg.philia.role = "Server";
            if (cfg.philia.type === "WebSocket")
                cfg.philia.path = 2536;
            else
                delete cfg.philia.path;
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
                const manifestFile = Path.join(pDir, "philia.yml");
                const manifest = fss.existsSync(manifestFile)
                    ? (YAML.parse(await fs.readFile(manifestFile, "utf8").catch(() => "")) ?? {})
                    : {};
                const gitMeta = await this.inspectPluginGitMeta(pDir);
                out.push({
                    name: e.name,
                    sourceDir: dirName,
                    runtime: hasCargo || manifest.runtime === "rust" ? "rust" : "typescript",
                    kinds: manifest.type === "impl"
                        ? ["impl"]
                        : manifest.type === "both"
                            ? ["impl", "app"]
                            : ["app"],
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
    async listPluginMarket() {
        const installed = await this.listPlugins();
        const installedNames = new Set(installed.map(p => p.name.toLowerCase()));
        const installedUrls = new Set(installed.map(p => p.gitRemoteUrl?.replace(/\.git$/i, "").toLowerCase()).filter(Boolean));
        return OFFICIAL_PLUGIN_MARKET.map(item => {
            const cleanUrl = item.repoUrl.replace(/\.git$/i, "").toLowerCase();
            return {
                ...item,
                installed: installedNames.has(item.name.toLowerCase()) || installedUrls.has(cleanUrl),
            };
        });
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
    async updateGitPlugin(name) {
        const safeName = assertSafeSegment(name, "插件名");
        let targetDir = "";
        for (const dirName of ["plugin", "plugins"]) {
            const candidate = Path.join(this.workspaceRoot, dirName, safeName);
            if (fss.existsSync(Path.join(candidate, ".git"))) {
                targetDir = candidate;
                break;
            }
        }
        if (!targetDir)
            throw Error(`插件 ${safeName} 不是通过 Git 克隆安装的仓库`);
        await execFileAsync("git", ["-C", targetDir, "pull", "--ff-only"], { timeout: 60000 });
        const gitMeta = await this.inspectPluginGitMeta(targetDir);
        const plugins = await this.listPlugins();
        return {
            branch: gitMeta.gitBranch,
            commit: gitMeta.gitCommit,
            plugins,
        };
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
                runtime: opts.runtime,
                type: "app",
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
    getTtyState() {
        return {
            running: this.ttyRunning,
            listenPath: this.ttyListenPath,
            connectedClients: this.ttyImpl?.philia?.clients?.size ?? 0,
            botSelf: this.ttyImpl?.self ?? { id: "webui_bot", name: "Philia 测试机器人" },
            messages: this.ttyMessages.slice(-200),
            pendingRequests: this.ttyPendingRequests.slice(-50),
        };
    }
    appendTtyBubble(bubble) {
        this.ttyMessages.push(bubble);
        if (this.ttyMessages.length > 300)
            this.ttyMessages.shift();
        this.emit({ type: "tty_updated", tty: this.getTtyState() });
    }
    async startTtySandbox() {
        if (this.ttyRunning)
            return this.getTtyState();
        if (!this.hostMods?.TtyImplClass || !this.hostMods?.LoggerMod) {
            throw Error("需在 Philia 宿主工作区下启用内置 TTY 协议沙盒");
        }
        const ttyDir = Path.join(this.workspaceRoot, "Project", "TTY");
        await fs.mkdir(ttyDir, { recursive: true });
        const sockPath = Path.join(ttyDir, "Philia");
        const logger = this.hostMods.LoggerMod.getLogger("WEB-TTY");
        const impl = new this.hostMods.TtyImplClass(logger, {
            name: "Philia",
            type: "Socket",
            role: "Server",
            path: sockPath,
        });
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
        await impl.start();
        this.ttyImpl = impl;
        this.ttyRunning = true;
        this.ttyListenPath = sockPath;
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
        const state = this.getTtyState();
        this.emit({ type: "tty_updated", tty: state });
        return state;
    }
    async sendTtySandboxMessage(input) {
        if (!this.ttyRunning || !this.ttyImpl) {
            await this.startTtySandbox();
        }
        const impl = this.ttyImpl;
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
        if (!this.ttyRunning || !this.ttyImpl) {
            await this.startTtySandbox();
        }
        const impl = this.ttyImpl;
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
            if (!red || typeof red !== "object" || Array.isArray(red))
                return;
            for (const [k, v] of Object.entries(red)) {
                const nextPath = [...path, k];
                if (v === SECRET_MASK && cur?.[k] !== undefined) {
                    doc.setIn(nextPath, SECRET_MASK);
                }
                else if (v && typeof v === "object" && !Array.isArray(v)) {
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
