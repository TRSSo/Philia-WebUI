import type { PhiliaJsonSchema, PhiliaOptionItem } from "./schema.js";
export type ProjectKind = "impl" | "app";
export type ProjectRuntimeState = "STOPPED" | "STARTING" | "RUNNING_CLEAN" | "RUNNING_DIRTY" | "STOPPING" | "RESTARTING" | "ERROR";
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
    lastError?: string;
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
export interface TopologyNodeDto {
    key: string;
    kind: ProjectKind;
    instanceName: string;
    typeName: string;
    state: ProjectRuntimeState;
    rpcType: string;
    rpcRole: string;
    listenEndpoint: string;
}
export interface TopologyEdgeDto {
    id: string;
    fromKey: string;
    toKey: string;
    clientKey: string;
    transport: "Socket" | "WebSocket" | "Http";
    rawPath: string;
    healthy: boolean;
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
}
export interface TtySegmentInput {
    type: "text" | "mention" | "reply" | "image";
    text?: string;
    targetId?: string;
    targetName?: string;
    url?: string;
}
export interface TtyMessageBubbleDto {
    id: string;
    direction: "inbound" | "outbound";
    scene: "user" | "group";
    senderId: string;
    senderName: string;
    senderRole?: "owner" | "admin" | "member";
    groupId?: string;
    groupName?: string;
    summary: string;
    segments: Array<Record<string, any>>;
    timestamp: number;
}
export interface TtyStateDto {
    running: boolean;
    listenPath: string;
    wsPort?: number;
    connectedClients: number;
    botSelf: {
        id: string;
        name: string;
    };
    messages: TtyMessageBubbleDto[];
}
export type WsClientFrame = {
    op: "subscribe_logs";
    projectKey: string;
    level?: number;
} | {
    op: "unsubscribe_logs";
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
    type: "notices_updated";
    notices: NoticeDto[];
} | {
    type: "tty_updated";
    tty: TtyStateDto;
} | {
    type: "pong";
    ts: number;
};
