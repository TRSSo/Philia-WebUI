import { type PhiliaOptionItem } from "../shared/schema.js";
import type { LogFileCategoryDto, LoggerEventDto, NoticeDto, PluginSummaryDto, ProjectConfigResponseDto, ProjectKind, ProjectSummaryDto, ProjectTemplateDto, SchemaBundleDto, TopologyGraphDto, TtySegmentInput, TtyStateDto, WsServerFrame } from "../shared/types.js";
import { type HostPhiliaModules } from "./host-bridge.js";
export declare class WorkspaceCoordinator {
    workspaceRoot: string;
    readonly bootId: string;
    hostMods: HostPhiliaModules | null;
    private runtimes;
    private listeners;
    private logBatchBuffers;
    private logFlushTimer?;
    private pollTimer?;
    private zstdActiveCount;
    private ttyImpl;
    private ttyMessages;
    private ttyRunning;
    private ttyListenPath;
    constructor(workspaceRoot: string);
    init(): Promise<void>;
    shutdown(): Promise<void>;
    onBroadcast(cb: (frame: WsServerFrame) => void): () => void;
    private emit;
    private projectDir;
    private projectKey;
    private ensureRuntimeRecord;
    private runWithProjectLock;
    private attachManagerSocketIfRunning;
    private enqueueLogEvent;
    subscribeProjectLogs(projectKey: string, level?: number): Promise<void>;
    unsubscribeProjectLogs(projectKey: string): Promise<void>;
    private readRawConfigObj;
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
    listPlugins(): Promise<PluginSummaryDto[]>;
    scaffoldPlugin(opts: {
        name: string;
        runtime: "typescript" | "rust";
    }): Promise<PluginSummaryDto[]>;
    buildWorkspacePlugin(name: string): Promise<PluginSummaryDto[]>;
    getTtyState(): TtyStateDto;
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
}
