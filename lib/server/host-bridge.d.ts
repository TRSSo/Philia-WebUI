export interface ManagerRpcConnection {
    readonly open: boolean;
    call<T = any>(method: string, params?: unknown): Promise<T>;
    onPush(method: string, handler: (payload: any) => void): void;
    offPush(method: string): void;
    onClose(cb: () => void): void;
    close(): Promise<void>;
}
export interface HostPhiliaModules {
    ProjectRegistry: any;
    PhiliaProjectMod: any;
    SchemaMod: any;
    SocketMod: any;
    LoggerMod: any;
    ProtocolCommonMod: any;
    TtyImplClass: any;
}
export declare function tryLoadHostPhilia(workspaceRoot: string): Promise<HostPhiliaModules | null>;
export declare function computeOverlongUdsCandidates(socketFilePath: string): string[];
export declare function connectManagerRpc(projectDir: string, hostMods: HostPhiliaModules | null): Promise<ManagerRpcConnection>;
