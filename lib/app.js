import fss from "node:fs";
import Path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startWebUiServer } from "./server/index.js";
import { normalizeConfigWithSchema } from "./shared/schema.js";
function resolveWorkspaceRootFromCwd(cwd = process.cwd()) {
    if (process.env.PHILIA_WORKSPACE_ROOT) {
        return Path.resolve(process.env.PHILIA_WORKSPACE_ROOT);
    }
    const parentName = Path.basename(Path.dirname(cwd)).toLowerCase();
    const grandParentName = Path.basename(Path.resolve(cwd, "../.."));
    if ((parentName === "app" || parentName === "impl") && grandParentName === "Project") {
        return Path.resolve(cwd, "../../..");
    }
    const pkgRoot = Path.resolve(Path.dirname(fileURLToPath(import.meta.url)), "..");
    const containerName = Path.basename(Path.dirname(pkgRoot));
    if (containerName === "plugin" || containerName === "plugins") {
        return Path.resolve(pkgRoot, "../..");
    }
    return Path.resolve(cwd);
}
async function tryImportHostWizard(workspaceRoot) {
    const pkgRoot = Path.resolve(Path.dirname(fileURLToPath(import.meta.url)), "..");
    const roots = [
        workspaceRoot,
        Path.resolve(pkgRoot, "../.."),
        Path.resolve(pkgRoot, ".."),
        process.cwd(),
    ];
    for (const r of roots) {
        const tuiModPath = Path.join(r, "lib", "project", "schema", "tui.js");
        if (fss.existsSync(tuiModPath)) {
            try {
                const mod = await import(pathToFileURL(tuiModPath).href);
                if (typeof mod.renderCreateWizard === "function") {
                    return mod.renderCreateWizard;
                }
            }
            catch { }
        }
    }
    return null;
}
/**
 * Philia 托管插件入口（支持在 TUI 中创建配置文件并作为受管项目启动/停止，亦兼容 `node . webui`）
 */
