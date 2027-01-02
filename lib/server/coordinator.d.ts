import { type PhiliaOptionItem } from "../shared/schema.js";
import type { LogFileCategoryDto, LoggerEventDto, MetricsHistoryPointDto, NoticeDto, PluginMarketCatalogItemDto, PluginSummaryDto, ProjectConfigResponseDto, ProjectKind, ProjectMetricsDto, ProjectSummaryDto, ProjectTemplateDto, SchemaBundleDto, SubPluginInfoDto, TopologyGraphDto, TtyModeConfig, TtySegmentInput, TtySimulateEventInput, TtyStateDto, TtyTargetOptionDto, WorkspaceBackupBundleDto, WsServerFrame } from "../shared/types.js";
import { type OutboundLookupFn } from "./auth.js";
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
    private aiTraceBatchBuffers;
    private aiTraceFlushTimer?;
    private pollTimer?;
    private metricsTimer?;
    private zstdActiveCount;
    readonly selfProjectKey?: string;
    autoRestart: boolean;
    alertWebhookUrl?: string;
    pluginRegistryUrl?: string;
    readonly allowPrivateOutbound: boolean;
    readonly outboundLookupFn?: OutboundLookupFn;
    readonly restartBaseDelayMs: number;
    private shuttingDown;
    lastRemoteRegistryWarning?: string;
    private remoteMarketCache?;
    private ttyImpl;
    private ttyInstanceId;
    private ttyMessages;
    private ttyPendingRequests;
    private ttyRunning;
    private ttyListenPath;
    private ttyWsPort?;
    private ttyRole;
    private ttyTransport;
    private ttyTargetKey?;
    private ttyTargetEndpoint?;
    private ttyLastError?;
    private ttyLastOpenCount;
    updateSettings(patch: {
        autoRestart?: boolean;
        alertWebhookUrl?: string;
        pluginRegistryUrl?: string;
    }): void;
    constructor(workspaceRoot: string, opts?: {
        selfProjectKey?: string;
        autoRestart?: boolean;
        alertWebhookUrl?: string;
        pluginRegistryUrl?: string;
        restartBaseDelayMs?: number;
        allowPrivateOutbound?: boolean;
        outboundLookupFn?: OutboundLookupFn;
    });
    init(): Promise<void>;
    shutdown(): Promise<void>;
    sendAlertWebhook(event: "crash_loop" | "notice", payload: {
        title: string;
        body: string;
        projectKey?: string;
        noticeId?: string;
    }): Promise<boolean>;
    private handleUnexpectedDisconnect;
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
    private enqueueAiTraceEvent;
    subscribeProjectAiTrace(projectKey: string): Promise<void>;
    unsubscribeProjectAiTrace(projectKey: string): Promise<void>;
    callAiRpc<T = any>(instanceName: string, method: string, params?: unknown): Promise<T>;
    private sampleRuntimeMetrics;
    getProjectMetrics(kind: ProjectKind, instanceName: string): Promise<ProjectMetricsDto | null>;
    getProjectMetricsHistory(kind: ProjectKind, instanceName: string, windowKey?: "15m" | "1h"): MetricsHistoryPointDto[];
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
    private assertNotSelfHostedTarget;
    startProject(kind: ProjectKind, instanceName: string): Promise<void>;
    private startProjectUnlocked;
    private resolvePhiliaRunCommand;
    stopProject(kind: ProjectKind, instanceName: string): Promise<void>;
    private stopProjectUnlocked;
    restartProject(kind: ProjectKind, instanceName: string): Promise<void>;
    resetCrashLoop(kind: ProjectKind, instanceName: string, restart?: boolean): Promise<void>;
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
    private buildServerEndpointInfo;
    private buildClientTargetTokens;
    private queryLiveConnectionsMap;
    buildTopologyGraph(): Promise<TopologyGraphDto>;
    private matchTopologyTarget;
    private allocateUnusedWsPort;
    linkTopologyProjects(implName: string, appName: string): Promise<TopologyGraphDto>;
    unlinkTopologyEdge(clientKey: string, rawPath: string): Promise<TopologyGraphDto>;
    private inspectPluginGitMeta;
    listPlugins(): Promise<PluginSummaryDto[]>;
    private fetchRemotePluginRegistry;
    listPluginMarket(filter?: {
        runtime?: "typescript" | "rust";
        kind?: "impl" | "app";
        q?: string;
    }): Promise<PluginMarketCatalogItemDto[]>;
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
    private findPluginDir;
    private isGitWorkingTreeDirty;
    checkPluginUpdate(name: string): Promise<{
        branch?: string;
        localCommit?: string;
        remoteCommit?: string;
        updateAvailable: boolean;
        dirty: boolean;
    }>;
    updateGitPlugin(name: string, opts?: {
        resetToRemote?: boolean;
        build?: boolean;
    }): Promise<{
        prevCommit?: string;
        branch?: string;
        commit?: string;
        resetPerformed?: boolean;
        built?: boolean;
        plugins: PluginSummaryDto[];
    }>;
    uninstallPlugin(name: string, opts?: {
        force?: boolean;
    }): Promise<{
        removed: string;
        referencingProjects: string[];
        plugins: PluginSummaryDto[];
    }>;
    scaffoldPlugin(opts: {
        name: string;
        runtime: "typescript" | "rust";
    }): Promise<PluginSummaryDto[]>;
    buildWorkspacePlugin(name: string): Promise<PluginSummaryDto[]>;
    private countOpenTtyClients;
    private collectTtyPeers;
    getTtyState(): TtyStateDto;
    clearTtySandboxMessages(): TtyStateDto;
    listTtyTargets(): Promise<TtyTargetOptionDto[]>;
    private resolveConnectTargetForServerProject;
    private appendTtyBubble;
    startTtySandbox(reqCfg?: TtyModeConfig): Promise<TtyStateDto>;
    stopTtySandbox(): Promise<TtyStateDto>;
    private ensureTtyReadyForDispatch;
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
