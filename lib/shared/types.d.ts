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
    capabilities?: string[];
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
export type AiProviderProtocol = "openai" | "openai-responses" | "gemini" | "anthropic" | "openai-compat";
export type AiGroupSocialStyle = "strict_helper" | "natural_peer" | "lively_companion";
export interface AiProviderDto {
    id: string;
    name: string;
    protocol: AiProviderProtocol;
    baseUrl: string;
    defaultModel: string;
    models?: string[];
    enabled: boolean;
    allowLocalhost?: boolean;
    timeoutMs?: number;
    hasApiKey: boolean;
    apiKeyPreview?: string;
    cooldown?: {
        untilMs: number;
        reason: string;
    };
}
export interface AiTierRouteDto {
    providerId: string;
    model: string;
    maxOutputTokens?: number;
    reasoningEffort?: "off" | "minimal" | "low" | "medium" | "high";
}
export interface AiRoutingDto {
    defaultProviderId: string;
    defaultModel: string;
    fallbackChain: Array<{
        providerId: string;
        model: string;
    }>;
    tiers: {
        auxiliary?: AiTierRouteDto;
        chat?: AiTierRouteDto;
        agent?: AiTierRouteDto;
    };
    maxInteractiveConcurrency: number;
    maxBackgroundConcurrency: number;
    cooldownMs: number;
}
export interface AiPersonaDto {
    id: string;
    name: string;
    tagline?: string;
    prompt: string;
    temperature: number;
    voiceEnabled: boolean;
    identity?: {
        roleTitle?: string;
        background?: string;
        coreValues?: string[];
        boundaries?: string[];
    };
    voice?: {
        tone?: string;
        pacing?: string;
        catchphrases?: string[];
        bannedCliches?: string[];
        maxEmojiPerTurn?: number;
    };
    examples?: Array<{
        user: string;
        assistant: string;
        scene?: "group" | "private";
    }>;
    register?: {
        groupStyle?: string;
        privateStyle?: string;
        seriousTaskRule?: string;
    };
    aliases?: string[];
    interestTags?: string[];
    compiledHash?: string;
    isBuiltin?: boolean;
    updatedAt: number;
}
export interface AiPersonaTemplateDto {
    id: string;
    category: string;
    name: string;
    tagline: string;
    prompt: string;
    temperature?: number;
    aliases?: string[];
    interestTags?: string[];
}
export interface AiPersonaBindingDto {
    scopeType: "group" | "user" | "global";
    scopeId: string;
    personaId: string;
    updatedBy: string;
    updatedAt: number;
}
export interface AiGroupPolicyDto {
    groupId: string;
    personaId?: string;
    triggerMode: "mention" | "prefix" | "ambient" | "disabled";
    ambientEnabled: boolean;
    groupStyle?: AiGroupSocialStyle;
    showProfileInGroup?: boolean;
    stickerLearningEnabled?: boolean;
    slangMiningEnabled?: boolean;
    pokeEnabled?: boolean;
    enabledDelegates: string[];
    enabledSkills: string[];
    rateLimitPerMin: number;
    updatedAt: number;
}
export interface AiDelegateDto {
    id: string;
    appKey: string;
    domain: string;
    description: string;
    mode: "capability" | "sandbox_capture";
    commandTemplate?: string;
    allowedCapabilities: string[];
    requiredRole: "member" | "admin" | "owner";
    enabled: boolean;
    timeoutMs: number;
    forwardCapturedImages?: boolean;
    injectCapturedImagesToVision?: boolean;
    updatedAt: number;
}
export type AiWebSearchProvider = "auto" | "searxng" | "tavily" | "brave" | "jina" | "exa";
export interface AiBuiltinConfigDto {
    tools: {
        webSearch: boolean;
        webFetch: boolean;
        timeAndCalc: boolean;
        scheduleReminder: boolean;
        sendSticker: boolean;
        generateImage: boolean;
        groupRecap?: boolean;
    };
    webSearch: {
        provider: AiWebSearchProvider;
        endpointUrl?: string;
        maxResults: number;
        hasApiKey: boolean;
        apiKeyPreview?: string;
    };
    imageRoute?: {
        providerId: string;
        model: string;
        size?: string;
        sendResponseFormat?: boolean;
    };
    ttsRoute?: {
        providerId: string;
        model: string;
        voice?: string;
        responseFormat?: "mp3" | "opus" | "wav";
        speed?: number;
    };
}
export interface AiPresetDto {
    id: string;
    kind: "delegate" | "skill";
    name: string;
    description: string;
    installed: boolean;
}
export interface AiReminderDto {
    id: string;
    scope: string;
    scene: "group" | "private";
    targetId: string;
    creatorId: string;
    message: string;
    fireAt: number;
    recurrence?: string;
    personaVoiced?: boolean;
    status: "pending" | "fired" | "cancelled" | "expired";
    createdAt: number;
}
export interface AiPeerCapabilityDto {
    id: string;
    title: string;
    description: string;
    ownerApp: string;
    sideEffects: "read_only" | "write_local" | "external_io" | "destructive";
    requiredRole: "member" | "admin" | "owner";
    requiresApproval: boolean;
    inputSchema: Record<string, unknown>;
    online: boolean;
}
export interface AiMcpServerDto {
    id: string;
    name: string;
    transport: "stdio" | "streamable_http";
    endpointOrCmd: string;
    args: string[];
    headers: Record<string, string>;
    requiredRole: "member" | "admin" | "owner";
    enabled: boolean;
    lastStatus: string;
    toolCount: number;
    lastError?: string;
    updatedAt: number;
}
export interface AiSkillDto {
    id: string;
    name: string;
    description: string;
    bodyMarkdown: string;
    allowedTools: string[];
    minRole: "member" | "admin" | "owner";
    enabled: boolean;
    updatedAt: number;
}
export interface AiKnowledgeDocDto {
    id: string;
    title: string;
    content: string;
    tags: string[];
    contentHash: string;
    embeddingFp?: string;
    updatedAt: number;
}
export interface AiMemoryDto {
    id: string;
    scope: string;
    kind: string;
    content: string;
    slotKey?: string;
    subjectUserId?: string;
    sourceUserId?: string;
    sourceRole: string;
    trustScore: number;
    importance?: number;
    evidenceCount: number;
    authors: string[];
    status: "active" | "staged" | "quarantined" | "superseded";
    supersededBy?: string;
    expiresAt?: number;
    createdAt: number;
    updatedAt: number;
}
export interface AiUserProfileDto {
    scope: string;
    userId: string;
    displayName: string;
    summaryText: string;
    traits: string[];
    preferences: string[];
    topics: string[];
    sourceMemoryCount: number;
    version: number;
    updatedAt: number;
}
export interface AiRelationshipDto {
    scope: string;
    userId: string;
    userName: string;
    affinity: number;
    stage: "guarded" | "stranger" | "familiar" | "banter" | "close";
    dailyDelta: number;
    dailyBucket: string;
    interactionCount: number;
    interactionDays: number;
    lastInteractionAt: number;
    customNickname: string;
    impressionTags: string[];
    updatedAt: number;
}
export interface AiBotMoodDto {
    scope: string;
    mood: "calm" | "lively" | "focused" | "playful" | "tired";
    socialBattery: number;
    recentSpamScore: number;
    updatedAt: number;
}
export interface AiStickerDto {
    id: string;
    name: string;
    sha256: string;
    dhash: string;
    scope: string;
    tags: string[];
    description: string;
    urlOrPath: string;
    status: "active" | "pending" | "blocked";
    usageCount: number;
    lastUsedAt: number;
    createdAt: number;
}
export interface AiStickerCandidateDto {
    scope: string;
    sha256: string;
    dhash: string;
    mimeType: string;
    width: number;
    height: number;
    seenCount: number;
    senders: string[];
    status: "observing" | "promoted" | "rejected";
    caption: string;
    updatedAt: number;
}
export interface AiArtifactDto {
    id: string;
    scope: string;
    kind: string;
    toolName: string;
    filename: string;
    mimeType: string;
    sizeBytes: number;
    summary: string;
    encoding: "utf8" | "base64";
    createdAt: number;
    expiresAt: number;
}
export interface AiApprovalDto {
    id: string;
    noticeId?: string;
    scope: string;
    capabilityId: string;
    argsJson: string;
    payloadHash: string;
    requesterId: string;
    requiredRole: "member" | "admin" | "owner";
    reason: string;
    status: "pending" | "approved" | "rejected" | "expired" | "executed";
    createdAt: number;
    expiresAt: number;
    resolvedBy?: string;
    resolvedAt?: number;
}
export interface AiTraceEventDto {
    projectKey?: string;
    id: string;
    ts: number;
    sessionId: string;
    scene: string;
    stage: "route" | "context" | "llm" | "tool" | "delegate" | "artifact" | "reply" | "error";
    summary: string;
    durationMs?: number;
    providerId?: string;
    model?: string;
    tokenUsage?: {
        inputTokens: number;
        outputTokens: number;
        cachedTokens?: number;
        reasoningTokens?: number;
    };
    payloadJson?: string;
}
export interface AiTelemetrySummaryDto {
    windowTraces: number;
    llmCalls: number;
    toolCalls: number;
    totalInputTokens: number;
    totalOutputTokens: number;
    totalCachedTokens: number;
    totalReasoningTokens: number;
    cacheHitRate: number;
    avgLlmLatencyMs: number;
    byModel: Array<{
        modelKey: string;
        calls: number;
        inputTokens: number;
        outputTokens: number;
        cachedTokens: number;
        avgLatencyMs: number;
    }>;
}
export interface AiDryRunResultDto {
    persona: AiPersonaDto;
    systemPrompt: string;
    stablePrefixHash: string;
    dynamicTurnContent: string;
    selectedTier: "auxiliary" | "chat" | "agent";
    seriousOverride: boolean;
    recalledMemories: string[];
    userProfile?: AiUserProfileDto;
    relationship: AiRelationshipDto;
    mood: AiBotMoodDto;
    llmExecuted: boolean;
    llmSkippedReason?: string;
    providerId?: string;
    model?: string;
    replyText?: string;
    thinkingText?: string;
    inlineStickers?: string[];
    usage?: {
        inputTokens: number;
        outputTokens: number;
        cachedTokens?: number;
        reasoningTokens?: number;
    };
}
export interface AiOverviewDto {
    providersCount: number;
    enabledProvidersCount: number;
    cooldownProvidersCount: number;
    interactiveActive: number;
    backgroundActive: number;
    personasCount: number;
    groupPoliciesCount: number;
    delegatesCount: number;
    mcpServersCount: number;
    skillsCount: number;
    knowledgeDocsCount: number;
    activeMemoriesCount: number;
    userProfilesCount?: number;
    relationshipsCount?: number;
    stickersCount: number;
    artifactsCount: number;
    pendingApprovalsCount: number;
    pendingRemindersCount?: number;
    enabledBuiltinsCount?: number;
    routing: AiRoutingDto;
    telemetry?: AiTelemetrySummaryDto;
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
    op: "subscribe_ai_trace";
    projectKey: string;
} | {
    op: "unsubscribe_ai_trace";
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
    type: "ai_trace_batch";
    projectKey: string;
    traces: AiTraceEventDto[];
} | {
    type: "notices_updated";
    notices: NoticeDto[];
} | {
    type: "tty_updated";
    tty: TtyStateDto;
} | {
    type: "pong";
    ts: number;
} | {
    type: "error";
    message: string;
};
