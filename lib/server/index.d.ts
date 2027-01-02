import { AuthController, type OutboundLookupFn } from "./auth.js";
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
    allowPrivateOutbound?: boolean;
    outboundLookupFn?: OutboundLookupFn;
}
export interface BrowserCommand {
    cmd: string;
    args: string[];
}
export declare function formatDisplayHost(rawHost: string): string;
export declare function normalizeBrowserUrl(rawUrl: string): string | null;
export declare function resolveBrowserCommand(url: string, platform?: NodeJS.Platform, env?: NodeJS.ProcessEnv): BrowserCommand | null;
export declare function openBrowser(url: string): boolean;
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
export declare function isViewerAllowedRequest(method: string, rawPath: string): boolean;
export declare function startWebUiServer(opts?: StartWebUiOptions): Promise<WebUiServerHandle>;
export default startWebUiServer;
