import { type WebUiServerHandle } from "./server/index.js";
import { type PhiliaJsonSchema } from "./shared/schema.js";
export interface WebUiPluginProjectConfig {
    id: string;
    name: string;
    plugin?: string;
    host?: string;
    port?: number;
    access_token?: string;
    viewer_token?: string;
    allowed_origins?: string[];
    session_ttl_hours?: number;
    trust_proxy?: boolean;
    public_url?: string;
    auto_restart?: boolean;
    alert_webhook_url?: string;
    plugin_registry_url?: string;
    logger?: {
        level?: string;
    };
    manager?: Record<string, unknown>;
    philia?: Record<string, unknown>;
}
/**
 * Philia 托管插件入口（支持在 TUI 中创建配置文件并作为受管项目启动/停止，亦兼容 `node . webui`）
 */
export declare class Project {
    config: WebUiPluginProjectConfig;
    static requiresPhilia: boolean;
    handle?: WebUiServerHandle;
    logger?: {
        info?: (...args: unknown[]) => void;
        warn?: (...args: unknown[]) => void;
    };
    manager?: {
        notice?: {
            set?: (item: Record<string, unknown>) => unknown;
        };
    };
    constructor(config: WebUiPluginProjectConfig);
    static getConfigSchema(name?: string): PhiliaJsonSchema;
    static createConfig(name?: string, opts?: {
        nonInteractive?: boolean;
    }): Promise<WebUiPluginProjectConfig>;
    verifyConfig(): void;
    start(): Promise<void>;
    stop(): Promise<void>;
}
