import { AuthController } from "./auth.js";
import { WorkspaceCoordinator } from "./coordinator.js";
export interface StartWebUiOptions {
    workspaceRoot?: string;
    host?: string;
    port?: number;
    token?: string;
    viewerToken?: string;
    staticDir?: string;
    configPath?: string;
    selfProjectKey?: string;
    trustProxy?: boolean;
    publicUrl?: string;
    autoRestart?: boolean;
    alertWebhookUrl?: string;
    pluginRegistryUrl?: string;
    sessionTtlHours?: number;
    restartBaseDelayMs?: number;
}
export interface WebUiServerHandle {
    url: string;
    loginUrl: string;
    host: string;
    port: number;
    token: string;
    coordinator: WorkspaceCoordinator;
    auth: AuthController;
    close(): Promise<void>;
}
export declare function startWebUiServer(opts?: StartWebUiOptions): Promise<WebUiServerHandle>;
export default startWebUiServer;
