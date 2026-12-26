import type { PhiliaJsonSchema, PhiliaOptionItem } from "./schema.js";
export type ProjectKind = "impl" | "app";
export type ProjectRuntimeState = "STOPPED" | "STARTING" | "RUNNING_CLEAN" | "RUNNING_DIRTY" | "STOPPING" | "RESTARTING" | "CRASH_LOOP" | "ERROR";
export interface WebUiSettingsDto {
    trust_proxy: boolean;
    public_url?: string;
    auto_restart: boolean;
    alert_webhook_url?: string;
    plugin_registry_url?: string;
    session_ttl_hours: number;
}
export interface ProjectMetricsDto {
    pid: number;
    startedAt: number;
    uptimeMs: number;
    rssBytes?: number;
    heapUsedBytes?: number;
    cpuUserMicros?: number;
    cpuSystemMicros?: number;
    cpuPercent?: number;
    mps?: number;
    rxFrames: number;
    txFrames: number;
    inboundEvents: number;
    apiCalls: number;
}
export interface MetricsHistoryPointDto {
    ts: number;
    rssBytes?: number;
    cpuPercent?: number;
    mps: number;
    inboundEvents: number;
    apiCalls: number;
    errorPackets: number;
    p95RpcMs?: number;
}
export type AuthRole = "admin" | "viewer";
export interface AuditLogEntryDto {
    ts: number;
    ip: string;
    role: AuthRole;
    method: string;
    path: string;
    status: number;
    detail?: string;
}
export interface RpcPacketEventDto {
    projectKey: string;
    id: string;
    ts: number;
    peerId: string;
    peerName?: string;
    direction: "rx" | "tx";
    kind: "request" | "response" | "error";
    method: string;
    durationMs?: number;
    sizeBytes: number;
    previewJson: string;
}
export interface SubPluginInfoDto {
    id: string;
    name: string;
    desc: string;
    priority: number;
    file?: string;
    enabled: boolean;
    commands: string[];
    eventCount: number;
    middlewareCount: number;
    scheduleCount: number;
    hotReloadable: boolean;
}
export interface ProjectSummaryDto {
    id: string;
    kind: ProjectKind;
    instanceName: string;
    typeName: string;
    runtime: "builtin" | "typescript" | "rust";
    state: ProjectRuntimeState;
    noticeCount: number;
    rpcType?: string;
    rpcRole?: string;
    rpcTarget?: string;
    dirtyConfig: boolean;
    isSelf?: boolean;
    lastError?: string;
    restartAttemptCount?: number;
    metrics?: ProjectMetricsDto;
}
export interface ProjectTemplateDto {
    kind: ProjectKind;
    typeName: string;
    label: string;
    runtime: "builtin" | "typescript" | "rust";
    built: boolean;
    description?: string;
}
export interface SchemaBundleDto {
    kind: ProjectKind;
    typeName: string;
    schema: PhiliaJsonSchema;
    sources: Record<string, PhiliaOptionItem[]>;
}
export interface ProjectConfigResponseDto {
    kind: ProjectKind;
    instanceName: string;
    typeName: string;
    state: ProjectRuntimeState;
    dirtyConfig: boolean;
    config: Record<string, any>;
    rawYaml: string;
    schema: PhiliaJsonSchema;
    sources: Record<string, PhiliaOptionItem[]>;
}
export interface LoggerEventDto {
    projectKey: string;
    name: string;
    time: number;
    level: number;
    data: string[];
}
export interface LogFileCategoryDto {
    category: string;
    files: Array<{
        name: string;
        size: number;
        mtimeMs: number;
        compressed: boolean;
    }>;
}
export type NoticeKind = "info" | "text" | "qr" | "captcha" | "select" | "confirm" | "form";
export type NoticeState = "pending" | "submitting" | "retryable_error" | "resolved" | "expired" | "cancelled";
export interface NoticeSelectOptionDto {
    value: string;
    label: string;
    desc?: string;
}
export type NoticePayloadDto = {
    kind: "info";
    level?: "info" | "warn" | "error";
} | {
    kind: "text";
    placeholder?: string;
    pattern?: string;
    inputMode?: "text" | "numeric" | "password";
    submitLabel?: string;
} | {
    kind: "qr";
    content: string;
    imageDataUrl?: string;
    statusText?: string;
    refreshable?: boolean;
} | {
    kind: "captcha";
    url: string;
    ticketLabel?: string;
    instructions?: string;
    allowIframe?: boolean;
    submitLabel?: string;
} | {
    kind: "select";
    options: NoticeSelectOptionDto[];
    defaultValue?: string;
} | {
    kind: "confirm";
    confirmLabel?: string;
    cancelLabel?: string;
} | {
    kind: "form";
    schema: PhiliaJsonSchema;
    initialValues?: Record<string, unknown>;
};
export interface NoticeDto {
    projectKey: string;
    projectKind: ProjectKind;
    instanceName: string;
    id: string;
    name: string;
    desc: string;
    input: boolean;
    kind?: NoticeKind;
    payload?: NoticePayloadDto;
    priority?: "low" | "normal" | "urgent";
    state?: NoticeState;
    revision?: number;
    createdAt?: number;
    expiresAt?: number;
    attempt?: number;
    maxAttempts?: number;
    lastError?: string;
    sensitive?: boolean;
    dismissible?: boolean;
}
export type TopologyEdgeLiveStatus = "CONNECTED" | "WAITING" | "STOPPED" | "CONFLICT";
export interface TopologyNodeDto {
    key: string;
    kind: ProjectKind;
    instanceName: string;
    typeName: string;
    state: ProjectRuntimeState;
    rpcType: string;
    rpcRole: string;
    listenEndpoint: string;
    virtual?: boolean;
    external?: boolean;
    activeConnections?: number;
}
export interface TopologyEdgeDto {
    id: string;
    fromKey: string;
    toKey: string;
    clientKey: string;
    transport: "Socket" | "WebSocket" | "Http";
    rawPath: string;
    healthy: boolean;
    liveStatus?: TopologyEdgeLiveStatus;
    livePeerName?: string;
    virtual?: boolean;
    warning?: string;
}
export interface TopologyGraphDto {
    implNodes: TopologyNodeDto[];
    appNodes: TopologyNodeDto[];
    edges: TopologyEdgeDto[];
    warnings: string[];
}
export interface PluginSummaryDto {
    name: string;
    sourceDir: string;
    runtime: "typescript" | "rust";
    kinds: ProjectKind[];
    built: boolean;
    hasCargo: boolean;
    description?: string;
    manifest: Record<string, any>;
    gitRemoteUrl?: string;
    gitBranch?: string;
    gitCommit?: string;
}
export interface PluginMarketCatalogItemDto {
    id: string;
    name: string;
    repoUrl: string;
    runtime: "typescript" | "rust";
    kinds: ProjectKind[];
    description: string;
    installed: boolean;
    official: boolean;
}
export interface WorkspaceBackupEntryDto {
    kind: ProjectKind;
    instanceName: string;
    typeName: string;
    config: Record<string, any>;
    rawYaml: string;
}
export interface WorkspaceBackupBundleDto {
    version: 1;
    exportedAt: number;
    redacted: boolean;
    projects: WorkspaceBackupEntryDto[];
}
export interface TtySegmentInput {
    type: "text" | "mention" | "reply" | "image" | "file";
    text?: string;
    targetId?: string;
    targetName?: string;
    url?: string;
    name?: string;
    mimeType?: string;
    base64Data?: string;
}
export type TtySystemEventKind = "recall" | "poke" | "member_increase" | "request" | "request_handled" | "callback";
export interface TtyMessageBubbleDto {
    id: string;
    direction: "inbound" | "outbound" | "system";
    scene: "user" | "group";
    senderId: string;
    senderName: string;
    senderRole?: "owner" | "admin" | "member";
    groupId?: string;
    groupName?: string;
    summary: string;
    segments: Array<Record<string, any>>;
    timestamp: number;
    recalled?: boolean;
    systemKind?: TtySystemEventKind;
}
export interface TtyPendingRequestDto {
    id: string;
    requestType: "friend" | "group_add" | "group_invite";
    senderId: string;
    senderName: string;
    groupId?: string;
    groupName?: string;
    comment?: string;
    status: "pending" | "approved" | "rejected";
    timestamp: number;
}
export interface TtySimulateEventInput {
    eventKind: "group_recall" | "friend_recall" | "poke" | "group_member_increase" | "friend_request" | "group_add_request" | "group_invite_request" | "button_callback";
    scene?: "user" | "group";
    senderId?: string;
    senderName?: string;
    groupId?: string;
    groupName?: string;
    targetId?: string;
    messageId?: string;
    comment?: string;
    callbackData?: string;
}
export interface TtyModeConfig {
    role?: "Server" | "Client";
    type?: "Socket" | "WebSocket";
    path?: string | number;
    targetKey?: string;
}
export interface TtyTargetOptionDto {
    key: string;
    kind: ProjectKind;
    instanceName: string;
    typeName: string;
    state: ProjectRuntimeState;
    rpcType: "Socket" | "WebSocket" | "Http";
    rpcRole: "Server" | "Client";
    endpoint: string;
    suggestedTtyRole: "Client" | "Server";
}
export interface TtyPeerDto {
    id: string;
    name: string;
    open: boolean;
}
export interface TtyStateDto {
    running: boolean;
    role?: "Server" | "Client";
    transport?: "Socket" | "WebSocket";
    targetKey?: string;
    targetEndpoint?: string;
    connectionStatus?: "stopped" | "listening" | "connecting" | "connected" | "error";
    lastError?: string;
    listenPath: string;
    wsPort?: number;
    connectedClients: number;
    peers?: TtyPeerDto[];
    botSelf: {
        id: string;
        name: string;
    };
    messages: TtyMessageBubbleDto[];
    pendingRequests?: TtyPendingRequestDto[];
}
export type WsClientFrame = {
    op: "subscribe_logs";
    projectKey: string;
    level?: number;
} | {
    op: "unsubscribe_logs";
    projectKey: string;
} | {
    op: "subscribe_packets";
    projectKey: string;
    includeHeartbeat?: boolean;
} | {
    op: "unsubscribe_packets";
    projectKey: string;
} | {
    op: "ping";
};
export type WsServerFrame = {
    type: "hello";
    bootId: string;
    serverTime: number;
    projects: ProjectSummaryDto[];
    notices: NoticeDto[];
    tty: TtyStateDto;
} | {
    type: "projects_updated";
    projects: ProjectSummaryDto[];
} | {
    type: "log_batch";
    projectKey: string;
    events: LoggerEventDto[];
} | {
    type: "packet_batch";
    projectKey: string;
    packets: RpcPacketEventDto[];
} | {
    type: "notices_updated";
    notices: NoticeDto[];
} | {
    type: "tty_updated";
    tty: TtyStateDto;
} | {
    type: "pong";
    ts: number;
};