export class Project {
    config;
    static requiresPhilia = false;
    handle;
    logger;
    manager;
    constructor(config) {
        this.config = config;
        this.verifyConfig();
    }
    static getConfigSchema(name = "Philia-WebUI") {
        return {
            $schema: "https://json-schema.org/draft/2020-12/schema",
            type: "object",
            title: "Philia WebUI 托管服务配置",
            required: ["id", "name", "host", "port"],
            properties: {
                id: {
                    type: "string",
                    minLength: 1,
                    "x-philia": {
                        title: "项目实例 ID",
                        autoGenerate: "ulid",
                        readonly: true,
                        widget: "hidden",
                        order: 1,
                    },
                },
                name: {
                    type: "string",
                    minLength: 1,
                    default: name,
                    "x-philia": {
                        title: "插件名称",
                        readonly: true,
                        skipInWizard: true,
                        order: 2,
                    },
                },
                host: {
                    type: "string",
                    default: "127.0.0.1",
                    title: "WebUI 监听地址",
                    "x-philia": {
                        title: "WebUI 监听地址",
                        prompt: "请输入 WebUI 监听地址:",
                        widget: "text",
                        order: 10,
                    },
                },
                port: {
                    type: "integer",
                    minimum: 1,
                    maximum: 65535,
                    default: 2530,
                    title: "WebUI 监听端口",
                    "x-philia": {
                        title: "WebUI 监听端口",
                        prompt: "请输入 WebUI 监听端口:",
                        widget: "port",
                        order: 11,
                    },
                },
                access_token: {
                    type: "string",
                    title: "访问密钥 (Access Token)",
                    description: "留空则首次启动时自动生成高强度随机密钥并写回配置文件",
                    "x-philia": {
                        title: "访问密钥 (可选，留空自动生成)",
                        prompt: "请输入自定义访问密钥 (直接回车自动生成):",
                        widget: "password",
                        secret: true,
                        omitIfEmpty: true,
                        order: 12,
                    },
                },
                viewer_token: {
                    type: "string",
                    title: "只读分享密码 (Viewer Token)",
                    description: "可选，设置后他人可用该密码以只读身份查看状态面板，也可在网页右上角钥匙图标中随时设置或关闭",
                    "x-philia": {
                        title: "只读分享密码 (可选)",
                        prompt: "请输入只读分享密码 (直接回车暂不开启):",
                        widget: "password",
                        secret: true,
                        omitIfEmpty: true,
                        order: 13,
                    },
                },
                trust_proxy: {
                    type: "boolean",
                    default: false,
                    title: "信任反向代理头",
                    description: "启用后才信任 x-forwarded-proto 设置 HTTPS Secure Cookie",
                    "x-philia": {
                        title: "信任反向代理 (x-forwarded-proto)",
                        widget: "checkbox",
                        order: 14,
                    },
                },
                public_url: {
                    type: "string",
                    title: "公网访问地址",
                    description: "可选，用于反向代理场景自动放行 WebSocket Origin 校验",
                    "x-philia": {
                        title: "公网访问地址 (可选)",
                        widget: "text",
                        omitIfEmpty: true,
                        order: 15,
                    },
                },
                auto_restart: {
                    type: "boolean",
                    default: false,
                    title: "异常掉线自动拉起",
                    description: "受管实例意外断开 Manager 连接时指数退避重启（120s 内超过 5 次触发熔断）",
                    "x-philia": {
                        title: "异常崩溃自动重启守护",
                        widget: "checkbox",
                        order: 16,
                    },
                },
                alert_webhook_url: {
                    type: "string",
                    title: "告警 Webhook URL",
                    description: "支持通用 JSON POST 或 Bark 推送地址，用于崩溃熔断与紧急扫码/滑块通知",
                    "x-philia": {
                        title: "告警 Webhook 地址 (可选)",
                        widget: "text",
                        secret: true,
                        omitIfEmpty: true,
                        order: 17,
                    },
                },
                plugin_registry_url: {
                    type: "string",
                    title: "远程插件市场索引 URL",
                    description: "可选，拉取远程 JSON 插件目录并与内置官方精选市场合并",
                    "x-philia": {
                        title: "远程插件市场索引 URL (可选)",
                        widget: "text",
                        omitIfEmpty: true,
                        order: 18,
                    },
                },
                session_ttl_hours: {
                    type: "integer",
                    minimum: 1,
                    default: 168,
                    title: "会话有效期（小时）",
                    description: "控制台登录会话 Cookie 的有效时长（小时），默认 168 小时（7 天）",
                    "x-philia": {
                        title: "会话有效期（小时）",
                        widget: "number",
                        order: 19,
                    },
                },
            },
        };
    }
    static async createConfig(name = "Philia-WebUI", opts) {
        const schema = Project.getConfigSchema(name);
        if (!opts?.nonInteractive) {
            const workspaceRoot = resolveWorkspaceRootFromCwd();
            const renderCreateWizard = await tryImportHostWizard(workspaceRoot);
            if (renderCreateWizard) {
                const created = await renderCreateWizard(schema, {
                    initialValues: { name },
                });
                return { ...created, plugin: name };
            }
        }
        const normalized = normalizeConfigWithSchema(schema, { name }, { isCreate: true, applyDefaults: true });
        return { ...normalized, plugin: name };
    }
    verifyConfig() {
        if (!this.config || typeof this.config !== "object") {
            throw TypeError("WebUI 项目配置无效");
        }
        if (this.config.port !== undefined &&
            (!Number.isInteger(this.config.port) || this.config.port < 0 || this.config.port > 65535)) {
            throw TypeError("WebUI 端口必须在 0-65535 之间");
        }
    }
    async start() {
        if (this.handle)
            return;
        const cwd = process.cwd();
        const workspaceRoot = resolveWorkspaceRootFromCwd(cwd);
        const localCfgFile = Path.join(cwd, "config.yml");
        const hasLocalCfg = fss.existsSync(localCfgFile);
        const parentKind = Path.basename(Path.dirname(cwd)).toLowerCase();
        const selfProjectKey = hasLocalCfg && (parentKind === "app" || parentKind === "impl")
            ? `${parentKind === "impl" ? "Impl" : "App"}/${Path.basename(cwd)}`
            : undefined;
        this.handle = await startWebUiServer({
            workspaceRoot,
            host: this.config.host,
            port: this.config.port,
            token: this.config.access_token,
            viewerToken: this.config.viewer_token,
            configPath: hasLocalCfg ? localCfgFile : undefined,
            selfProjectKey,
            trustProxy: this.config.trust_proxy,
            publicUrl: this.config.public_url,
            autoRestart: this.config.auto_restart,
            alertWebhookUrl: this.config.alert_webhook_url,
            pluginRegistryUrl: this.config.plugin_registry_url,
            sessionTtlHours: this.config.session_ttl_hours,
        });
        const logInfo = this.logger?.info ? this.logger.info.bind(this.logger) : console.log;
        logInfo(`[Philia-WebUI] 管理控制台已启动: ${this.handle.url}`);
        logInfo(`[Philia-WebUI] 免密一次性登录链接: ${this.handle.loginUrl}`);
        this.manager?.notice?.set?.({
            id: "webui-login-url",
            name: "WebUI 控制台访问地址",
            desc: `控制台监听地址: ${this.handle.url}\n免密登录链接: ${this.handle.loginUrl}`,
            input: false,
            v: 2,
            kind: "info",
            priority: "low",
            dismissible: true,
        });
    }
    async stop() {
        const cur = this.handle;
        this.handle = undefined;
        await cur?.close();
    }
}
