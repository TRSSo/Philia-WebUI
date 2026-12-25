import child_process from "node:child_process";
import fss from "node:fs";
import fs from "node:fs/promises";
import Path from "node:path";
import stream from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import zlib from "node:zlib";
import { ulid } from "ulid";
import YAML from "yaml";
import { getFallbackProjectSchema, normalizeConfigWithSchema, redactConfigSecrets, restoreRedactedSecrets, validateConfigSchema, } from "../shared/schema.js";
import { connectManagerRpc, tryLoadHostPhilia, } from "./host-bridge.js";
import { assertSafeSegment, computeConfigHash, resolveConfinedPath, writeYamlAtomicPreservingComments, } from "./yaml-store.js";
export class WorkspaceCoordinator {
    workspaceRoot;
    bootId = ulid();
    hostMods = null;
    runtimes = new Map();
    listeners = new Set();
    logBatchBuffers = new Map();
    logFlushTimer;
    pollTimer;
    zstdActiveCount = 0;
    // Embedded Web TTY Sandbox state
    ttyImpl = null;
    ttyMessages = [];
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
            this.syncAllProjects().catch(() => { });
        }, 3000);
        this.pollTimer.unref?.();
    }
    async shutdown() {
        if (this.pollTimer)
            clearInterval(this.pollTimer);
        if (this.logFlushTimer)
            clearTimeout(this.logFlushTimer);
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
            conn.onClose(() => {
                if (rec.conn === conn) {
                    rec.conn = undefined;
                    rec.followingRpc = false;
                    this.broadcastProjectsSnapshot().catch(() => { });
                    this.broadcastNoticesSnapshot().catch(() => { });
                }
            });
            if (rec.logSubCount > 0 && !rec.followingRpc) {
                rec.followingRpc = true;
                await conn.call("followLog", { level: 0, handle: "receiveLog" }).catch(() => { });
            }
            return true;
        }
        catch {
            rec.conn = undefined;
            rec.followingRpc = false;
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
    async syncAllProjects() {
        if (this.hostMods?.ProjectRegistry?.refreshPlugins) {
            await this.hostMods.ProjectRegistry.refreshPlugins().catch(() => { });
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
            if (rec.conn?.open) {
                noticeCount = Number(await rec.conn.call("countNotice").catch(() => 0)) || 0;
            }
            const typeName = String(cfg.plugin ?? cfg.name ?? rec.instanceName);
            const pluginInfo = this.hostMods?.ProjectRegistry?.getPluginInfo?.(typeName);
            const runtime = pluginInfo
                ? pluginInfo.runtime === "rust"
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
            await this.hostMods.ProjectRegistry.refreshPlugins().catch(() => { });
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
        return [
            {
                kind: "impl",
                typeName: "OneBotv11",
                label: "OneBotv11 (内置协议)",
                runtime: "builtin",
                built: true,
            },
            {
                kind: "impl",
                typeName: "Milky",
                label: "Milky (内置协议)",
                runtime: "builtin",
                built: true,
            },
            {
                kind: "app",
                typeName: "OneBotv11",
                label: "OneBotv11 (内置协议)",
                runtime: "builtin",
                built: true,
            },
        ];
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
        // Include Embedded WebTTY if running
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
        const draft = {
            ...opts.config,
            id: opts.config.id || ulid(),
            name: opts.typeName,
            philia: {
                name: "Philia",
                ...opts.config.philia,
                opts: {
                    ...opts.config.philia?.opts,
                    meta: { id: ulid(), ...opts.config.philia?.opts?.meta },
                },
            },
        };
        const pluginInfo = this.hostMods?.ProjectRegistry?.getPluginInfo?.(opts.typeName);
        if (pluginInfo?.runtime === "rust" &&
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
            const runEntry = this.resolvePhiliaRunCommand(rec.dir);
            const child = child_process.spawn(runEntry.cmd, runEntry.args, {
                cwd: this.workspaceRoot,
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
    resolvePhiliaRunCommand(projectDir) {
        const candidates = [
            Path.join(this.workspaceRoot, "lib", "bin", "run.js"),
            Path.resolve(this.workspaceRoot, "../..", "lib", "bin", "run.js"),
        ];
        for (const script of candidates) {
            if (fss.existsSync(script)) {
                return { cmd: process.execPath, args: [script, projectDir] };
            }
        }
        return { cmd: "philia-rs", args: ["run", projectDir] };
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
        const clean = rawPath.replace(/\\/g, "/").replace(/^file:\/\//, "");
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
    // ==================== Workspace Plugins ====================
    async listPlugins() {
        if (this.hostMods?.ProjectRegistry?.refreshPlugins) {
            const list = await this.hostMods.ProjectRegistry.refreshPlugins();
            return list
                .filter((p) => p.name !== "Philia-WebUI" && p.name !== "philia-webui")
                .map((p) => ({
                name: p.name,
                sourceDir: p.sourceDir,
                runtime: p.runtime,
                kinds: p.kinds,
                built: Boolean(p.built),
                hasCargo: Boolean(p.hasCargo),
                description: p.description,
                manifest: p.manifest ?? {},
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
                        ? fss.existsSync(Path.join(pDir, "target", "release"))
                        : fss.existsSync(Path.join(pDir, "lib")),
                    hasCargo,
                    description: manifest.desc ?? manifest.description,
                    manifest,
                });
            }
        }
        return out;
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
        const list = await this.hostMods.ProjectRegistry.refreshPlugins();
        const target = list.find((p) => p.name === name);
        if (!target)
            throw Error(`未找到插件 ${name}`);
        await this.hostMods.ProjectRegistry.buildPlugin(target);
        return this.listPlugins();
    }
    // ==================== Built-in Web TTY Chat Sandbox ====================
    getTtyState() {
        return {
            running: this.ttyRunning,
            listenPath: this.ttyListenPath,
            connectedClients: this.ttyImpl?.philia?.clients?.size ?? 0,
            botSelf: this.ttyImpl?.self ?? { id: "webui_bot", name: "Philia 测试机器人" },
            messages: this.ttyMessages.slice(-200),
        };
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
        // Intercept outbound bot sendMsg calls so replies stream directly into WebUI chat bubbles!
        const origSendMsg = impl.handle.sendMsg.bind(impl.handle);
        impl.handle.sendMsg = async (req) => {
            const ret = await origSendMsg(req);
            const stored = impl.event_message_map.get(ret.id);
            const segs = Array.isArray(req.data) ? req.data : [req.data];
            this.ttyMessages.push({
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
            if (this.ttyMessages.length > 300)
                this.ttyMessages.shift();
            this.emit({ type: "tty_updated", tty: this.getTtyState() });
            return ret;
        };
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
                return { type: "image", name: "sandbox.png", data: "url", url: seg.url || "" };
            }
            return { type: "text", data: seg.text ?? "" };
        });
        const summary = philiaSegs
            .map(s => s.type === "text"
            ? s.data
            : s.type === "mention"
                ? `@${s.data === "all" ? "全体成员" : s.name}`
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
                if (v === "••••••••" && cur?.[k] !== undefined) {
                    doc.setIn(nextPath, "••••••••");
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
