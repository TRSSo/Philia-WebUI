import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Activity,
  Bell,
  BookOpen,
  Bot,
  CheckCircle2,
  Cpu,
  Download,
  Edit3,
  FileArchive,
  FileCode2,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Wand2,
  Wrench,
  XCircle,
} from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import type { AiProviderProtocol, AiWebSearchProvider, ProjectSummaryDto } from "../shared/types.js"
import { MemoryProfileStudio } from "./ai-studio/MemoryProfileStudio.js"
import { PersonaStudioPanel } from "./ai-studio/PersonaStudioPanel.js"
import { TelemetryTracesPanel } from "./ai-studio/TelemetryTracesPanel.js"
import { TierRoutingEditor } from "./ai-studio/TierRoutingEditor.js"
import { api } from "./api.js"
import { Badge, Button, Card, Input, StateBadge, SwitchToggle } from "./ui.js"
import { useUiStore } from "./ui-store.js"

type AiSubTab = "providers" | "personas" | "capabilities" | "knowledge" | "artifacts" | "traces"

const SUB_TABS: Array<{ id: AiSubTab; label: string; icon: typeof Cpu }> = [
  { id: "providers", label: "模型与路由", icon: Cpu },
  { id: "personas", label: "人格工坊与群策", icon: Sparkles },
  { id: "capabilities", label: "能力与技能", icon: Wrench },
  { id: "knowledge", label: "记忆·画像·好感", icon: BookOpen },
  { id: "artifacts", label: "产物与审批", icon: ShieldAlert },
  { id: "traces", label: "遥测与链路", icon: Activity },
]

export function isAiCapableProject(p: ProjectSummaryDto): boolean {
  return (
    p.kind === "app" &&
    (Boolean(p.capabilities?.includes("ai")) || p.typeName.toLowerCase() === "philia-app-ai")
  )
}

export function AiWorkspace() {
  const queryClient = useQueryClient()
  const projects = useUiStore(s => s.projects)
  const selectedProject = useUiStore(s => s.selectedProject)
  const role = useUiStore(s => s.role)
  const isAdmin = role !== "viewer"
  const pushToast = useUiStore(s => s.pushToast)
  const setActiveTab = useUiStore(s => s.setActiveTab)
  const openCreateModal = useUiStore(s => s.openCreateModal)

  const aiProjects = useMemo(() => projects.filter(isAiCapableProject), [projects])
  const [selectedInstance, setSelectedInstance] = useState<string>("")
  const [subTab, setSubTab] = useState<AiSubTab>("providers")

  useEffect(() => {
    if (
      selectedProject?.kind === "app" &&
      aiProjects.some(p => p.instanceName === selectedProject.instanceName)
    ) {
      setSelectedInstance(selectedProject.instanceName)
      return
    }
    if (!selectedInstance || !aiProjects.some(p => p.instanceName === selectedInstance)) {
      setSelectedInstance(aiProjects[0]?.instanceName ?? "")
    }
  }, [aiProjects, selectedInstance, selectedProject])

  const activeProject = aiProjects.find(p => p.instanceName === selectedInstance)
  const isRunning =
    activeProject?.state === "RUNNING_CLEAN" || activeProject?.state === "RUNNING_DIRTY"

  const startMut = useMutation({
    mutationFn: (name: string) => api.startProject("app", name),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["projects"] })
      api.getProjects().then(list => useUiStore.getState().setProjects(list))
      pushToast({ tone: "success", title: "AI 实例已启动" })
    },
    onError: (err: Error) => pushToast({ tone: "error", title: "启动失败", detail: err.message }),
  })

  const overviewQuery = useQuery({
    queryKey: ["ai-overview", selectedInstance],
    queryFn: () => api.ai.getOverview(selectedInstance),
    enabled: Boolean(selectedInstance && isRunning),
    refetchInterval: 8000,
  })

  if (aiProjects.length === 0) {
    return (
      <Card className="p-8 text-center space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-indigo-600/15 text-indigo-600 dark:text-indigo-400 flex items-center justify-center mx-auto">
          <Bot className="w-6 h-6" />
        </div>
        <div className="space-y-1">
          <h2 className="text-base font-semibold">尚未创建 Philia-App-AI 智能体实例</h2>
          <p className="text-xs text-zinc-500 max-w-md mx-auto">
            可在插件市场一键安装官方 Philia-App-AI
            插件，或直接创建一个智能体应用实例以启用多模型网关、结构化人格灵魂、内置联网/爬楼/提醒工具与隔离记忆画像。
          </p>
        </div>
        {isAdmin && (
          <div className="flex items-center justify-center gap-2">
            <Button
              variant="primary"
              size="sm"
              onClick={() => openCreateModal("app", "Philia-App-AI")}
            >
              <Plus className="w-3.5 h-3.5" />
              新建 AI 实例
            </Button>
            <Button variant="outline" size="sm" onClick={() => setActiveTab("plugins")}>
              前往插件市场
            </Button>
          </div>
        )}
      </Card>
    )
  }

  return (
    <div className="space-y-4">
      <Card className="p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Bot className="w-5 h-5 text-indigo-500" />
            <span className="text-sm font-semibold">AI 实例</span>
          </div>
          <select
            aria-label="选择 AI 实例"
            value={selectedInstance}
            onChange={e => setSelectedInstance(e.target.value)}
            className="h-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-sm"
          >
            {aiProjects.map(p => (
              <option key={p.instanceName} value={p.instanceName}>
                {p.instanceName} ({p.typeName})
              </option>
            ))}
          </select>
          {activeProject && <StateBadge state={activeProject.state} />}
        </div>

        {overviewQuery.data && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <Badge tone="indigo">
              提供商 {overviewQuery.data.enabledProvidersCount}/{overviewQuery.data.providersCount}
            </Badge>
            {typeof overviewQuery.data.enabledBuiltinsCount === "number" && (
              <Badge tone="sky">内置能力 {overviewQuery.data.enabledBuiltinsCount}</Badge>
            )}
            <Badge tone="sky">
              并发 {overviewQuery.data.interactiveActive} 交互 /{" "}
              {overviewQuery.data.backgroundActive} 后台
            </Badge>
            <Badge tone="emerald">活跃记忆 {overviewQuery.data.activeMemoriesCount}</Badge>
            {typeof overviewQuery.data.userProfilesCount === "number" && (
              <Badge tone="neutral">画像 {overviewQuery.data.userProfilesCount}</Badge>
            )}
            {overviewQuery.data.telemetry && overviewQuery.data.telemetry.llmCalls > 0 && (
              <Badge tone="emerald">KV 命中 {overviewQuery.data.telemetry.cacheHitRate}%</Badge>
            )}
            {(overviewQuery.data.pendingRemindersCount ?? 0) > 0 && (
              <Badge tone="indigo">待提醒 {overviewQuery.data.pendingRemindersCount}</Badge>
            )}
            {overviewQuery.data.pendingApprovalsCount > 0 && (
              <Badge tone="amber">待审批 {overviewQuery.data.pendingApprovalsCount}</Badge>
            )}
          </div>
        )}
      </Card>

      {!isRunning ? (
        <Card className="p-8 text-center space-y-3">
          <div className="text-sm font-medium">
            实例 <span className="font-mono">{selectedInstance}</span> 当前未运行
          </div>
          <p className="text-xs text-zinc-500">
            AI 控制面通过 Philia Manager Socket v1
            与运行中的实例实时通信，启动实例后即可在线管理模型路由、人格工坊、内置能力与记忆画像。
          </p>
          {isAdmin && (
            <Button
              variant="primary"
              size="sm"
              loading={startMut.isPending}
              onClick={() => startMut.mutate(selectedInstance)}
            >
              <Play className="w-3.5 h-3.5" />
              立即启动实例
            </Button>
          )}
        </Card>
      ) : (
        <>
          <div className="flex flex-wrap gap-1.5 border-b border-zinc-200 dark:border-zinc-800 pb-2">
            {SUB_TABS.map(t => {
              const Icon = t.icon
              const active = subTab === t.id
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSubTab(t.id)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                    active
                      ? "bg-indigo-600 text-white"
                      : "text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {t.label}
                </button>
              )
            })}
          </div>

          {subTab === "providers" && (
            <ProvidersAndRoutingPanel
              key={selectedInstance}
              instance={selectedInstance}
              isAdmin={isAdmin}
            />
          )}
          {subTab === "personas" && (
            <PersonaStudioPanel
              key={selectedInstance}
              instance={selectedInstance}
              isAdmin={isAdmin}
            />
          )}
          {subTab === "capabilities" && (
            <CapabilitiesAndMcpPanel
              key={selectedInstance}
              instance={selectedInstance}
              isAdmin={isAdmin}
            />
          )}
          {subTab === "knowledge" && (
            <MemoryProfileStudio
              key={selectedInstance}
              instance={selectedInstance}
              isAdmin={isAdmin}
            />
          )}
          {subTab === "artifacts" && (
            <ArtifactsAndApprovalsPanel
              key={selectedInstance}
              instance={selectedInstance}
              isAdmin={isAdmin}
            />
          )}
          {subTab === "traces" && (
            <TelemetryTracesPanel key={selectedInstance} instance={selectedInstance} />
          )}
        </>
      )}
    </div>
  )
}

