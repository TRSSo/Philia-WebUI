import type {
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

  getPluginMarket: async (opts?: { runtime?: "typescript" | "rust" | "all"; q?: string }) => {
    const params = new URLSearchParams()
    if (opts?.runtime && opts.runtime !== "all") params.set("runtime", opts.runtime)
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
    q?: string
  }) => {
    const params = new URLSearchParams()
    if (opts?.runtime && opts.runtime !== "all") params.set("runtime", opts.runtime)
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
}
