import { type WebUiServerHandle } from "./server/index.js";
export interface WebUiPluginProjectConfig {
    id: string;
    name: string;
    host?: string;
    port?: number;
    access_token?: string;
    philia?: Record<string, unknown>;
}
/**
 * 可选 Philia 插件发现入口（支持在 plugin/Philia-WebUI 下作为托管项目启动，更推荐直接运行 `node . webui`）
 */
export declare class Project {
    config: WebUiPluginProjectConfig;
    handle?: WebUiServerHandle;
    constructor(config: WebUiPluginProjectConfig);
    static getConfigSchema(name?: string): {
        $schema: string;
        type: string;
        title: string;
        required: string[];
        properties: {
            id: {
                type: string;
                "x-philia": {
                    autoGenerate: string;
                    readonly: boolean;
                    widget: string;
                    order: number;
                };
            };
            name: {
                type: string;
                default: string;
                "x-philia": {
                    readonly: boolean;
                    skipInWizard: boolean;
                    order: number;
                };
            };
            host: {
                type: string;
                default: string;
                title: string;
                "x-philia": {
                    title: string;
                    prompt: string;
                    widget: string;
                    order: number;
                };
            };
            port: {
                type: string;
                minimum: number;
                maximum: number;
                default: number;
                title: string;
                "x-philia": {
                    title: string;
                    prompt: string;
                    widget: string;
                    order: number;
                };
            };
        };
    };
    verifyConfig(): void;
    start(): Promise<void>;
    stop(): Promise<void>;
}
