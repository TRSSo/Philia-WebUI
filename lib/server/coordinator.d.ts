import { type PhiliaOptionItem } from "../shared/schema.js";
import type { LogFileCategoryDto, LoggerEventDto, NoticeDto, PluginMarketCatalogItemDto, PluginSummaryDto, ProjectConfigResponseDto, ProjectKind, ProjectMetricsDto, ProjectSummaryDto, ProjectTemplateDto, SchemaBundleDto, SubPluginInfoDto, TopologyGraphDto, TtySegmentInput, TtySimulateEventInput, TtyStateDto, WorkspaceBackupBundleDto, WsServerFrame } from "../shared/types.js";
import { type HostPhiliaModules } from "./host-bridge.js";
export declare class WorkspaceCoordinator {
    workspaceRoot: string;
    readonly bootId: string;
    hostMods: HostPhiliaModules | null;
    private runtimes;
    private listeners;
    private logBatchBuffers;
    private logFlushTimer?;
    private packetBatchBuffers;
    private packetFlushTimer?;
    private pollTimer?;
    private zstdActiveCount;
    private ttyImpl;
    private ttyMessages;
    private ttyPendingRequests;
    private ttyRunning;
    private ttyListenPath;
    constructor(workspaceRoot: string);
    init(): Promise<void>;
    shutdown(): Promise<void>;
    onBroadcast(cb: (frame: WsServerFrame) => void): () => void;
    private emit;
    private workspacePluginDirs;
    private projectDir;
    private projectKey;
    private ensureRuntimeRecord;
    private runWithProjectLock;
    private attachManagerSocketIfRunning;
    private enqueueLogEvent;
    private enqueuePacketEvent;
    subscribeProjectLogs(projectKey: string, level?: number): Promise<void>;
    unsubscribeProjectLogs(projectKey: string): Promise<void>;
    subscribeProjectPackets(projectKey: string, includeHeartbeat?: boolean): Promise<void>;
    unsubscribeProjectPackets(projectKey: string): Promise<void>;
    private sampleRuntimeMetrics;
    getProjectMetrics(kind: ProjectKind, instanceName: string): Promise<ProjectMetricsDto | null>;
    private readRawConfigObj;
    private findLocalPluginManifest;
    syncAllProjects(): Promise<ProjectSummaryDto[]>;
    listProjects(): Promise<ProjectSummaryDto[]>;
    broadcastProjectsSnapshot(): Promise<void>;
    broadcastNoticesSnapshot(): Promise<void>;
    listTemplates(): Promise<ProjectTemplateDto[]>;
    resolveDynamicSources(): Promise<Record<string, PhiliaOptionItem[]>>;
    getSchemaForType(kind: ProjectKind, typeName: string): Promise<SchemaBundleDto>;
    validateCandidateConfig(kind: ProjectKind, typeName: string, candidate: Record<string, any>, instanceDir?: string): Promise<{
        valid: boolean;
        errors: Array<{
            path: string;
            message: string;
        }>;
        normalized: Record<string, any>;
    }>;
    createProject(opts: {
        kind: ProjectKind;
        typeName: string;
        instanceName: string;
        config: Record<string, any>;
    }): Promise<ProjectSummaryDto>;
    getProjectConfig(kind: ProjectKind, instanceName: string): Promise<ProjectConfigResponseDto>;
    saveProjectConfig(kind: ProjectKind, instanceName: string, payload: {
        config?: Record<string, any>;
        rawYaml?: string;
    }): Promise<ProjectConfigResponseDto>;
    startProject(kind: ProjectKind, instanceName: string): Promise<void>;
    private resolvePhiliaRunCommand;
    stopProject(kind: ProjectKind, instanceName: string): Promise<void>;
    private stopProjectUnlocked;
    restartProject(kind: ProjectKind, instanceName: string): Promise<void>;
    deleteProject(kind: ProjectKind, instanceName: string): Promise<void>;
    listProjectSubPlugins(kind: ProjectKind, instanceName: string): Promise<SubPluginInfoDto[]>;
    setProjectSubPluginEnabled(kind: ProjectKind, instanceName: string, payload: {
        id?: string;
        name?: string;
        enabled: boolean;
    }): Promise<SubPluginInfoDto[]>;
    reloadProjectSubPlugins(kind: ProjectKind, instanceName: string): Promise<SubPluginInfoDto[]>;
    exportWorkspaceBackup(): Promise<WorkspaceBackupBundleDto>;
    importWorkspaceBackup(payload: {
        bundle: WorkspaceBackupBundleDto;
        overwrite?: boolean;
    }): Promise<{
        imported: string[];
        skipped: string[];
    }>;
    getMemoryLogs(kind: ProjectKind, instanceName: string, opts: {
        level?: number;
        lines?: number;
        time?: number;
    }): Promise<LoggerEventDto[]>;
    listLogFiles(kind: ProjectKind, instanceName: string): Promise<LogFileCategoryDto[]>;
    readLogFileContent(kind: ProjectKind, instanceName: string, category: string, fileName: string, maxLines?: number): Promise<{
        content: string;
        truncated: boolean;
        totalLines: number;
    }>;
    listAllNotices(): Promise<NoticeDto[]>;
    handleNotice(kind: ProjectKind, instanceName: string, noticeId: string, payload: {
        data?: string;
        revision?: number;
        action?: "submit" | "cancel";
    }): Promise<{
        result?: string;
    }>;
    buildTopologyGraph(): Promise<TopologyGraphDto>;
    private matchTopologyTarget;
    linkTopologyProjects(implName: string, appName: string): Promise<TopologyGraphDto>;
    unlinkTopologyEdge(clientKey: string, rawPath: string): Promise<TopologyGraphDto>;
    private inspectPluginGitMeta;
    listPlugins(): Promise<PluginSummaryDto[]>;
    listPluginMarket(): Promise<PluginMarketCatalogItemDto[]>;
    private validateGitRepoUrl;
    installGitPlugin(opts: {
        repoUrl: string;
        name?: string;
        branch?: string;
    }): Promise<{
        pluginName: string;
        branch: string;
        plugins: PluginSummaryDto[];
    }>;
    updateGitPlugin(name: string): Promise<{
        branch?: string;
        commit?: string;
        plugins: PluginSummaryDto[];
    }>;
    scaffoldPlugin(opts: {
        name: string;
        runtime: "typescript" | "rust";
    }): Promise<PluginSummaryDto[]>;
    buildWorkspacePlugin(name: string): Promise<PluginSummaryDto[]>;
    getTtyState(): TtyStateDto;
    private appendTtyBubble;
    startTtySandbox(): Promise<TtyStateDto>;
    stopTtySandbox(): Promise<TtyStateDto>;
    sendTtySandboxMessage(input: {
        scene: "user" | "group";
        senderId?: string;
        senderName?: string;
        senderRole?: "owner" | "admin" | "member";
        groupId?: string;
        groupName?: string;
        segments: TtySegmentInput[];
    }): Promise<TtyStateDto>;
    simulateTtySandboxEvent(input: TtySimulateEventInput): Promise<TtyStateDto>;
}