function ProvidersAndRoutingPanel({ instance, isAdmin }: { instance: string; isAdmin: boolean }) {
  const queryClient = useQueryClient()
  const pushToast = useUiStore(s => s.pushToast)
  const providersQuery = useQuery({
    queryKey: ["ai-providers", instance],
    queryFn: () => api.ai.listProviders(instance),
  })
  const routingQuery = useQuery({
    queryKey: ["ai-routing", instance],
    queryFn: () => api.ai.getRouting(instance),
  })

  const emptyForm = {
    id: "",
    name: "",
    protocol: "openai" as AiProviderProtocol,
    baseUrl: "https://api.openai.com/v1",
    apiKey: "",
    defaultModel: "gpt-4.1-mini",
    allowLocalhost: false,
  }
  const [form, setForm] = useState(emptyForm)

  const upsertMut = useMutation({
    mutationFn: () =>
      api.ai.upsertProvider(instance, {
        ...(form.id ? { id: form.id } : {}),
        name: form.name,
        protocol: form.protocol,
        baseUrl: form.baseUrl,
        ...(form.apiKey ? { apiKey: form.apiKey } : {}),
        defaultModel: form.defaultModel,
        allowLocalhost: form.allowLocalhost,
        enabled: true,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-providers", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      setForm(emptyForm)
      pushToast({ tone: "success", title: "模型提供商已保存" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "保存失败", detail: e.message }),
  })

  const probeMut = useMutation({
    mutationFn: (providerId: string) => api.ai.probeProvider(instance, { providerId }),
    onSuccess: res => {
      pushToast({
        tone: "success",
        title: `连通探测成功 (${res.latencyMs}ms)`,
        detail: `可用模型数: ${res.models.length}`,
      })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "探测失败", detail: e.message }),
  })

  const deleteMut = useMutation({
    mutationFn: (id: string) => api.ai.deleteProvider(instance, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-providers", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({ tone: "info", title: "已移除模型提供商" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "移除提供商失败", detail: e.message }),
  })

  const saveRoutingMut = useMutation({
    mutationFn: (patch: { defaultProviderId: string; defaultModel: string }) =>
      api.ai.saveRouting(instance, patch),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-routing", instance] })
      pushToast({ tone: "success", title: "路由策略已更新" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "更新路由失败", detail: e.message }),
  })

  const providers = providersQuery.data ?? []

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 space-y-3">
          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">已配置模型提供商 ({providers.length})</h3>
            </div>
            {providers.length === 0 ? (
              <div className="text-xs text-zinc-500 py-4 text-center">
                暂无模型提供商，请在右侧添加 OpenAI / Gemini / Anthropic 或兼容接口端点。
              </div>
            ) : (
              <div className="space-y-2">
                {providers.map(p => (
                  <div
                    key={p.id}
                    className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium">{p.name}</span>
                        <Badge tone="indigo">{p.protocol}</Badge>
                        <Badge tone={p.hasApiKey ? "emerald" : "neutral"}>
                          {p.hasApiKey ? `密钥 ${p.apiKeyPreview}` : "无密钥"}
                        </Badge>
                        {p.cooldown && <Badge tone="amber">冷却中</Badge>}
                      </div>
                      <div className="text-xs font-mono text-zinc-500 truncate">
                        {p.baseUrl} · 默认模型: {p.defaultModel}
                      </div>
                    </div>
                    {isAdmin && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            setForm({
                              id: p.id,
                              name: p.name,
                              protocol: p.protocol,
                              baseUrl: p.baseUrl,
                              apiKey: "",
                              defaultModel: p.defaultModel,
                              allowLocalhost: Boolean(p.allowLocalhost),
                            })
                          }
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          编辑
                        </Button>
                        <Button
                          size="xs"
                          variant="outline"
                          loading={probeMut.isPending && probeMut.variables === p.id}
                          onClick={() => probeMut.mutate(p.id)}
                        >
                          探测
                        </Button>
                        <Button
                          size="xs"
                          variant="secondary"
                          loading={
                            saveRoutingMut.isPending &&
                            saveRoutingMut.variables?.defaultProviderId === p.id
                          }
                          onClick={() =>
                            saveRoutingMut.mutate({
                              defaultProviderId: p.id,
                              defaultModel: p.defaultModel,
                            })
                          }
                        >
                          设为默认
                        </Button>
                        <Button
                          size="xs"
                          variant="danger"
                          loading={deleteMut.isPending && deleteMut.variables === p.id}
                          onClick={() => deleteMut.mutate(p.id)}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>

        {isAdmin && (
          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                {form.id ? `编辑提供商 (${form.id})` : "新增提供商"}
              </h3>
              {form.id && (
                <Button size="xs" variant="ghost" onClick={() => setForm(emptyForm)}>
                  取消编辑
                </Button>
              )}
            </div>
            <div className="space-y-2 text-xs">
              <div>
                <label className="block text-zinc-500 mb-1">显示名称</label>
                <Input
                  value={form.name}
                  onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
                  placeholder="例如 OpenAI 主节点"
                />
              </div>
              <div>
                <label className="block text-zinc-500 mb-1">协议适配器</label>
                <select
                  value={form.protocol}
                  onChange={e =>
                    setForm(f => ({ ...f, protocol: e.target.value as AiProviderProtocol }))
                  }
                  className="h-9 w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-sm"
                >
                  <option value="openai">OpenAI Chat Completions</option>
                  <option value="openai-responses">OpenAI Responses (推理加密态保持)</option>
                  <option value="gemini">Google Gemini 原生协议</option>
                  <option value="anthropic">Anthropic Messages 原生协议</option>
                  <option value="openai-compat">OpenAI 兼容接口 (DeepSeek / vLLM)</option>
                </select>
              </div>
              <div>
                <label className="block text-zinc-500 mb-1">API Base URL</label>
                <Input
                  value={form.baseUrl}
                  onChange={e => setForm(f => ({ ...f, baseUrl: e.target.value }))}
                  placeholder="https://api.openai.com/v1"
                />
              </div>
              <div>
                <label className="block text-zinc-500 mb-1">API Key (更新时留空保持原密钥)</label>
                <Input
                  type="password"
                  value={form.apiKey}
                  onChange={e => setForm(f => ({ ...f, apiKey: e.target.value }))}
                  placeholder="sk-..."
                />
              </div>
              <div>
                <label className="block text-zinc-500 mb-1">默认模型名</label>
                <Input
                  value={form.defaultModel}
                  onChange={e => setForm(f => ({ ...f, defaultModel: e.target.value }))}
                  placeholder="gpt-4.1-mini"
                />
              </div>
              <div className="flex items-center justify-between pt-1">
                <span>允许本机回环地址 (localhost)</span>
                <SwitchToggle
                  checked={form.allowLocalhost}
                  onCheckedChange={v => setForm(f => ({ ...f, allowLocalhost: v }))}
                />
              </div>
              <Button
                variant="primary"
                size="sm"
                className="w-full mt-2"
                disabled={!form.name.trim() || !form.baseUrl.trim() || !form.defaultModel.trim()}
                loading={upsertMut.isPending}
                onClick={() => upsertMut.mutate()}
              >
                <Plus className="w-3.5 h-3.5" />
                {form.id ? "更新提供商" : "保存提供商"}
              </Button>
            </div>
          </Card>
        )}
      </div>

      {routingQuery.data && (
        <TierRoutingEditor
          instance={instance}
          isAdmin={isAdmin}
          providers={providers}
          routing={routingQuery.data}
        />
      )}
    </div>
  )
}

function CapabilitiesAndMcpPanel({ instance, isAdmin }: { instance: string; isAdmin: boolean }) {
  const queryClient = useQueryClient()
  const pushToast = useUiStore(s => s.pushToast)
  const projects = useUiStore(s => s.projects)

  const peerApps = useMemo(
    () =>
      projects.filter(
        p => p.kind === "app" && p.instanceName !== instance && !isAiCapableProject(p),
      ),
    [projects, instance],
  )

  const providersQuery = useQuery({
    queryKey: ["ai-providers", instance],
    queryFn: () => api.ai.listProviders(instance),
  })
  const builtinsQuery = useQuery({
    queryKey: ["ai-builtins", instance],
    queryFn: () => api.ai.getBuiltinConfig(instance),
  })
  const presetsQuery = useQuery({
    queryKey: ["ai-presets", instance],
    queryFn: () => api.ai.listPresets(instance),
  })
  const peersQuery = useQuery({
    queryKey: ["ai-peers", instance],
    queryFn: () => api.ai.discoverPeerCapabilities(instance),
  })
  const delegatesQuery = useQuery({
    queryKey: ["ai-delegates", instance],
    queryFn: () => api.ai.listDelegates(instance),
  })
  const mcpQuery = useQuery({
    queryKey: ["ai-mcp", instance],
    queryFn: () => api.ai.listMcpServers(instance),
  })
  const skillsQuery = useQuery({
    queryKey: ["ai-skills", instance],
    queryFn: () => api.ai.listSkills(instance),
  })

  const [bTools, setBTools] = useState({
    webSearch: true,
    webFetch: true,
    timeAndCalc: true,
    scheduleReminder: true,
    sendSticker: true,
    generateImage: false,
    groupRecap: true,
  })
  const [searchCfg, setSearchCfg] = useState({
    provider: "auto" as AiWebSearchProvider,
    endpointUrl: "",
    apiKey: "",
    maxResults: 5,
  })
  const [imgRoute, setImgRoute] = useState({
    providerId: "",
    model: "gpt-image-1",
    size: "1024x1024",
  })
  const [ttsRoute, setTtsRoute] = useState({
    providerId: "",
    model: "kokoro-v1",
    voice: "alloy",
    responseFormat: "mp3" as "mp3" | "opus" | "wav",
  })

  useEffect(() => {
    if (!builtinsQuery.data) return
    const cfg = builtinsQuery.data
    setBTools({
      webSearch: cfg.tools.webSearch,
      webFetch: cfg.tools.webFetch,
      timeAndCalc: cfg.tools.timeAndCalc,
      scheduleReminder: cfg.tools.scheduleReminder,
      sendSticker: cfg.tools.sendSticker,
      generateImage: cfg.tools.generateImage,
      groupRecap: cfg.tools.groupRecap !== false,
    })
    setSearchCfg(prev => ({
      provider: cfg.webSearch.provider,
      endpointUrl: cfg.webSearch.endpointUrl ?? "",
      apiKey: prev.apiKey,
      maxResults: cfg.webSearch.maxResults,
    }))
    if (cfg.imageRoute) {
      setImgRoute({
        providerId: cfg.imageRoute.providerId,
        model: cfg.imageRoute.model,
        size: cfg.imageRoute.size ?? "1024x1024",
      })
    }
    if (cfg.ttsRoute) {
      setTtsRoute({
        providerId: cfg.ttsRoute.providerId,
        model: cfg.ttsRoute.model,
        voice: cfg.ttsRoute.voice ?? "alloy",
        responseFormat: cfg.ttsRoute.responseFormat ?? "mp3",
      })
    }
  }, [builtinsQuery.data])

  const [dlgForm, setDlgForm] = useState({
    appKey: "",
    domain: "游戏面板查询",
    description: "零侵入沙箱捕获角色练度与养成面板",
    mode: "sandbox_capture" as "capability" | "sandbox_capture",
    commandTemplate: "{command}",
    forwardCapturedImages: true,
    injectCapturedImagesToVision: true,
  })

  const [mcpForm, setMcpForm] = useState({
    name: "",
    transport: "streamable_http" as "stdio" | "streamable_http",
    endpointOrCmd: "",
  })

  const [skillForm, setSkillForm] = useState({
    name: "",
    description: "",
    minRole: "member" as "member" | "admin" | "owner",
    bodyMarkdown: "",
  })

  const saveBuiltinsMut = useMutation({
    mutationFn: () =>
      api.ai.saveBuiltinConfig(instance, {
        tools: bTools,
        webSearch: {
          provider: searchCfg.provider,
          endpointUrl: searchCfg.endpointUrl,
          ...(searchCfg.apiKey ? { apiKey: searchCfg.apiKey } : {}),
          maxResults: searchCfg.maxResults,
        },
        imageRoute: imgRoute.providerId
          ? {
              providerId: imgRoute.providerId,
              model: imgRoute.model,
              size: imgRoute.size,
            }
          : null,
        ttsRoute: ttsRoute.providerId
          ? {
              providerId: ttsRoute.providerId,
              model: ttsRoute.model,
              voice: ttsRoute.voice,
              responseFormat: ttsRoute.responseFormat,
            }
          : null,
      }),
    onSuccess: () => {
      setSearchCfg(s => ({ ...s, apiKey: "" }))
      queryClient.invalidateQueries({ queryKey: ["ai-builtins", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({ tone: "success", title: "内置工具集与多模态合成路由已保存" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "保存失败", detail: e.message }),
  })

  const applyPresetMut = useMutation({
    mutationFn: (presetId: string) => api.ai.applyPreset(instance, presetId),
    onSuccess: res => {
      queryClient.invalidateQueries({ queryKey: ["ai-presets", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-delegates", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-skills", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({
        tone: res.ok ? "success" : "error",
        title: res.ok ? `预设已启用 (${res.targetId})` : "启用预设失败",
        detail: res.error,
      })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "启用预设失败", detail: e.message }),
  })

  const addDelegateMut = useMutation({
    mutationFn: () => api.ai.upsertDelegate(instance, dlgForm),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-delegates", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-presets", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({ tone: "success", title: "跨插件业务域委派已添加" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "添加委派失败", detail: e.message }),
  })

  const deleteDelegateMut = useMutation({
    mutationFn: (id: string) => api.ai.deleteDelegate(instance, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-delegates", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-presets", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({ tone: "info", title: "已移除业务域委派" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "移除委派失败", detail: e.message }),
  })

  const addMcpMut = useMutation({
    mutationFn: () => api.ai.upsertMcpServer(instance, mcpForm),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-mcp", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      setMcpForm({ name: "", transport: "streamable_http", endpointOrCmd: "" })
      pushToast({ tone: "success", title: "MCP 服务节点已保存" })
    },
    onError: (e: Error) =>
      pushToast({ tone: "error", title: "保存 MCP 节点失败", detail: e.message }),
  })

  const syncMcpMut = useMutation({
    mutationFn: (id: string) => api.ai.syncMcpServer(instance, id),
    onSuccess: res => {
      queryClient.invalidateQueries({ queryKey: ["ai-mcp", instance] })
      pushToast({
        tone: res.error ? "error" : "success",
        title: res.error ? "MCP 同步异常" : `已同步 ${res.tools.length} 个 MCP 工具`,
        detail: res.error,
      })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "MCP 同步失败", detail: e.message }),
  })

  const deleteMcpMut = useMutation({
    mutationFn: (id: string) => api.ai.deleteMcpServer(instance, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-mcp", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({ tone: "info", title: "已删除 MCP 服务节点" })
    },
    onError: (e: Error) =>
      pushToast({ tone: "error", title: "删除 MCP 节点失败", detail: e.message }),
  })

  const addSkillMut = useMutation({
    mutationFn: () =>
      api.ai.upsertSkill(instance, {
        name: skillForm.name.trim(),
        description: skillForm.description.trim(),
        minRole: skillForm.minRole,
        bodyMarkdown: skillForm.bodyMarkdown,
        enabled: true,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-skills", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-presets", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      setSkillForm({ name: "", description: "", minRole: "member", bodyMarkdown: "" })
      pushToast({ tone: "success", title: "渐进技能规程已保存" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "保存技能失败", detail: e.message }),
  })

  const toggleSkillMut = useMutation({
    mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) =>
      api.ai.toggleSkill(instance, id, enabled),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-skills", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({ tone: "success", title: "技能启用状态已更新" })
    },
    onError: (e: Error) =>
      pushToast({ tone: "error", title: "切换技能状态失败", detail: e.message }),
  })

  const deleteSkillMut = useMutation({
    mutationFn: (id: string) => api.ai.deleteSkill(instance, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-skills", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-presets", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({ tone: "info", title: "已删除技能规程" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "删除技能失败", detail: e.message }),
  })

  const providers = providersQuery.data ?? []

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">开箱即用内置能力与生图 / TTS 路由</h3>
            {builtinsQuery.data?.webSearch.hasApiKey && (
              <Badge tone="emerald">搜索密钥 {builtinsQuery.data.webSearch.apiKeyPreview}</Badge>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
            {(
              [
                ["webSearch", "联网网页搜索"],
                ["webFetch", "网页正文深读"],
                ["timeAndCalc", "时区与安全算术"],
                ["scheduleReminder", "持久化周期提醒"],
                ["groupRecap", "群聊爬楼总结"],
                ["sendSticker", "表情包自动投递"],
                ["generateImage", "AI 图像生成"],
              ] as const
            ).map(([k, label]) => (
              <div
                key={k}
                className="rounded-lg border border-zinc-200 dark:border-zinc-800 px-2.5 py-2 flex items-center justify-between gap-1.5"
              >
                <span className="truncate">{label}</span>
                <SwitchToggle
                  checked={bTools[k]}
                  disabled={!isAdmin}
                  onCheckedChange={v => isAdmin && setBTools(t => ({ ...t, [k]: v }))}
                />
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs pt-1">
            <div>
              <label className="block text-zinc-500 mb-1">搜索引擎后端</label>
              <select
                disabled={!isAdmin}
                value={searchCfg.provider}
                onChange={e =>
                  setSearchCfg(s => ({ ...s, provider: e.target.value as AiWebSearchProvider }))
                }
                className="h-9 w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
              >
                <option value="auto">零密钥直连 (DDG HTML + 维基百科兜底)</option>
                <option value="searxng">自建 SearXNG (需启用 format=json)</option>
                <option value="tavily">Tavily Search API</option>
                <option value="brave">Brave Search API</option>
                <option value="jina">Jina s.jina.ai</option>
                <option value="exa">Exa Neural Search</option>
              </select>
            </div>
            <div>
              <label className="block text-zinc-500 mb-1">搜索端点 URL (SearXNG 或自定义)</label>
              <Input
                disabled={!isAdmin}
                value={searchCfg.endpointUrl}
                onChange={e => setSearchCfg(s => ({ ...s, endpointUrl: e.target.value }))}
                placeholder="留空使用官方默认端点"
              />
            </div>
            <div>
              <label className="block text-zinc-500 mb-1">搜索 API Key (留空保持不变)</label>
              <Input
                type="password"
                disabled={!isAdmin}
                value={searchCfg.apiKey}
                onChange={e => setSearchCfg(s => ({ ...s, apiKey: e.target.value }))}
                placeholder="tvly-... / BSA..."
              />
            </div>
            <div>
              <label className="block text-zinc-500 mb-1">单次最大搜索条数 (1-10)</label>
              <Input
                type="number"
                disabled={!isAdmin}
                value={String(searchCfg.maxResults)}
                onChange={e =>
                  setSearchCfg(s => ({
                    ...s,
                    maxResults: Math.max(1, Math.min(10, Number(e.target.value || 5))),
                  }))
                }
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs pt-2 border-t border-zinc-200 dark:border-zinc-800">
            <div className="space-y-1.5">
              <div className="font-medium text-zinc-600 dark:text-zinc-300">
                图像生成路由 (/v1/images/generations)
              </div>
              <select
                disabled={!isAdmin}
                value={imgRoute.providerId}
                onChange={e => setImgRoute(r => ({ ...r, providerId: e.target.value }))}
                className="h-9 w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
              >
                <option value="">未绑定提供商</option>
                {providers.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.id})
                  </option>
                ))}
              </select>
              <Input
                disabled={!isAdmin}
                value={imgRoute.model}
                onChange={e => setImgRoute(r => ({ ...r, model: e.target.value }))}
                placeholder="生图模型名 (如 gpt-image-1)"
              />
            </div>

            <div className="space-y-1.5">
              <div className="font-medium text-zinc-600 dark:text-zinc-300">
                语音合成路由 (/v1/audio/speech)
              </div>
              <select
                disabled={!isAdmin}
                value={ttsRoute.providerId}
                onChange={e => setTtsRoute(r => ({ ...r, providerId: e.target.value }))}
                className="h-9 w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
              >
                <option value="">未绑定提供商</option>
                {providers.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.id})
                  </option>
                ))}
              </select>
              <div className="grid grid-cols-2 gap-1.5">
                <Input
                  disabled={!isAdmin}
                  value={ttsRoute.model}
                  onChange={e => setTtsRoute(r => ({ ...r, model: e.target.value }))}
                  placeholder="TTS 模型 (如 kokoro)"
                />
                <Input
                  disabled={!isAdmin}
                  value={ttsRoute.voice}
                  onChange={e => setTtsRoute(r => ({ ...r, voice: e.target.value }))}
                  placeholder="音色 (如 alloy)"
                />
              </div>
            </div>
          </div>

          {isAdmin && (
            <Button
              size="sm"
              variant="primary"
              loading={saveBuiltinsMut.isPending}
              onClick={() => saveBuiltinsMut.mutate()}
            >
              保存内置能力与媒体路由
            </Button>
          )}
        </Card>

        <Card className="p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Wand2 className="w-4 h-4 text-indigo-500" />
            <h3 className="text-sm font-semibold">一键业务预设与多模态面板联动</h3>
          </div>
          <p className="text-xs text-zinc-500">
            无需手写配置，一键注入游戏角色面板沙箱捕获委派（自动多模态看图分析 +
            原图直发）、联网深读或定时提醒技能规程。
          </p>
          <div className="space-y-2">
            {(presetsQuery.data ?? []).map(pr => (
              <div
                key={pr.id}
                className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2.5 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium">{pr.name}</span>
                    <Badge tone={pr.kind === "delegate" ? "sky" : "indigo"}>
                      {pr.kind === "delegate" ? "沙箱委派" : "技能规程"}
                    </Badge>
                    {pr.installed && <Badge tone="emerald">已启用</Badge>}
                  </div>
                  <div className="text-zinc-500 line-clamp-2">{pr.description}</div>
                </div>
                {isAdmin && (
                  <Button
                    size="xs"
                    variant={pr.installed ? "outline" : "primary"}
                    loading={applyPresetMut.isPending && applyPresetMut.variables === pr.id}
                    onClick={() => applyPresetMut.mutate(pr.id)}
                  >
                    {pr.installed ? "重新同步" : "一键启用"}
                  </Button>
                )}
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Card className="p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">
            实时发现的跨插件原生能力 ({(peersQuery.data ?? []).length})
          </h3>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => queryClient.invalidateQueries({ queryKey: ["ai-peers", instance] })}
          >
            <RefreshCw className="w-3.5 h-3.5" />
            刷新发现
          </Button>
        </div>
        {(peersQuery.data ?? []).length === 0 ? (
          <div className="text-xs text-zinc-500">
            当前连接的协议端暂无兄弟插件通过 capability.register 注册结构化能力。
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {(peersQuery.data ?? []).map(c => (
              <div
                key={c.id}
                className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2.5 text-xs space-y-1"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold truncate">{c.id}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    <Badge tone="sky">{c.ownerApp}</Badge>
                    <Badge tone={c.sideEffects === "destructive" ? "rose" : "neutral"}>
                      {c.sideEffects}
                    </Badge>
                  </div>
                </div>
                <div className="text-zinc-500">{c.description}</div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="p-4 space-y-3">
          <h3 className="text-sm font-semibold">业务域委派与存量插件沙箱捕获 (DomainDelegate)</h3>
          <div className="space-y-2">
            {(delegatesQuery.data ?? []).map(d => (
              <div
                key={d.id}
                className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2.5 flex items-center justify-between gap-2 text-xs"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium">
                      {d.domain} · <span className="font-mono">{d.appKey}</span>
                    </span>
                    {d.mode === "sandbox_capture" && d.injectCapturedImagesToVision !== false && (
                      <Badge tone="indigo">多模态识图</Badge>
                    )}
                    {d.mode === "sandbox_capture" && d.forwardCapturedImages !== false && (
                      <Badge tone="emerald">原图直发</Badge>
                    )}
                  </div>
                  <div className="text-zinc-500">
                    模式:{" "}
                    {d.mode === "sandbox_capture"
                      ? `沙箱回环捕获 (${d.commandTemplate || "{command}"})`
                      : "原生能力调用"}
                  </div>
                </div>
                {isAdmin && (
                  <Button
                    size="xs"
                    variant="danger"
                    loading={deleteDelegateMut.isPending && deleteDelegateMut.variables === d.id}
                    onClick={() => deleteDelegateMut.mutate(d.id)}
                  >
                    删除
                  </Button>
                )}
              </div>
            ))}
          </div>
          {isAdmin && (
            <div className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800 text-xs">
              <datalist id="philia-ai-peer-apps">
                {peerApps.map(p => (
                  <option key={p.instanceName} value={p.instanceName}>
                    {p.typeName}
                  </option>
                ))}
                {peerApps.map(p =>
                  p.typeName !== p.instanceName ? (
                    <option key={`type-${p.typeName}`} value={p.typeName} />
                  ) : null,
                )}
              </datalist>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input
                  list="philia-ai-peer-apps"
                  value={dlgForm.appKey}
                  onChange={e => setDlgForm(f => ({ ...f, appKey: e.target.value }))}
                  placeholder="目标应用实例/插件名 (如 Philia-App-Yunzai)"
                />
                <Input
                  value={dlgForm.domain}
                  onChange={e => setDlgForm(f => ({ ...f, domain: e.target.value }))}
                  placeholder="业务领域名称"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <select
                  value={dlgForm.mode}
                  onChange={e =>
                    setDlgForm(f => ({
                      ...f,
                      mode: e.target.value as "capability" | "sandbox_capture",
                    }))
                  }
                  className="h-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
                >
                  <option value="sandbox_capture">零侵入沙箱捕获 (sandbox.capture)</option>
                  <option value="capability">原生结构化能力 (capability.invoke)</option>
                </select>
                <Input
                  value={dlgForm.commandTemplate}
                  onChange={e => setDlgForm(f => ({ ...f, commandTemplate: e.target.value }))}
                  placeholder="命令模板 {command}"
                />
              </div>
              {dlgForm.mode === "sandbox_capture" && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                  <div className="flex items-center justify-between">
                    <span>捕获图片回流视觉分析</span>
                    <SwitchToggle
                      checked={dlgForm.injectCapturedImagesToVision}
                      onCheckedChange={v =>
                        setDlgForm(f => ({ ...f, injectCapturedImagesToVision: v }))
                      }
                    />
                  </div>
                  <div className="flex items-center justify-between">
                    <span>捕获面板原图直发会话</span>
                    <SwitchToggle
                      checked={dlgForm.forwardCapturedImages}
                      onCheckedChange={v => setDlgForm(f => ({ ...f, forwardCapturedImages: v }))}
                    />
                  </div>
                </div>
              )}
              <Button
                size="sm"
                variant="secondary"
                disabled={!dlgForm.appKey.trim() || !dlgForm.domain.trim()}
                loading={addDelegateMut.isPending}
                onClick={() => addDelegateMut.mutate()}
              >
                添加业务域委派
              </Button>
            </div>
          )}
        </Card>

        <Card className="p-4 space-y-3">
          <h3 className="text-sm font-semibold">MCP 服务网关 ({(mcpQuery.data ?? []).length})</h3>
          <div className="space-y-2">
            {(mcpQuery.data ?? []).length === 0 ? (
              <div className="text-xs text-zinc-500 py-2">暂无已挂载的 MCP 外部工具节点。</div>
            ) : (
              (mcpQuery.data ?? []).map(s => (
                <div
                  key={s.id}
                  className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2.5 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium">{s.name}</span>
                      <Badge tone="indigo">{s.transport}</Badge>
                      <Badge tone={s.lastStatus === "connected" ? "emerald" : "neutral"}>
                        {s.toolCount} 工具
                      </Badge>
                    </div>
                    <div className="font-mono text-zinc-500 truncate">{s.endpointOrCmd}</div>
                  </div>
                  {isAdmin && (
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        size="xs"
                        variant="outline"
                        loading={syncMcpMut.isPending && syncMcpMut.variables === s.id}
                        onClick={() => syncMcpMut.mutate(s.id)}
                      >
                        同步
                      </Button>
                      <Button
                        size="xs"
                        variant="danger"
                        loading={deleteMcpMut.isPending && deleteMcpMut.variables === s.id}
                        onClick={() => deleteMcpMut.mutate(s.id)}
                      >
                        删除
                      </Button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
          {isAdmin && (
            <div className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input
                  value={mcpForm.name}
                  onChange={e => setMcpForm(f => ({ ...f, name: e.target.value }))}
                  placeholder="MCP 服务名称"
                />
                <select
                  value={mcpForm.transport}
                  onChange={e =>
                    setMcpForm(f => ({
                      ...f,
                      transport: e.target.value as "stdio" | "streamable_http",
                    }))
                  }
                  className="h-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
                >
                  <option value="streamable_http">Streamable HTTP (自动 404 会话恢复)</option>
                  <option value="stdio">本地子进程池 (stdio)</option>
                </select>
              </div>
              <Input
                value={mcpForm.endpointOrCmd}
                onChange={e => setMcpForm(f => ({ ...f, endpointOrCmd: e.target.value }))}
                placeholder="https://example.com/mcp 或本地可执行命令"
              />
              <Button
                size="sm"
                variant="secondary"
                disabled={!mcpForm.name.trim() || !mcpForm.endpointOrCmd.trim()}
                loading={addMcpMut.isPending}
                onClick={() => addMcpMut.mutate()}
              >
                添加 MCP 节点
              </Button>
            </div>
          )}
        </Card>
      </div>

      {/* Progressive Skills Management */}
      <Card className="p-4 space-y-3">
        <div className="flex items-center gap-2">
          <FileCode2 className="w-4 h-4 text-indigo-500" />
          <h3 className="text-sm font-semibold">
            渐进技能规程库 (Progressive Skills · {(skillsQuery.data ?? []).length})
          </h3>
        </div>
        <p className="text-xs text-zinc-500">
          按需加载的领域 SOP
          与工具编排规程，仅在任务命中描述时注入上下文，避免长提示词污染首轮缓存。
        </p>

        {(skillsQuery.data ?? []).length === 0 ? (
          <div className="text-xs text-zinc-500 py-2">
            暂无技能规程，可通过上方一键业务预设导入或在下方新建自定义技能。
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {(skillsQuery.data ?? []).map(sk => (
              <div
                key={sk.id}
                className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 flex items-start justify-between gap-2 text-xs"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold">{sk.name}</span>
                    <Badge tone="neutral">权限 ≥ {sk.minRole}</Badge>
                  </div>
                  <div className="text-zinc-500 line-clamp-2">{sk.description}</div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <SwitchToggle
                    checked={sk.enabled}
                    disabled={
                      !isAdmin ||
                      (toggleSkillMut.isPending && toggleSkillMut.variables?.id === sk.id)
                    }
                    onCheckedChange={v => toggleSkillMut.mutate({ id: sk.id, enabled: v })}
                  />
                  {isAdmin && (
                    <Button
                      size="xs"
                      variant="ghost"
                      loading={deleteSkillMut.isPending && deleteSkillMut.variables === sk.id}
                      onClick={() => deleteSkillMut.mutate(sk.id)}
                    >
                      <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {isAdmin && (
          <div className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <Input
                value={skillForm.name}
                onChange={e => setSkillForm(f => ({ ...f, name: e.target.value }))}
                placeholder="技能名称 (如 web-research-sop)"
              />
              <Input
                value={skillForm.description}
                onChange={e => setSkillForm(f => ({ ...f, description: e.target.value }))}
                placeholder="触发场景简述 (供智能体路由匹配)"
              />
              <select
                value={skillForm.minRole}
                onChange={e =>
                  setSkillForm(f => ({
                    ...f,
                    minRole: e.target.value as "member" | "admin" | "owner",
                  }))
                }
                className="h-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
              >
                <option value="member">最低权限: 普通群员 (member)</option>
                <option value="admin">最低权限: 群管理员 (admin)</option>
                <option value="owner">最低权限: 群主/主人 (owner)</option>
              </select>
            </div>
            <textarea
              value={skillForm.bodyMarkdown}
              onChange={e => setSkillForm(f => ({ ...f, bodyMarkdown: e.target.value }))}
              rows={3}
              placeholder="输入 Markdown 技能执行步骤与约束规程..."
              className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2.5 text-xs font-mono"
            />
            <Button
              size="sm"
              variant="secondary"
              disabled={
                !skillForm.name.trim() ||
                !skillForm.description.trim() ||
                !skillForm.bodyMarkdown.trim()
              }
              loading={addSkillMut.isPending}
              onClick={() => addSkillMut.mutate()}
            >
              <Plus className="w-3.5 h-3.5" />
              保存技能规程
            </Button>
          </div>
        )}
      </Card>
    </div>
  )
}

function ArtifactsAndApprovalsPanel({ instance, isAdmin }: { instance: string; isAdmin: boolean }) {
  const queryClient = useQueryClient()
  const pushToast = useUiStore(s => s.pushToast)

  const approvalsQuery = useQuery({
    queryKey: ["ai-approvals", instance],
    queryFn: () => api.ai.listApprovals(instance),
    refetchInterval: 5000,
  })
  const artifactsQuery = useQuery({
    queryKey: ["ai-artifacts", instance],
    queryFn: () => api.ai.listArtifacts(instance),
  })
  const remindersQuery = useQuery({
    queryKey: ["ai-reminders", instance],
    queryFn: () => api.ai.listReminders(instance),
    refetchInterval: 8000,
  })

  const resolveMut = useMutation({
    mutationFn: ({ id, approve }: { id: string; approve: boolean }) =>
      api.ai.resolveApproval(instance, id, approve),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ["ai-approvals", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({
        tone: vars.approve ? "success" : "info",
        title: vars.approve ? "已批准高敏能力调用" : "已拒绝该调用请求",
      })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "处理审批失败", detail: e.message }),
  })

  const deleteArtifactMut = useMutation({
    mutationFn: (id: string) => api.ai.deleteArtifact(instance, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-artifacts", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({ tone: "info", title: "已清理归档产物" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "清理产物失败", detail: e.message }),
  })

  const deleteReminderMut = useMutation({
    mutationFn: (id: string) => api.ai.deleteReminder(instance, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-reminders", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({ tone: "info", title: "已移除定时提醒任务" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "移除提醒失败", detail: e.message }),
  })

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="p-4 space-y-3">
          <h3 className="text-sm font-semibold">高危与污染会话人工确认队列 (SHA-256 参数锁定)</h3>
          <div className="space-y-2">
            {(approvalsQuery.data ?? []).length === 0 ? (
              <div className="text-xs text-zinc-500 py-4 text-center">
                当前无待处理或历史审批记录
              </div>
            ) : (
              (approvalsQuery.data ?? []).map(a => (
                <div
                  key={a.id}
                  className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold">{a.capabilityId}</span>
                    <Badge
                      tone={
                        a.status === "pending"
                          ? "amber"
                          : a.status === "approved"
                            ? "emerald"
                            : "neutral"
                      }
                    >
                      {a.status}
                    </Badge>
                  </div>
                  <div className="text-zinc-500">
                    作用域: {a.scope} · 请求人: {a.requesterId} · 原因: {a.reason}
                  </div>
                  <div className="font-mono text-[11px] bg-zinc-100 dark:bg-zinc-800/80 p-1.5 rounded truncate">
                    参数: {a.argsJson}
                  </div>
                  {isAdmin && a.status === "pending" && (
                    <div className="flex items-center gap-2 pt-1">
                      <Button
                        size="xs"
                        variant="primary"
                        loading={
                          resolveMut.isPending &&
                          resolveMut.variables?.id === a.id &&
                          resolveMut.variables?.approve === true
                        }
                        disabled={resolveMut.isPending && resolveMut.variables?.id === a.id}
                        onClick={() => resolveMut.mutate({ id: a.id, approve: true })}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        批准执行
                      </Button>
                      <Button
                        size="xs"
                        variant="danger"
                        loading={
                          resolveMut.isPending &&
                          resolveMut.variables?.id === a.id &&
                          resolveMut.variables?.approve === false
                        }
                        disabled={resolveMut.isPending && resolveMut.variables?.id === a.id}
                        onClick={() => resolveMut.mutate({ id: a.id, approve: false })}
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        拒绝
                      </Button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </Card>

        <Card className="p-4 space-y-3">
          <h3 className="text-sm font-semibold">工具输出、捕获面板与卡片归档库 (ArtifactStore)</h3>
          <div className="space-y-2 max-h-96 overflow-y-auto">
            {(artifactsQuery.data ?? []).length === 0 ? (
              <div className="text-xs text-zinc-500 py-4 text-center">暂无落盘产物</div>
            ) : (
              (artifactsQuery.data ?? []).map(art => (
                <div
                  key={art.id}
                  className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2.5 text-xs flex items-center justify-between gap-2"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <FileArchive className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
                      <span className="font-mono font-medium truncate">{art.id}</span>
                      <Badge tone="neutral">{art.scope}</Badge>
                      <Badge tone="sky">{art.sizeBytes} B</Badge>
                    </div>
                    <div className="text-zinc-500 truncate">{art.summary}</div>
                  </div>
                  {isAdmin && (
                    <div className="flex items-center gap-1 shrink-0">
                      <a
                        href={api.ai.getArtifactContentUrl(instance, art.id)}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 h-7 px-2.5 rounded-md border border-zinc-300 dark:border-zinc-700 text-xs hover:bg-zinc-100 dark:hover:bg-zinc-800"
                      >
                        <Download className="w-3 h-3" />
                        沙箱查看
                      </a>
                      <Button
                        size="xs"
                        variant="ghost"
                        loading={
                          deleteArtifactMut.isPending && deleteArtifactMut.variables === art.id
                        }
                        onClick={() => deleteArtifactMut.mutate(art.id)}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                      </Button>
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </Card>
      </div>

      <Card className="p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Bell className="w-4 h-4 text-indigo-500" />
          <h3 className="text-sm font-semibold">
            持久化定时与周期提醒调度队列 ({(remindersQuery.data ?? []).length})
          </h3>
        </div>
        {(remindersQuery.data ?? []).length === 0 ? (
          <div className="text-xs text-zinc-500 py-3 text-center">当前无定时提醒任务</div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-64 overflow-y-auto">
            {(remindersQuery.data ?? []).map(rmd => (
              <div
                key={rmd.id}
                className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2.5 text-xs flex items-center justify-between gap-2"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-mono font-semibold">{rmd.id}</span>
                    <Badge tone="neutral">{rmd.scope}</Badge>
                    {rmd.recurrence && <Badge tone="sky">{rmd.recurrence}</Badge>}
                    {rmd.personaVoiced && <Badge tone="emerald">人格语气</Badge>}
                    <Badge
                      tone={
                        rmd.status === "pending"
                          ? "indigo"
                          : rmd.status === "fired"
                            ? "emerald"
                            : "neutral"
                      }
                    >
                      {rmd.status}
                    </Badge>
                    <span className="text-zinc-500">{new Date(rmd.fireAt).toLocaleString()}</span>
                  </div>
                  <div className="text-zinc-700 dark:text-zinc-300 truncate">{rmd.message}</div>
                </div>
                {isAdmin && (
                  <Button
                    size="xs"
                    variant="ghost"
                    loading={deleteReminderMut.isPending && deleteReminderMut.variables === rmd.id}
                    onClick={() => deleteReminderMut.mutate(rmd.id)}
                  >
                    <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  )
}

export default AiWorkspace
