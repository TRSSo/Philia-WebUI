import Path from "node:path";
import { startWebUiServer } from "./server/index.js";
/**
 * 可选 Philia 插件发现入口（支持在 plugin/Philia-WebUI 下作为托管项目启动，更推荐直接运行 `node . webui`）
 */
export class Project {
    config;
    handle;
    constructor(config) {
        this.config = config;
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
                    "x-philia": { autoGenerate: "ulid", readonly: true, widget: "hidden", order: 1 },
                },
                name: {
                    type: "string",
                    default: name,
                    "x-philia": { readonly: true, skipInWizard: true, order: 2 },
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
            },
        };
    }
    verifyConfig() {
        if (this.config.port !== undefined && (this.config.port < 1 || this.config.port > 65535)) {
            throw TypeError("WebUI 端口必须在 1-65535 之间");
        }
    }
    async start() {
        const workspaceRoot = Path.resolve(process.cwd(), "../../..");
        this.handle = await startWebUiServer({
            workspaceRoot,
            host: this.config.host,
            port: this.config.port,
            token: this.config.access_token,
        });
    }
    async stop() {
        await this.handle?.close();
        this.handle = undefined;
    }
}
