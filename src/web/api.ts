import type {
  AiApprovalDto,
  AiArtifactDto,
  AiBotMoodDto,
  AiBuiltinConfigDto,
  AiDelegateDto,
  AiDryRunResultDto,
  AiGroupPolicyDto,
  AiKnowledgeDocDto,
  AiMcpServerDto,
  AiMemoryDto,
  AiOverviewDto,
  AiPeerCapabilityDto,
  AiPersonaBindingDto,
  AiPersonaDto,
  AiPersonaTemplateDto,
  AiPresetDto,
  AiProviderDto,
  AiProviderProtocol,
  AiRelationshipDto,
  AiReminderDto,
  AiRoutingDto,
  AiSkillDto,
  AiStickerCandidateDto,
  AiStickerDto,
  AiTelemetrySummaryDto,
  AiTraceEventDto,
  AiUserProfileDto,
  AuditLogEntryDto,
  AuthRole,
  LogFileCategoryDto,
  LoggerEventDto,
  MetricsHistoryPointDto,
  NoticeDto,
  PluginMarketCatalogItemDto,
  PluginSummaryDto,
  ProjectConfigResponseDto,
  ProjectKind,
  ProjectMetricsDto,
  ProjectSummaryDto,
  ProjectTemplateDto,
  SchemaBundleDto,
  SubPluginInfoDto,
  TopologyGraphDto,
  TtyModeConfig,
  TtySegmentInput,
  TtySimulateEventInput,
  TtyStateDto,
  TtyTargetOptionDto,
  WebUiSettingsDto,
  WorkspaceBackupBundleDto,
} from "../shared/types.js"

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message)
    this.name = "ApiError"
  }
}

let onUnauthorizedCallback: (() => void) | null = null

export function setOnUnauthorized(cb: (() => void) | null) {
  onUnauthorizedCallback = cb
}

async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json")
  }
  const res = await fetch(url, {
    ...init,
    credentials: "same-origin",
    headers,
  })
  const data = await res.json().catch(() => ({}))
  if (res.status === 401) {
    onUnauthorizedCallback?.()
    throw new ApiError(data?.error || "登录会话已失效，请重新认证", 401)
  }
  if (!res.ok || data?.ok === false) {
    throw new ApiError(data?.error || `请求失败 (${res.status})`, res.status)
  }
  return data as T
}

export interface ServerMetaDto {
  ok: true
  bootId: string
  backend: "philia-ts" | "standalone"
  workspaceRoot: string
  nodeVersion: string
  platform: string
}

const aiBase = (instance: string) => `/api/v1/ai/${encodeURIComponent(instance)}`

