import { AuthController } from "./auth.js";
import { WorkspaceCoordinator } from "./coordinator.js";
export interface StartWebUiOptions {
    workspaceRoot?: string;
    host?: string;
    port?: number;
    token?: string;
    staticDir?: string;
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