export const api = {
  getSession: () =>
    requestJson<{ ok: true; authenticated: boolean; role: AuthRole | null }>(
      "/api/v1/auth/session",
    ),
  getAuthStatus: () =>
    requestJson<{ ok: true; authenticated: boolean; role: AuthRole | null }>("/api/v1/auth/status"),
  login: (token: string) =>
    requestJson<{ ok: true; authenticated: boolean; role: AuthRole }>("/api/v1/auth/login", {
      method: "POST",
      body: JSON.stringify({ token }),
    }),
  logout: () =>
    requestJson<{ ok: true }>("/api/v1/auth/logout", {
      method: "POST",
    }),
  rotateToken: (newToken?: string) =>
    requestJson<{ ok: true; token: string; revokedSessions: number }>("/api/v1/auth/rotate-token", {
      method: "POST",
      body: JSON.stringify(newToken ? { newToken } : {}),
    }),
  getViewerTokenStatus: () =>
    requestJson<{ ok: true; enabled: boolean }>("/api/v1/auth/viewer-token"),
  updateViewerToken: (payload: { newToken?: string; enabled?: boolean }) =>
    requestJson<{ ok: true; enabled: boolean; token?: string; revokedSessions: number }>(
      "/api/v1/auth/viewer-token",
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),
  getAuditLogs: async (limit = 200) =>
    (await requestJson<{ ok: true; entries: AuditLogEntryDto[] }>(`/api/v1/audit?limit=${limit}`))
      .entries,

  getMeta: () => requestJson<ServerMetaDto>("/api/v1/meta"),

  getSettings: async () =>
    (await requestJson<{ ok: true; settings: WebUiSettingsDto }>("/api/v1/settings")).settings,

  updateSettings: async (patch: Partial<WebUiSettingsDto>) =>
    (
      await requestJson<{ ok: true; settings: WebUiSettingsDto }>("/api/v1/settings", {
        method: "PUT",
        body: JSON.stringify(patch),
      })
    ).settings,

  getTemplates: async () =>
    (await requestJson<{ ok: true; templates: ProjectTemplateDto[] }>("/api/v1/templates"))
      .templates,

  getSchema: (kind: ProjectKind, typeName: string) =>
    requestJson<{ ok: true } & SchemaBundleDto>(
      `/api/v1/schemas/${kind}/${encodeURIComponent(typeName)}`,
    ),

  exportWorkspaceBackup: async () =>
    (await requestJson<{ ok: true; bundle: WorkspaceBackupBundleDto }>("/api/v1/workspace/backup"))
      .bundle,

  importWorkspaceBackup: (bundle: WorkspaceBackupBundleDto, overwrite = true) =>
    requestJson<{ ok: true; imported: string[]; skipped: string[] }>(
      "/api/v1/workspace/backup/import",
      {
        method: "POST",
        body: JSON.stringify({ bundle, overwrite }),
      },
    ),

  getProjects: async () =>
    (await requestJson<{ ok: true; projects: ProjectSummaryDto[] }>("/api/v1/projects")).projects,

  createProject: async (payload: {
    kind: ProjectKind
    typeName: string
    instanceName: string
    config: Record<string, any>
    autoStart?: boolean
  }) =>
    (
      await requestJson<{ ok: true; project: ProjectSummaryDto }>("/api/v1/projects", {
        method: "POST",
        body: JSON.stringify(payload),
      })
    ).project,

  getProjectMetrics: async (kind: ProjectKind, name: string) =>
    (
      await requestJson<{ ok: true; metrics: ProjectMetricsDto | null }>(
        `/api/v1/projects/${kind}/${encodeURIComponent(name)}/metrics`,
      )
    ).metrics,

  getProjectMetricsHistory: async (kind: ProjectKind, name: string, window: "15m" | "1h" = "1h") =>
    (
      await requestJson<{ ok: true; window: "15m" | "1h"; history: MetricsHistoryPointDto[] }>(
        `/api/v1/projects/${kind}/${encodeURIComponent(name)}/metrics/history?window=${window}`,
      )
    ).history,

  getProjectSubPlugins: async (kind: ProjectKind, name: string) =>
    (
      await requestJson<{ ok: true; subPlugins: SubPluginInfoDto[] }>(
        `/api/v1/projects/${kind}/${encodeURIComponent(name)}/subplugins`,
      )
    ).subPlugins,

  toggleProjectSubPlugin: async (
    kind: ProjectKind,
    name: string,
    payload: { id?: string; name?: string; enabled: boolean },
  ) =>
    (
      await requestJson<{ ok: true; subPlugins: SubPluginInfoDto[] }>(
        `/api/v1/projects/${kind}/${encodeURIComponent(name)}/subplugins/toggle`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      )
    ).subPlugins,

  reloadProjectSubPlugins: async (kind: ProjectKind, name: string) =>
    (
      await requestJson<{ ok: true; subPlugins: SubPluginInfoDto[] }>(
        `/api/v1/projects/${kind}/${encodeURIComponent(name)}/subplugins/reload`,
        {
          method: "POST",
        },
      )
    ).subPlugins,

  getProjectConfig: (kind: ProjectKind, name: string) =>
    requestJson<{ ok: true } & ProjectConfigResponseDto>(
      `/api/v1/projects/${kind}/${encodeURIComponent(name)}/config`,
    ),

  validateProjectConfig: (
    kind: ProjectKind,
    name: string,
    typeName: string,
    config: Record<string, any>,
  ) =>
    requestJson<{
      ok: true
      valid: boolean
      errors: Array<{ path: string; message: string }>
      normalized: Record<string, any>
    }>(`/api/v1/projects/${kind}/${encodeURIComponent(name)}/config/validate`, {
      method: "POST",
      body: JSON.stringify({ typeName, config }),
    }),

  probeConfigEndpoint: (kind: ProjectKind, name: string, targetUrl: string, timeoutMs?: number) =>
    requestJson<{
      ok: true
      reachable: boolean
      status?: number
      latencyMs: number
      error?: string
    }>(`/api/v1/projects/${kind}/${encodeURIComponent(name)}/config/probe`, {
      method: "POST",
      body: JSON.stringify({ targetUrl, ...(timeoutMs ? { timeoutMs } : {}) }),
    }),

  saveProjectConfig: (
    kind: ProjectKind,
    name: string,
    payload: { config?: Record<string, any>; rawYaml?: string },
  ) =>
    requestJson<{ ok: true } & ProjectConfigResponseDto>(
      `/api/v1/projects/${kind}/${encodeURIComponent(name)}/config`,
      {
        method: "PUT",
        body: JSON.stringify(payload),
      },
    ),

  startProject: (kind: ProjectKind, name: string) =>
    requestJson<{ ok: true }>(`/api/v1/projects/${kind}/${encodeURIComponent(name)}/start`, {
      method: "POST",
    }),

  stopProject: (kind: ProjectKind, name: string) =>
    requestJson<{ ok: true }>(`/api/v1/projects/${kind}/${encodeURIComponent(name)}/stop`, {
      method: "POST",
    }),

  restartProject: (kind: ProjectKind, name: string) =>
    requestJson<{ ok: true }>(`/api/v1/projects/${kind}/${encodeURIComponent(name)}/restart`, {
      method: "POST",
    }),

  resetCrashLoop: (kind: ProjectKind, name: string, restart = true) =>
    requestJson<{ ok: true }>(
      `/api/v1/projects/${kind}/${encodeURIComponent(name)}/reset-crash-loop`,
      {
        method: "POST",
        body: JSON.stringify({ restart }),
      },
    ),

  deleteProject: (kind: ProjectKind, name: string) =>
    requestJson<{ ok: true }>(`/api/v1/projects/${kind}/${encodeURIComponent(name)}`, {
      method: "DELETE",
    }),

  getMemoryLogs: async (kind: ProjectKind, name: string, level = 0, lines = 400) =>
    (
      await requestJson<{ ok: true; events: LoggerEventDto[] }>(
        `/api/v1/projects/${kind}/${encodeURIComponent(name)}/logs/memory?level=${level}&lines=${lines}`,
      )
    ).events,

  getLogFiles: async (kind: ProjectKind, name: string) =>
    (
      await requestJson<{ ok: true; categories: LogFileCategoryDto[] }>(
        `/api/v1/projects/${kind}/${encodeURIComponent(name)}/logs/files`,
      )
    ).categories,

  getLogFileContent: (
    kind: ProjectKind,
    name: string,
    category: string,
    file: string,
    lines = 2000,
  ) =>
    requestJson<{ ok: true; content: string; truncated: boolean; totalLines: number }>(
      `/api/v1/projects/${kind}/${encodeURIComponent(name)}/logs/files/${encodeURIComponent(category)}/${encodeURIComponent(file)}?lines=${lines}`,
    ),

  getNotices: async () =>
    (await requestJson<{ ok: true; notices: NoticeDto[] }>("/api/v1/notices")).notices,

  handleNotice: (
    kind: ProjectKind,
    name: string,
    id: string,
    payload: { data?: string; revision?: number; action?: "submit" | "cancel" },
  ) =>
    requestJson<{ ok: true; result?: string }>(
      `/api/v1/notices/${kind}/${encodeURIComponent(name)}/${encodeURIComponent(id)}/handle`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
    ),

  getTopology: async () =>
    (await requestJson<{ ok: true; topology: TopologyGraphDto }>("/api/v1/topology")).topology,

  linkTopology: async (implName: string, appName: string) =>
    (
      await requestJson<{ ok: true; topology: TopologyGraphDto }>("/api/v1/topology/link", {
        method: "POST",
        body: JSON.stringify({ implName, appName }),
      })
    ).topology,

  unlinkTopology: async (clientKey: string, rawPath: string) =>
    (
      await requestJson<{ ok: true; topology: TopologyGraphDto }>("/api/v1/topology/unlink", {
        method: "POST",
        body: JSON.stringify({ clientKey, rawPath }),
      })
    ).topology,

  getPlugins: async () =>
    (await requestJson<{ ok: true; plugins: PluginSummaryDto[] }>("/api/v1/plugins")).plugins,

  getPluginMarket: async (opts?: {
    runtime?: "typescript" | "rust" | "all"
    kind?: ProjectKind | "all"
    q?: string
  }) => {
    const params = new URLSearchParams()
    if (opts?.runtime && opts.runtime !== "all") params.set("runtime", opts.runtime)
    if (opts?.kind && opts.kind !== "all") params.set("kind", opts.kind)
    if (opts?.q?.trim()) params.set("q", opts.q.trim())
    const qs = params.toString()
    return (
      await requestJson<{ ok: true; catalog: PluginMarketCatalogItemDto[] }>(
        `/api/v1/plugins/market${qs ? `?${qs}` : ""}`,
      )
    ).catalog
  },

  getPluginMarketWithMeta: async (opts?: {
    runtime?: "typescript" | "rust" | "all"
    kind?: ProjectKind | "all"
    q?: string
  }) => {
    const params = new URLSearchParams()
    if (opts?.runtime && opts.runtime !== "all") params.set("runtime", opts.runtime)
    if (opts?.kind && opts.kind !== "all") params.set("kind", opts.kind)
    if (opts?.q?.trim()) params.set("q", opts.q.trim())
    const qs = params.toString()
    return requestJson<{
      ok: true
      catalog: PluginMarketCatalogItemDto[]
      remoteRegistryWarning?: string
    }>(`/api/v1/plugins/market${qs ? `?${qs}` : ""}`)
  },

  installGitPlugin: (payload: { repoUrl: string; name?: string; branch?: string }) =>
    requestJson<{
      ok: true
      pluginName: string
      branch: string
      plugins: PluginSummaryDto[]
    }>("/api/v1/plugins/install-git", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  checkPluginUpdate: (name: string) =>
    requestJson<{
      ok: true
      branch?: string
      localCommit?: string
      remoteCommit?: string
      updateAvailable: boolean
      dirty: boolean
    }>(`/api/v1/plugins/${encodeURIComponent(name)}/check-update`, {
      method: "POST",
    }),

  updateGitPlugin: (name: string, opts?: { resetToRemote?: boolean; build?: boolean }) =>
    requestJson<{
      ok: true
      prevCommit?: string
      branch?: string
      commit?: string
      resetPerformed?: boolean
      built?: boolean
      plugins: PluginSummaryDto[]
    }>(`/api/v1/plugins/${encodeURIComponent(name)}/update-git`, {
      method: "POST",
      body: JSON.stringify(opts ?? {}),
    }),

  uninstallPlugin: (name: string, force = false) =>
    requestJson<{
      ok: true
      removed: string
      referencingProjects: string[]
      plugins: PluginSummaryDto[]
    }>(`/api/v1/plugins/${encodeURIComponent(name)}${force ? "?force=true" : ""}`, {
      method: "DELETE",
    }),

  scaffoldPlugin: async (name: string, runtime: "typescript" | "rust") =>
    (
      await requestJson<{ ok: true; plugins: PluginSummaryDto[] }>("/api/v1/plugins/scaffold", {
        method: "POST",
        body: JSON.stringify({ name, runtime }),
      })
    ).plugins,

  buildPlugin: async (name: string) =>
    (
      await requestJson<{ ok: true; plugins: PluginSummaryDto[] }>(
        `/api/v1/plugins/${encodeURIComponent(name)}/build`,
        { method: "POST" },
      )
    ).plugins,

  getTtyState: async () =>
    (await requestJson<{ ok: true; tty: TtyStateDto }>("/api/v1/tty/state")).tty,

  getTtyTargets: async () =>
    (await requestJson<{ ok: true; targets: TtyTargetOptionDto[] }>("/api/v1/tty/targets")).targets,

  startTty: async (cfg?: TtyModeConfig) =>
    (
      await requestJson<{ ok: true; tty: TtyStateDto }>("/api/v1/tty/start", {
        method: "POST",
        ...(cfg ? { body: JSON.stringify(cfg) } : {}),
      })
    ).tty,

  stopTty: async () =>
    (
      await requestJson<{ ok: true; tty: TtyStateDto }>("/api/v1/tty/stop", {
        method: "POST",
      })
    ).tty,

  clearTtyMessages: async () =>
    (
      await requestJson<{ ok: true; tty: TtyStateDto }>("/api/v1/tty/clear", {
        method: "POST",
      })
    ).tty,

  sendTtyMessage: async (payload: {
    scene: "user" | "group"
    senderId?: string
    senderName?: string
    senderRole?: "owner" | "admin" | "member"
    groupId?: string
    groupName?: string
    segments: TtySegmentInput[]
  }) =>
    (
      await requestJson<{ ok: true; tty: TtyStateDto }>("/api/v1/tty/send", {
        method: "POST",
        body: JSON.stringify(payload),
      })
    ).tty,

  simulateTtyEvent: async (payload: TtySimulateEventInput) =>
    (
      await requestJson<{ ok: true; tty: TtyStateDto }>("/api/v1/tty/event", {
        method: "POST",
        body: JSON.stringify(payload),
      })
    ).tty,

  // ---- Philia-App-AI Control-Plane API ----
  ai: {
    getOverview: async (instance: string) =>
      (await requestJson<{ ok: true; overview: AiOverviewDto }>(`${aiBase(instance)}/overview`))
        .overview,

    getTelemetrySummary: async (instance: string, limit = 500) =>
      (
        await requestJson<{ ok: true; telemetry: AiTelemetrySummaryDto }>(
          `${aiBase(instance)}/telemetry?limit=${limit}`,
        )
      ).telemetry,

    listProviders: async (instance: string) =>
      (await requestJson<{ ok: true; providers: AiProviderDto[] }>(`${aiBase(instance)}/providers`))
        .providers,

    upsertProvider: async (
      instance: string,
      payload: {
        id?: string
        name: string
        protocol: AiProviderProtocol
        baseUrl: string
        apiKey?: string
        defaultModel: string
        models?: string[]
        enabled?: boolean
        allowLocalhost?: boolean
      },
    ) =>
      (
        await requestJson<{ ok: true; provider: AiProviderDto }>(`${aiBase(instance)}/providers`, {
          method: "POST",
          body: JSON.stringify(payload),
        })
      ).provider,

    deleteProvider: (instance: string, id: string) =>
      requestJson<{ ok: true; deleted: boolean }>(
        `${aiBase(instance)}/providers/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),

    probeProvider: (
      instance: string,
      payload: { providerId?: string; provider?: Record<string, unknown> },
    ) =>
      requestJson<{ ok: true; latencyMs: number; models: string[]; error?: string }>(
        `${aiBase(instance)}/providers/probe`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      ),

    getRouting: async (instance: string) =>
      (await requestJson<{ ok: true; routing: AiRoutingDto }>(`${aiBase(instance)}/routing`))
        .routing,

    saveRouting: async (instance: string, routing: Partial<AiRoutingDto>) =>
      (
        await requestJson<{ ok: true; routing: AiRoutingDto }>(`${aiBase(instance)}/routing`, {
          method: "PUT",
          body: JSON.stringify(routing),
        })
      ).routing,

    getBuiltinConfig: async (instance: string) =>
      (await requestJson<{ ok: true; config: AiBuiltinConfigDto }>(`${aiBase(instance)}/builtins`))
        .config,

    saveBuiltinConfig: async (instance: string, payload: Record<string, unknown>) =>
      (
        await requestJson<{ ok: true; config: AiBuiltinConfigDto }>(
          `${aiBase(instance)}/builtins`,
          {
            method: "PUT",
            body: JSON.stringify(payload),
          },
        )
      ).config,

    listPresets: async (instance: string) =>
      (await requestJson<{ ok: true; presets: AiPresetDto[] }>(`${aiBase(instance)}/presets`))
        .presets,

    applyPreset: (instance: string, id: string) =>
      requestJson<{
        ok: boolean
        presetId: string
        kind?: string
        targetId?: string
        error?: string
      }>(`${aiBase(instance)}/presets/${encodeURIComponent(id)}/apply`, { method: "POST" }),

    listReminders: async (instance: string, status?: string) => {
      const qs = status ? `?status=${encodeURIComponent(status)}` : ""
      return (
        await requestJson<{ ok: true; reminders: AiReminderDto[] }>(
          `${aiBase(instance)}/reminders${qs}`,
        )
      ).reminders
    },

    deleteReminder: (instance: string, id: string) =>
      requestJson<{ ok: true; deleted: boolean }>(
        `${aiBase(instance)}/reminders/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),

    listPersonas: async (instance: string) =>
      (await requestJson<{ ok: true; personas: AiPersonaDto[] }>(`${aiBase(instance)}/personas`))
        .personas,

    listPersonaTemplates: async (instance: string) =>
      (
        await requestJson<{ ok: true; templates: AiPersonaTemplateDto[] }>(
          `${aiBase(instance)}/personas/templates`,
        )
      ).templates,

    applyPersonaTemplate: (
      instance: string,
      id: string,
      opts?: { targetId?: string; bindGlobal?: boolean },
    ) =>
      requestJson<{ ok: boolean; persona?: AiPersonaDto; error?: string }>(
        `${aiBase(instance)}/personas/templates/${encodeURIComponent(id)}/apply`,
        {
          method: "POST",
          body: JSON.stringify(opts ?? {}),
        },
      ),

    listPersonaBindings: async (instance: string, scopeType?: string) => {
      const qs = scopeType ? `?scopeType=${encodeURIComponent(scopeType)}` : ""
      return (
        await requestJson<{ ok: true; bindings: AiPersonaBindingDto[] }>(
          `${aiBase(instance)}/personas/bindings${qs}`,
        )
      ).bindings
    },

    setPersonaBinding: async (
      instance: string,
      payload: {
        scopeType: "group" | "user" | "global"
        scopeId: string
        personaId: string
      },
    ) =>
      (
        await requestJson<{ ok: true; binding: AiPersonaBindingDto }>(
          `${aiBase(instance)}/personas/bindings`,
          {
            method: "POST",
            body: JSON.stringify(payload),
          },
        )
      ).binding,

    deletePersonaBinding: (
      instance: string,
      scopeType: "group" | "user" | "global",
      scopeId: string,
    ) =>
      requestJson<{ ok: true; deleted: boolean }>(
        `${aiBase(instance)}/personas/bindings?scopeType=${encodeURIComponent(scopeType)}&scopeId=${encodeURIComponent(scopeId)}`,
        { method: "DELETE" },
      ),

    upsertPersona: async (
      instance: string,
      payload: Partial<AiPersonaDto> & {
        name: string
        prompt: string
      },
    ) =>
      (
        await requestJson<{ ok: true; persona: AiPersonaDto }>(`${aiBase(instance)}/personas`, {
          method: "POST",
          body: JSON.stringify(payload),
        })
      ).persona,

    deletePersona: (instance: string, id: string) =>
      requestJson<{ ok: true; deleted: boolean }>(
        `${aiBase(instance)}/personas/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),

    dryRunChat: async (
      instance: string,
      payload: {
        scene?: "group" | "private"
        groupId?: string
        userId?: string
        userName?: string
        personaId?: string
        userText: string
        executeLlm?: boolean
      },
    ) =>
      (
        await requestJson<{ ok: true; result: AiDryRunResultDto }>(`${aiBase(instance)}/dry-run`, {
          method: "POST",
          body: JSON.stringify(payload),
        })
      ).result,

    listGroupPolicies: async (instance: string) =>
      (await requestJson<{ ok: true; policies: AiGroupPolicyDto[] }>(`${aiBase(instance)}/groups`))
        .policies,

    saveGroupPolicy: async (
      instance: string,
      groupId: string,
      payload: Partial<AiGroupPolicyDto>,
    ) =>
      (
        await requestJson<{ ok: true; policy: AiGroupPolicyDto }>(
          `${aiBase(instance)}/groups/${encodeURIComponent(groupId)}`,
          {
            method: "PUT",
            body: JSON.stringify(payload),
          },
        )
      ).policy,

    deleteGroupPolicy: (instance: string, groupId: string) =>
      requestJson<{ ok: true; deleted: boolean }>(
        `${aiBase(instance)}/groups/${encodeURIComponent(groupId)}`,
        { method: "DELETE" },
      ),

    listDelegates: async (instance: string) =>
      (await requestJson<{ ok: true; delegates: AiDelegateDto[] }>(`${aiBase(instance)}/delegates`))
        .delegates,

    upsertDelegate: async (instance: string, payload: Partial<AiDelegateDto>) =>
      (
        await requestJson<{ ok: true; delegate: AiDelegateDto }>(`${aiBase(instance)}/delegates`, {
          method: "POST",
          body: JSON.stringify(payload),
        })
      ).delegate,

    deleteDelegate: (instance: string, id: string) =>
      requestJson<{ ok: true; deleted: boolean }>(
        `${aiBase(instance)}/delegates/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),

    discoverPeerCapabilities: async (instance: string) =>
      (
        await requestJson<{ ok: true; capabilities: AiPeerCapabilityDto[] }>(
          `${aiBase(instance)}/capabilities`,
        )
      ).capabilities,

    listMcpServers: async (instance: string) =>
      (await requestJson<{ ok: true; servers: AiMcpServerDto[] }>(`${aiBase(instance)}/mcp`))
        .servers,

    upsertMcpServer: async (instance: string, payload: Partial<AiMcpServerDto>) =>
      (
        await requestJson<{ ok: true; server: AiMcpServerDto }>(`${aiBase(instance)}/mcp`, {
          method: "POST",
          body: JSON.stringify(payload),
        })
      ).server,

    deleteMcpServer: (instance: string, id: string) =>
      requestJson<{ ok: true; deleted: boolean }>(
        `${aiBase(instance)}/mcp/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),

    syncMcpServer: (instance: string, id: string) =>
      requestJson<{
        ok: true
        tools: Array<{ name: string; description: string }>
        error?: string
      }>(`${aiBase(instance)}/mcp/${encodeURIComponent(id)}/sync`, { method: "POST" }),

    listSkills: async (instance: string) =>
      (await requestJson<{ ok: true; skills: AiSkillDto[] }>(`${aiBase(instance)}/skills`)).skills,

    upsertSkill: async (instance: string, payload: Partial<AiSkillDto>) =>
      (
        await requestJson<{ ok: true; skill: AiSkillDto }>(`${aiBase(instance)}/skills`, {
          method: "POST",
          body: JSON.stringify(payload),
        })
      ).skill,

    toggleSkill: (instance: string, id: string, enabled: boolean) =>
      requestJson<{ ok: true; updated: boolean }>(
        `${aiBase(instance)}/skills/${encodeURIComponent(id)}/toggle`,
        {
          method: "POST",
          body: JSON.stringify({ enabled }),
        },
      ),

    deleteSkill: (instance: string, id: string) =>
      requestJson<{ ok: true; deleted: boolean }>(
        `${aiBase(instance)}/skills/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),

    listKnowledge: async (instance: string) =>
      (
        await requestJson<{ ok: true; documents: AiKnowledgeDocDto[] }>(
          `${aiBase(instance)}/knowledge`,
        )
      ).documents,

    upsertKnowledge: async (
      instance: string,
      payload: { id?: string; title: string; content: string; tags?: string[] },
    ) =>
      (
        await requestJson<{ ok: true; document: AiKnowledgeDocDto }>(
          `${aiBase(instance)}/knowledge`,
          {
            method: "POST",
            body: JSON.stringify(payload),
          },
        )
      ).document,

    deleteKnowledge: (instance: string, id: string) =>
      requestJson<{ ok: true; deleted: boolean }>(
        `${aiBase(instance)}/knowledge/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),

    reindexKnowledge: (instance: string) =>
      requestJson<{ ok: true; indexed: number; embedded: number }>(
        `${aiBase(instance)}/knowledge/reindex`,
        { method: "POST" },
      ),

    listMemory: async (
      instance: string,
      opts?: { scope?: string; status?: string; kind?: string },
    ) => {
      const params = new URLSearchParams()
      if (opts?.scope) params.set("scope", opts.scope)
      if (opts?.status) params.set("status", opts.status)
      if (opts?.kind) params.set("kind", opts.kind)
      const qs = params.toString()
      return (
        await requestJson<{ ok: true; memories: AiMemoryDto[] }>(
          `${aiBase(instance)}/memory${qs ? `?${qs}` : ""}`,
        )
      ).memories
    },

    upsertMemory: async (
      instance: string,
      payload: {
        id?: string
        scope?: string
        kind?: string
        slotKey?: string | null
        subjectUserId?: string
        importance?: number
        status?: AiMemoryDto["status"]
        content: string
      },
    ) =>
      (
        await requestJson<{ ok: true; memory: AiMemoryDto }>(`${aiBase(instance)}/memory`, {
          method: "POST",
          body: JSON.stringify(payload),
        })
      ).memory,

    setMemoryStatus: async (instance: string, id: string, status: AiMemoryDto["status"]) =>
      (
        await requestJson<{ ok: true; memory: AiMemoryDto }>(
          `${aiBase(instance)}/memory/${encodeURIComponent(id)}/status`,
          {
            method: "POST",
            body: JSON.stringify({ status }),
          },
        )
      ).memory,

    deleteMemory: (instance: string, id: string) =>
      requestJson<{ ok: true; deleted: boolean }>(
        `${aiBase(instance)}/memory/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),

    listUserProfiles: async (
      instance: string,
      optsOrScope?: string | { scope?: string; userId?: string; limit?: number },
    ) => {
      const opts = typeof optsOrScope === "string" ? { scope: optsOrScope } : optsOrScope
      const params = new URLSearchParams()
      if (opts?.scope) params.set("scope", opts.scope)
      if (opts?.userId) params.set("userId", opts.userId)
      if (typeof opts?.limit === "number") params.set("limit", String(opts.limit))
      const qs = params.toString()
      return (
        await requestJson<{ ok: true; profiles: AiUserProfileDto[] }>(
          `${aiBase(instance)}/profiles${qs ? `?${qs}` : ""}`,
        )
      ).profiles
    },

    upsertUserProfile: async (
      instance: string,
      payload: {
        scope: string
        userId: string
        displayName?: string
        summaryText: string
        traits?: string[]
        preferences?: string[]
        topics?: string[]
      },
    ) =>
      (
        await requestJson<{ ok: true; profile: AiUserProfileDto }>(`${aiBase(instance)}/profiles`, {
          method: "POST",
          body: JSON.stringify(payload),
        })
      ).profile,

    deleteUserProfile: (instance: string, scope: string, userId: string) =>
      requestJson<{ ok: true; deleted: boolean }>(
        `${aiBase(instance)}/profiles?scope=${encodeURIComponent(scope)}&userId=${encodeURIComponent(userId)}`,
        { method: "DELETE" },
      ),

    listRelationships: async (
      instance: string,
      optsOrScope?: string | { scope?: string; limit?: number },
    ) => {
      const opts = typeof optsOrScope === "string" ? { scope: optsOrScope } : optsOrScope
      const params = new URLSearchParams()
      if (opts?.scope) params.set("scope", opts.scope)
      if (typeof opts?.limit === "number") params.set("limit", String(opts.limit))
      const qs = params.toString()
      return (
        await requestJson<{ ok: true; relationships: AiRelationshipDto[] }>(
          `${aiBase(instance)}/relationships${qs ? `?${qs}` : ""}`,
        )
      ).relationships
    },

    upsertRelationship: async (
      instance: string,
      payload: {
        scope: string
        userId: string
        userName?: string
        affinity?: number
        customNickname?: string
        impressionTags?: string[]
      },
    ) =>
      (
        await requestJson<{ ok: true; relationship: AiRelationshipDto }>(
          `${aiBase(instance)}/relationships`,
          {
            method: "POST",
            body: JSON.stringify(payload),
          },
        )
      ).relationship,

    getMoodState: async (instance: string, scope = "global_public") =>
      (
        await requestJson<{ ok: true; mood: AiBotMoodDto }>(
          `${aiBase(instance)}/mood?scope=${encodeURIComponent(scope)}`,
        )
      ).mood,

    listStickers: async (instance: string, opts?: { scope?: string; status?: string }) => {
      const params = new URLSearchParams()
      if (opts?.scope) params.set("scope", opts.scope)
      if (opts?.status) params.set("status", opts.status)
      const qs = params.toString()
      return (
        await requestJson<{ ok: true; stickers: AiStickerDto[] }>(
          `${aiBase(instance)}/stickers${qs ? `?${qs}` : ""}`,
        )
      ).stickers
    },

    listStickerCandidates: async (
      instance: string,
      optsOrScope?: string | { scope?: string; status?: string },
    ) => {
      const opts = typeof optsOrScope === "string" ? { scope: optsOrScope } : optsOrScope
      const params = new URLSearchParams()
      if (opts?.scope) params.set("scope", opts.scope)
      if (opts?.status) params.set("status", opts.status)
      const qs = params.toString()
      return (
        await requestJson<{ ok: true; candidates: AiStickerCandidateDto[] }>(
          `${aiBase(instance)}/stickers/candidates${qs ? `?${qs}` : ""}`,
        )
      ).candidates
    },

    upsertSticker: async (instance: string, payload: Partial<AiStickerDto>) =>
      requestJson<{ ok: true; sticker: AiStickerDto; deduplicated: boolean }>(
        `${aiBase(instance)}/stickers`,
        {
          method: "POST",
          body: JSON.stringify(payload),
        },
      ),

    deleteSticker: (instance: string, id: string) =>
      requestJson<{ ok: true; deleted: boolean }>(
        `${aiBase(instance)}/stickers/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),

    listArtifacts: async (instance: string) =>
      (await requestJson<{ ok: true; artifacts: AiArtifactDto[] }>(`${aiBase(instance)}/artifacts`))
        .artifacts,

    getArtifactContentUrl: (instance: string, id: string) =>
      `${aiBase(instance)}/artifacts/${encodeURIComponent(id)}/content`,

    deleteArtifact: (instance: string, id: string) =>
      requestJson<{ ok: true; deleted: boolean }>(
        `${aiBase(instance)}/artifacts/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      ),

    listApprovals: async (instance: string, status?: string) => {
      const qs = status ? `?status=${encodeURIComponent(status)}` : ""
      return (
        await requestJson<{ ok: true; approvals: AiApprovalDto[] }>(
          `${aiBase(instance)}/approvals${qs}`,
        )
      ).approvals
    },

    resolveApproval: (instance: string, id: string, approve: boolean) =>
      requestJson<{ ok: true; approval?: AiApprovalDto; error?: string }>(
        `${aiBase(instance)}/approvals/${encodeURIComponent(id)}/resolve`,
        {
          method: "POST",
          body: JSON.stringify({ approve }),
        },
      ),

    listTraces: async (instance: string, limit = 80) =>
      (
        await requestJson<{ ok: true; traces: AiTraceEventDto[] }>(
          `${aiBase(instance)}/traces?limit=${limit}`,
        )
      ).traces,
  },
}
