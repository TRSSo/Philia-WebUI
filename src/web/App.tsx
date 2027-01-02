import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  Activity,
  Bell,
  Bot,
  Command,
  Download,
  FileSliders,
  KeyRound,
  LayoutDashboard,
  LogOut,
  Menu,
  MessageSquareCode,
  Moon,
  Network,
  Play,
  Plus,
  Puzzle,
  Radio,
  RotateCw,
  Settings,
  Square,
  Sun,
  Terminal,
  Trash2,
  Upload,
} from "lucide-react"
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react"
import type {
  AuthRole,
  ProjectKind,
  ProjectSummaryDto,
  WebUiSettingsDto,
  WorkspaceBackupBundleDto,
} from "../shared/types.js"
import { api, setOnUnauthorized } from "./api.js"

const AiWorkspace = lazy(() => import("./AiWorkspace.js"))
const CommandPalette = lazy(() =>
  import("./CommandPalette.js").then(m => ({ default: m.CommandPalette })),
)
const ConfigWorkspace = lazy(() =>
  import("./ConfigWorkspace.js").then(m => ({ default: m.ConfigWorkspace })),
)
const CreateProjectModal = lazy(() =>
  import("./CreateProjectModal.js").then(m => ({ default: m.CreateProjectModal })),
)
const LogConsole = lazy(() => import("./LogConsole.js").then(m => ({ default: m.LogConsole })))
const NoticeCenterOverlay = lazy(() =>
  import("./NoticeCenter.js").then(m => ({ default: m.NoticeCenterOverlay })),
)
const PacketSnifferDrawer = lazy(() =>
  import("./PacketSnifferDrawer.js").then(m => ({ default: m.PacketSnifferDrawer })),
)
const PluginManagerView = lazy(() =>
  import("./PluginManagerView.js").then(m => ({ default: m.PluginManagerView })),
)
const TopologyView = lazy(() =>
  import("./TopologyView.js").then(m => ({ default: m.TopologyView })),
)
const TtySandbox = lazy(() => import("./TtySandbox.js").then(m => ({ default: m.TtySandbox })))

import {
  Badge,
  Button,
  Card,
  Input,
  RuntimeBadge,
  StateBadge,
  SwitchToggle,
  ToastViewport,
} from "./ui.js"
import { type NavTab, toProjectKey, useUiStore } from "./ui-store.js"
import { realtimeWs } from "./ws.js"

const BASE_NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: "overview", label: "项目总览", icon: LayoutDashboard },
  { id: "config", label: "配置中心", icon: FileSliders },
  { id: "topology", label: "连接拓扑", icon: Network },
  { id: "logs", label: "实时日志", icon: Terminal },
  { id: "tty", label: "WebTTY 沙盒", icon: MessageSquareCode },
  { id: "plugins", label: "插件管理", icon: Puzzle },
]

const BASE_MOBILE_NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof LayoutDashboard }> = [
  { id: "overview", label: "概览", icon: LayoutDashboard },
  { id: "config", label: "配置", icon: FileSliders },
  { id: "topology", label: "拓扑", icon: Network },
  { id: "logs", label: "日志", icon: Terminal },
  { id: "tty", label: "终端", icon: MessageSquareCode },
  { id: "plugins", label: "插件", icon: Puzzle },
]

function formatRssMb(bytes?: number): string | null {
  if (typeof bytes !== "number" || bytes <= 0) return null
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function App() {
  const queryClient = useQueryClient()
  const authenticated = useUiStore(s => s.authenticated)
  const role = useUiStore(s => s.role)
  const isAdmin = role !== "viewer"
  const setAuthenticated = useUiStore(s => s.setAuthenticated)
  const theme = useUiStore(s => s.theme)
  const toggleTheme = useUiStore(s => s.toggleTheme)
  const activeTab = useUiStore(s => s.activeTab)
  const setActiveTab = useUiStore(s => s.setActiveTab)
  const wsConnected = useUiStore(s => s.wsConnected)
  const notices = useUiStore(s => s.notices)
  const noticeDrawerOpen = useUiStore(s => s.noticeDrawerOpen)
  const activeUrgentNoticeId = useUiStore(s => s.activeUrgentNoticeId)
  const setNoticeDrawerOpen = useUiStore(s => s.setNoticeDrawerOpen)
  const commandPaletteOpen = useUiStore(s => s.commandPaletteOpen)
  const setCommandPaletteOpen = useUiStore(s => s.setCommandPaletteOpen)
  const createModalOpen = useUiStore(s => s.createModalOpen)
  const openCreateModal = useUiStore(s => s.openCreateModal)
  const snifferProjectKey = useUiStore(s => s.snifferProjectKey)
  const mobileSidebarOpen = useUiStore(s => s.mobileSidebarOpen)
  const setMobileSidebarOpen = useUiStore(s => s.setMobileSidebarOpen)
  const setProjects = useUiStore(s => s.setProjects)
  const projects = useUiStore(s => s.projects)
  const showAiTab = useMemo(
    () =>
      activeTab === "ai" ||
      projects.some(
        p =>
          p.kind === "app" &&
          (Boolean(p.capabilities?.includes("ai")) || p.typeName.toLowerCase() === "philia-app-ai"),
      ),
    [activeTab, projects],
  )
  const navItems = useMemo(() => {
    if (!isAdmin) {
      return BASE_NAV_ITEMS.filter(
        item => item.id === "overview" || item.id === "topology" || item.id === "plugins",
      )
    }
    return showAiTab
      ? [...BASE_NAV_ITEMS, { id: "ai" as NavTab, label: "AI 工作台", icon: Bot }]
      : BASE_NAV_ITEMS
  }, [isAdmin, showAiTab])
  const mobileNavItems = useMemo(() => {
    if (!isAdmin) {
      return BASE_MOBILE_NAV_ITEMS.filter(
        item => item.id === "overview" || item.id === "topology" || item.id === "plugins",
      )
    }
    return showAiTab
      ? [...BASE_MOBILE_NAV_ITEMS, { id: "ai" as NavTab, label: "智能", icon: Bot }]
      : BASE_MOBILE_NAV_ITEMS
  }, [isAdmin, showAiTab])
  const pushToast = useUiStore(s => s.pushToast)
  const [tokenModalOpen, setTokenModalOpen] = useState(false)
  const [settingsModalOpen, setSettingsModalOpen] = useState(false)

  useEffect(() => {
    setOnUnauthorized(() => {
      realtimeWs.stop()
      setAuthenticated(false)
    })
    api
      .getSession()
      .then(res => setAuthenticated(res.authenticated, res.role))
      .catch(() => setAuthenticated(false))
    return () => setOnUnauthorized(null)
  }, [setAuthenticated])

  useEffect(() => {
    if (!authenticated) return
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        setCommandPaletteOpen(!useUiStore.getState().commandPaletteOpen)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [authenticated, setCommandPaletteOpen])

  useEffect(() => {
    if (authenticated) {
      realtimeWs.start(queryClient)
      api
        .getProjects()
        .then(list => setProjects(list))
        .catch(() => {})
    } else {
      realtimeWs.stop()
    }
    return () => realtimeWs.stop()
  }, [authenticated, queryClient, setProjects])

  const metaQuery = useQuery({
    queryKey: ["server-meta"],
    queryFn: () => api.getMeta(),
    enabled: Boolean(authenticated),
  })

  if (authenticated === null) {
    return (
      <div className="min-h-dvh flex items-center justify-center bg-zinc-50 dark:bg-zinc-950 text-zinc-500 text-sm">
        正在验证控制台会话...
      </div>
    )
  }

  if (!authenticated) {
    return (
      <>
        <LoginScreen onSuccess={loginRole => setAuthenticated(true, loginRole)} />
        <ToastViewport />
      </>
    )
  }

  return (
    <div className="min-h-dvh flex bg-zinc-100/70 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100">
      {mobileSidebarOpen && (
        <div
          onClick={() => setMobileSidebarOpen(false)}
          className="fixed inset-0 z-30 bg-black/50 lg:hidden"
        />
      )}

      <aside
        className={`fixed lg:static inset-y-0 left-0 z-40 w-64 shrink-0 border-r border-zinc-200 dark:border-zinc-800/90 bg-white dark:bg-zinc-950 flex flex-col justify-between transition-transform lg:translate-x-0 ${
          mobileSidebarOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="p-4 space-y-5">
          <div className="flex items-center justify-between px-1">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-xl bg-indigo-600 text-white flex items-center justify-center font-bold text-sm shadow-sm shadow-indigo-600/30">
                P
              </div>
              <div>
                <div className="text-sm font-bold tracking-tight">Philia WebUI</div>
                <div className="text-[11px] text-zinc-500">
                  {metaQuery.data?.backend === "philia-ts" ? "宿主联动模式" : "跨语言独立模式"}
                </div>
              </div>
            </div>
          </div>

          {isAdmin ? (
            <div className="grid grid-cols-2 gap-1.5">
              <Button size="sm" variant="primary" onClick={() => openCreateModal("impl")}>
                <Plus className="w-3.5 h-3.5" />
                新建 Impl
              </Button>
              <Button size="sm" variant="secondary" onClick={() => openCreateModal("app")}>
                <Plus className="w-3.5 h-3.5" />
                新建 App
              </Button>
            </div>
          ) : (
            <div className="px-2 py-1.5 rounded-lg bg-zinc-100 dark:bg-zinc-900 text-xs text-zinc-500 text-center">
              只读访客视图 (Viewer)
            </div>
          )}

          <nav className="space-y-1">
            {navItems.map(item => {
              const Icon = item.icon
              const active = activeTab === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm font-medium transition cursor-pointer ${
                    active
                      ? "bg-indigo-600 text-white shadow-xs"
                      : "text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-900 hover:text-zinc-900 dark:hover:text-zinc-100"
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="w-4 h-4" />
                    {item.label}
                  </span>
                </button>
              )
            })}
          </nav>
        </div>

        <div className="p-4 border-t border-zinc-200 dark:border-zinc-800/90 space-y-2 text-xs text-zinc-500">
          <div className="flex items-center justify-between">
            <span>实时总线</span>
            {wsConnected ? (
              <Badge tone="emerald">WS 在线</Badge>
            ) : (
              <Badge tone="amber">重连中...</Badge>
            )}
          </div>
          {metaQuery.data && (
            <div className="font-mono text-[11px] truncate" title={metaQuery.data.workspaceRoot}>
              {metaQuery.data.workspaceRoot}
            </div>
          )}
        </div>
      </aside>

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-20 h-14 border-b border-zinc-200 dark:border-zinc-800/90 bg-white/85 dark:bg-zinc-950/85 backdrop-blur-md px-4 lg:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              className="lg:hidden p-1.5 rounded-lg hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="text-sm font-semibold">
              {navItems.find(n => n.id === activeTab)?.label}
            </h1>
            {!isAdmin && <Badge tone="neutral">只读</Badge>}
          </div>

          <div className="flex items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => setCommandPaletteOpen(true)}>
              <Command className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">快捷指令</span>
              <kbd className="hidden sm:inline text-[10px] font-mono opacity-70">⌘K</kbd>
            </Button>

            {isAdmin && (
              <Button
                size="sm"
                variant={notices.length > 0 ? "warning" : "outline"}
                onClick={() => setNoticeDrawerOpen(true)}
              >
                <Bell className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">通知</span>
                {notices.length > 0 && (
                  <span className="px-1.5 py-0.2 rounded-full bg-amber-500 text-zinc-950 text-[11px] font-bold">
                    {notices.length}
                  </span>
                )}
              </Button>
            )}

            {isAdmin && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  title="WebUI 系统设置"
                  onClick={() => setSettingsModalOpen(true)}
                >
                  <Settings className="w-4 h-4" />
                </Button>

                <Button
                  size="sm"
                  variant="ghost"
                  title="访问密钥与只读分享密码"
                  onClick={() => setTokenModalOpen(true)}
                >
                  <KeyRound className="w-4 h-4" />
                </Button>
              </>
            )}

            <Button size="sm" variant="ghost" onClick={toggleTheme} title="切换主题">
              {theme === "dark" ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </Button>

            <Button
              size="sm"
              variant="ghost"
              title="退出登录"
              onClick={async () => {
                await api.logout().catch(() => {})
                realtimeWs.stop()
                setAuthenticated(false)
                pushToast({ tone: "info", title: "已安全退出当前会话" })
              }}
            >
              <LogOut className="w-4 h-4" />
            </Button>
          </div>
        </header>

        <main className="flex-1 p-4 pb-24 lg:p-6 lg:pb-6 max-w-[1440px] w-full mx-auto">
          {activeTab === "overview" ||
          (!isAdmin && activeTab !== "topology" && activeTab !== "plugins") ? (
            <OverviewDashboard />
          ) : (
            <Suspense
              fallback={
                <div className="p-8 text-center text-xs text-zinc-500">正在加载视图模块...</div>
              }
            >
              {isAdmin && activeTab === "config" && <ConfigWorkspace />}
              {activeTab === "topology" && <TopologyView />}
              {isAdmin && activeTab === "logs" && <LogConsole />}
              {isAdmin && activeTab === "tty" && <TtySandbox />}
              {activeTab === "plugins" && <PluginManagerView />}
              {isAdmin && activeTab === "ai" && <AiWorkspace />}
            </Suspense>
          )}
        </main>
      </div>

      {/* Mobile bottom thumb navigation bar */}
      <nav
        aria-label="移动端底部导航"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-zinc-200 dark:border-zinc-800 bg-white/95 dark:bg-zinc-950/95 backdrop-blur-md pb-[env(safe-area-inset-bottom)]"
      >
        <div className="flex items-stretch overflow-x-auto h-14 px-1">
          {mobileNavItems.map(item => {
            const Icon = item.icon
            const active = activeTab === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`min-w-[52px] flex-1 shrink-0 flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium transition cursor-pointer ${
                  active
                    ? "text-indigo-600 dark:text-indigo-400"
                    : "text-zinc-500 dark:text-zinc-400"
                }`}
              >
                <Icon className="w-4.5 h-4.5" />
                <span className="truncate max-w-full px-0.5">{item.label}</span>
              </button>
            )
          })}
        </div>
      </nav>

      {settingsModalOpen && <WebUiSettingsModal onClose={() => setSettingsModalOpen(false)} />}
      {tokenModalOpen && <RotateTokenModal onClose={() => setTokenModalOpen(false)} />}
      <Suspense fallback={null}>
        {createModalOpen && <CreateProjectModal />}
        {(noticeDrawerOpen || Boolean(activeUrgentNoticeId)) && <NoticeCenterOverlay />}
        {snifferProjectKey && <PacketSnifferDrawer />}
        {commandPaletteOpen && <CommandPalette />}
      </Suspense>
      <ToastViewport />
    </div>
  )
}

function WebUiSettingsModal({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient()
  const pushToast = useUiStore(s => s.pushToast)
  const settingsQuery = useQuery({
    queryKey: ["webui-settings"],
    queryFn: () => api.getSettings(),
  })

  const [form, setForm] = useState<WebUiSettingsDto>({
    trust_proxy: false,
    public_url: "",
    auto_restart: false,
    alert_webhook_url: "",
    plugin_registry_url: "",
    session_ttl_hours: 168,
  })

  useEffect(() => {
    if (settingsQuery.data) {
      setForm({
        trust_proxy: settingsQuery.data.trust_proxy,
        public_url: settingsQuery.data.public_url ?? "",
        auto_restart: settingsQuery.data.auto_restart,
        alert_webhook_url: settingsQuery.data.alert_webhook_url ?? "",
        plugin_registry_url: settingsQuery.data.plugin_registry_url ?? "",
        session_ttl_hours: settingsQuery.data.session_ttl_hours,
      })
    }
  }, [settingsQuery.data])

  const saveMutation = useMutation({
    mutationFn: () =>
      api.updateSettings({
        trust_proxy: form.trust_proxy,
        public_url: form.public_url?.trim() || undefined,
        auto_restart: form.auto_restart,
        alert_webhook_url: form.alert_webhook_url?.trim() || undefined,
        plugin_registry_url: form.plugin_registry_url?.trim() || undefined,
        session_ttl_hours: Number(form.session_ttl_hours) || 168,
      }),
    onSuccess: updated => {
      queryClient.setQueryData(["webui-settings"], updated)
      queryClient.invalidateQueries({ queryKey: ["plugin-market"] })
      pushToast({
        tone: "success",
        title: "WebUI 系统设置已保存并热生效",
        detail: "已原子写回 config.yml 并在内存中即时更新",
      })
      onClose()
    },
    onError: err => {
      pushToast({ tone: "error", title: "保存设置失败", detail: (err as Error).message })
    },
  })

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <Card className="w-full max-w-lg p-5 space-y-4 max-h-[90dvh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Settings className="w-4 h-4 text-indigo-500" />
            WebUI 系统设置
          </h2>
          <Button size="xs" variant="ghost" onClick={onClose}>
            关闭
          </Button>
        </div>

        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          修改后将原子写回 <code className="font-mono">config.yml</code>{" "}
          并立即在内存中热更新生效，无需重启服务。
        </p>

        <div className="space-y-3.5 text-xs">
          <div className="flex items-center justify-between gap-3 rounded-lg border border-zinc-200 dark:border-zinc-800 p-3">
            <div>
              <div className="font-medium text-sm">信任反向代理头 (trust_proxy)</div>
              <div className="text-zinc-500 mt-0.5">
                启用后信任 <code className="font-mono">x-forwarded-proto</code> 设置 Secure Cookie
              </div>
            </div>
            <SwitchToggle
              checked={form.trust_proxy}
              onCheckedChange={checked => setForm(prev => ({ ...prev, trust_proxy: checked }))}
            />
          </div>

          <div className="space-y-1.5">
            <label className="font-medium">公网访问地址 (public_url)</label>
            <Input
              placeholder="例如 https://panel.example.com（留空则不限制）"
              value={form.public_url ?? ""}
              onChange={e => setForm(prev => ({ ...prev, public_url: e.target.value }))}
            />
          </div>

          <div className="flex items-center justify-between gap-3 rounded-lg border border-zinc-200 dark:border-zinc-800 p-3">
            <div>
              <div className="font-medium text-sm">异常掉线自动拉起 (auto_restart)</div>
              <div className="text-zinc-500 mt-0.5">
                意外断开时指数退避重启，120s 内超过 5 次触发熔断保护
              </div>
            </div>
            <SwitchToggle
              checked={form.auto_restart}
              onCheckedChange={checked => setForm(prev => ({ ...prev, auto_restart: checked }))}
            />
          </div>

          <div className="space-y-1.5">
            <label className="font-medium">告警 Webhook 地址 (alert_webhook_url)</label>
            <Input
              placeholder="支持通用 JSON POST 或 Bark 推送地址"
              value={form.alert_webhook_url ?? ""}
              onChange={e => setForm(prev => ({ ...prev, alert_webhook_url: e.target.value }))}
            />
          </div>

          <div className="space-y-1.5">
            <label className="font-medium">远程插件市场索引 URL (plugin_registry_url)</label>
            <Input
              placeholder="可选，拉取远程 JSON 插件目录并与官方市场合并"
              value={form.plugin_registry_url ?? ""}
              onChange={e => setForm(prev => ({ ...prev, plugin_registry_url: e.target.value }))}
            />
          </div>

          <div className="space-y-1.5">
            <label className="font-medium">会话有效期（小时）(session_ttl_hours)</label>
            <Input
              type="number"
              min={1}
              step={1}
              value={String(form.session_ttl_hours)}
              onChange={e =>
                setForm(prev => ({
                  ...prev,
                  session_ttl_hours: Math.max(1, Math.floor(Number(e.target.value) || 1)),
                }))
              }
            />
          </div>
        </div>

        <div className="flex justify-end gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
          <Button size="sm" variant="outline" onClick={onClose}>
            取消
          </Button>
          <Button
            size="sm"
            variant="primary"
            loading={saveMutation.isPending}
            disabled={settingsQuery.isLoading}
            onClick={() => saveMutation.mutate()}
          >
            保存并生效
          </Button>
        </div>
      </Card>
    </div>
  )
}

function RotateTokenModal({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient()
  const pushToast = useUiStore(s => s.pushToast)
  const [customToken, setCustomToken] = useState("")
  const [rotatedToken, setRotatedToken] = useState<string | null>(null)
  const [customViewerToken, setCustomViewerToken] = useState("")
  const [updatedViewerToken, setUpdatedViewerToken] = useState<string | null>(null)

  const viewerStatusQuery = useQuery({
    queryKey: ["viewer-token-status"],
    queryFn: () => api.getViewerTokenStatus(),
  })

  const rotateMutation = useMutation({
    mutationFn: () => api.rotateToken(customToken.trim() || undefined),
    onSuccess: res => {
      setRotatedToken(res.token)
      setCustomToken("")
      pushToast({
        tone: "success",
        title: "管理员访问密钥已更新",
        detail: `已吊销 ${res.revokedSessions} 个旧会话，当前设备已自动续签`,
      })
    },
    onError: err => {
      pushToast({ tone: "error", title: "密钥轮换失败", detail: (err as Error).message })
    },
  })

  const saveViewerMutation = useMutation({
    mutationFn: () =>
      api.updateViewerToken({
        enabled: true,
        newToken: customViewerToken.trim() || undefined,
      }),
    onSuccess: res => {
      setUpdatedViewerToken(res.token ?? null)
      setCustomViewerToken("")
      queryClient.invalidateQueries({ queryKey: ["viewer-token-status"] })
      pushToast({
        tone: "success",
        title: "只读分享密码已生效",
        detail:
          res.revokedSessions > 0
            ? `已吊销 ${res.revokedSessions} 个旧访客会话，无需重启即可使用`
            : "他人使用该密码登录时仅可只读查看面板，无需重启",
      })
    },
    onError: err => {
      pushToast({ tone: "error", title: "设置只读密码失败", detail: (err as Error).message })
    },
  })

  const disableViewerMutation = useMutation({
    mutationFn: () => api.updateViewerToken({ enabled: false }),
    onSuccess: res => {
      setUpdatedViewerToken(null)
      setCustomViewerToken("")
      queryClient.invalidateQueries({ queryKey: ["viewer-token-status"] })
      pushToast({
        tone: "info",
        title: "已关闭只读分享密码",
        detail:
          res.revokedSessions > 0
            ? `已立即吊销 ${res.revokedSessions} 个在线访客会话`
            : "只读访客入口已关闭",
      })
    },
    onError: err => {
      pushToast({ tone: "error", title: "关闭只读密码失败", detail: (err as Error).message })
    },
  })

  const viewerEnabled = Boolean(viewerStatusQuery.data?.enabled)
  const viewerShareUrl =
    updatedViewerToken && typeof window !== "undefined"
      ? `${window.location.origin}/?token=${encodeURIComponent(updatedViewerToken)}`
      : null

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <Card className="w-full max-w-lg p-5 space-y-5 max-h-[90dvh] overflow-y-auto">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-indigo-500" />
            访问密钥与只读分享密码
          </h2>
          <Button size="xs" variant="ghost" onClick={onClose}>
            关闭
          </Button>
        </div>

        <div className="space-y-3">
          <div className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">
            1. 管理员登录密钥 (access_token)
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            拥有全部管理权限。填写自定义密钥时长度需不少于 8
            位，留空则自动生成高强度随机密钥；更新后其他设备会话将立即下线。
          </p>
          <div className="flex gap-2">
            <Input
              type="password"
              placeholder="自定义管理员新密码 (至少 8 位，留空随机生成)..."
              value={customToken}
              onChange={e => setCustomToken(e.target.value)}
            />
            <Button
              size="sm"
              variant="primary"
              className="shrink-0"
              loading={rotateMutation.isPending}
              onClick={() => rotateMutation.mutate()}
            >
              更新管理员密钥
            </Button>
          </div>
          {rotatedToken && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 space-y-1.5">
              <div className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
                新管理员密钥已生效（请妥善保存）：
              </div>
              <code className="block text-xs font-mono break-all select-all">{rotatedToken}</code>
            </div>
          )}
        </div>

        <div className="border-t border-zinc-200 dark:border-zinc-800 pt-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold text-zinc-700 dark:text-zinc-200">
              2. 状态面板只读分享密码 (viewer_token)
            </div>
            {viewerEnabled ? (
              <Badge tone="emerald">已开启</Badge>
            ) : (
              <Badge tone="neutral">未开启</Badge>
            )}
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            把面板分享给群管或朋友看在线状态时使用：对方登录后只能查看概览、连接拓扑与脱敏状态，无法修改配置、启停或删除任何项目，保存后立即生效无需重启。
          </p>
          <div className="flex flex-wrap sm:flex-nowrap gap-2">
            <Input
              type="password"
              placeholder="自定义只读密码 (至少 8 位，留空随机生成)..."
              value={customViewerToken}
              onChange={e => setCustomViewerToken(e.target.value)}
            />
            <Button
              size="sm"
              variant="secondary"
              className="shrink-0"
              loading={saveViewerMutation.isPending}
              onClick={() => saveViewerMutation.mutate()}
            >
              {viewerEnabled ? "更换只读密码" : "开启只读密码"}
            </Button>
            {viewerEnabled && (
              <Button
                size="sm"
                variant="outline"
                className="shrink-0 text-rose-600 dark:text-rose-400"
                loading={disableViewerMutation.isPending}
                onClick={() => disableViewerMutation.mutate()}
              >
                关闭分享
              </Button>
            )}
          </div>
          {updatedViewerToken && (
            <div className="rounded-lg border border-indigo-500/40 bg-indigo-500/10 p-3 space-y-2">
              <div className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
                新只读分享密码已生效（当前管理会话不受影响）：
              </div>
              <code className="block text-xs font-mono break-all select-all">
                {updatedViewerToken}
              </code>
              {viewerShareUrl && (
                <div className="pt-1 border-t border-indigo-500/20 space-y-1">
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    免输密码一键只读访问链接：
                  </div>
                  <code className="block text-[11px] font-mono break-all select-all">
                    {viewerShareUrl}
                  </code>
                </div>
              )}
            </div>
          )}
        </div>
      </Card>
    </div>
  )
}

function MetricsSparkline({ kind, name }: { kind: ProjectKind; name: string }) {
  const historyQuery = useQuery({
    queryKey: ["metrics-history", kind, name],
    queryFn: () => api.getProjectMetricsHistory(kind, name, "1h"),
    refetchInterval: 15_000,
  })
  const points = historyQuery.data ?? []
  if (points.length < 2) return null

  const w = 160
  const h = 28
  const rssValues = points.map(p => (p.rssBytes ?? 0) / (1024 * 1024))
  const mpsValues = points.map(p => p.mps ?? 0)
  const buildPath = (vals: number[]) => {
    const min = Math.min(...vals)
    const max = Math.max(...vals)
    const span = max - min || 1
    return vals
      .map((v, i) => {
        const x = (i / (vals.length - 1)) * w
        const y = h - 2 - ((v - min) / span) * (h - 4)
        return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`
      })
      .join(" ")
  }

  return (
    <div
      className="flex items-center gap-2 pt-1 text-[10px] text-zinc-400 font-mono"
      title={`近 1 小时采样 (${points.length} 点): 蓝=RSS, 绿=FPS`}
    >
      <svg
        width={w}
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        className="overflow-visible"
        role="img"
        aria-label={`近 1 小时采样 (${points.length} 点): 蓝=RSS, 绿=FPS`}
      >
        <title>{`近 1 小时采样 (${points.length} 点): 蓝=RSS, 绿=FPS`}</title>
        <path
          d={buildPath(rssValues)}
          fill="none"
          stroke="rgb(56 189 248)"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <path
          d={buildPath(mpsValues)}
          fill="none"
          stroke="rgb(52 211 153)"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
      <span>1h</span>
    </div>
  )
}

function OverviewDashboard() {
  const queryClient = useQueryClient()
  const projects = useUiStore(s => s.projects)
  const role = useUiStore(s => s.role)
  const isAdmin = role !== "viewer"
  const notices = useUiStore(s => s.notices)
  const selectProject = useUiStore(s => s.selectProject)
  const setSnifferProjectKey = useUiStore(s => s.setSnifferProjectKey)
  const openCreateModal = useUiStore(s => s.openCreateModal)
  const setNoticeDrawerOpen = useUiStore(s => s.setNoticeDrawerOpen)
  const pushToast = useUiStore(s => s.pushToast)
  const backupInputRef = useRef<HTMLInputElement | null>(null)

  const actionMutation = useMutation({
    mutationFn: async (opts: {
      op: "start" | "stop" | "restart" | "reset_crash_loop" | "delete"
      kind: ProjectKind
      name: string
    }) => {
      if (opts.op === "start") await api.startProject(opts.kind, opts.name)
      else if (opts.op === "stop") await api.stopProject(opts.kind, opts.name)
      else if (opts.op === "restart") await api.restartProject(opts.kind, opts.name)
      else if (opts.op === "reset_crash_loop") await api.resetCrashLoop(opts.kind, opts.name, true)
      else await api.deleteProject(opts.kind, opts.name)
      return opts
    },
    onSuccess: async opts => {
      const fresh = await api.getProjects()
      useUiStore.getState().setProjects(fresh)
      queryClient.invalidateQueries({ queryKey: ["topology"] })
      const titles = {
        start: "实例已启动",
        stop: "实例已停止",
        restart: "实例已完成重启",
        reset_crash_loop: "已重置熔断并尝试重启",
        delete: "实例已删除",
      }
      pushToast({ tone: "success", title: `${titles[opts.op]} (${opts.name})` })
    },
    onError: err => {
      pushToast({ tone: "error", title: "项目操作失败", detail: (err as Error).message })
    },
  })

  const handleExportBackup = async () => {
    try {
      const bundle = await api.exportWorkspaceBackup()
      const blob = new Blob([JSON.stringify(bundle, null, 2)], {
        type: "application/json;charset=utf-8",
      })
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = `philia-workspace-backup-${new Date().toISOString().slice(0, 10)}.json`
      a.click()
      URL.revokeObjectURL(url)
      pushToast({
        tone: "success",
        title: "已导出脱敏配置备份包",
        detail: `共包含 ${bundle.projects.length} 个实例配置`,
      })
    } catch (err) {
      pushToast({ tone: "error", title: "导出配置备份失败", detail: (err as Error).message })
    }
  }

  const handleImportBackupFile = async (file: File) => {
    try {
      const raw = await file.text()
      const bundle = JSON.parse(raw) as WorkspaceBackupBundleDto
      const res = await api.importWorkspaceBackup(bundle, true)
      const fresh = await api.getProjects()
      useUiStore.getState().setProjects(fresh)
      queryClient.invalidateQueries({ queryKey: ["topology"] })
      pushToast({
        tone: "success",
        title: "已导入并还原工作区配置",
        detail: `成功导入 ${res.imported.length} 个实例（既有敏感密钥已自动保留）`,
      })
    } catch (err) {
      pushToast({ tone: "error", title: "导入备份包失败", detail: (err as Error).message })
    }
  }

  const implList = projects.filter(p => p.kind === "impl")
  const appList = projects.filter(p => p.kind === "app")
  const runningProjects = projects.filter(
    p => p.state === "RUNNING_CLEAN" || p.state === "RUNNING_DIRTY",
  )
  const totalRss = runningProjects.reduce((acc, p) => acc + (p.metrics?.rssBytes ?? 0), 0)
  const totalMps = runningProjects.reduce((acc, p) => acc + (p.metrics?.mps ?? 0), 0)

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-xs text-zinc-500">
          集群总内存 RSS: <strong>{formatRssMb(totalRss) ?? "0.0 MB"}</strong> · 实时 RPC 吞吐:{" "}
          <strong>{totalMps.toFixed(1)} 帧/秒</strong>
        </div>
        {isAdmin && (
          <div className="flex items-center gap-2">
            <input
              ref={backupInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={e => {
                const f = e.target.files?.[0]
                if (f) handleImportBackupFile(f)
                e.target.value = ""
              }}
            />
            <Button size="xs" variant="outline" onClick={handleExportBackup}>
              <Download className="w-3.5 h-3.5" />
              导出脱敏备份
            </Button>
            <Button size="xs" variant="outline" onClick={() => backupInputRef.current?.click()}>
              <Upload className="w-3.5 h-3.5" />
              导入配置备份
            </Button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <Card className="p-4">
          <div className="text-xs text-zinc-500">运行中进程 / 总实例</div>
          <div className="text-2xl font-bold mt-1 flex items-baseline gap-1.5">
            <span className="text-emerald-500">{runningProjects.length}</span>
            <span className="text-sm font-normal text-zinc-400">/ {projects.length}</span>
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-zinc-500">Impl 实现端适配器</div>
          <div className="text-2xl font-bold mt-1">{implList.length}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-zinc-500">App 应用端插件实例</div>
          <div className="text-2xl font-bold mt-1">{appList.length}</div>
        </Card>
        <Card
          className={`p-4 cursor-pointer transition ${
            notices.length > 0 ? "border-amber-500/50 bg-amber-500/5" : ""
          }`}
        >
          <div
            onClick={() => setNoticeDrawerOpen(true)}
            className="flex items-center justify-between"
          >
            <div>
              <div className="text-xs text-zinc-500">待响应交互通知</div>
              <div className="text-2xl font-bold mt-1 text-amber-500">{notices.length}</div>
            </div>
            <Activity className="w-5 h-5 text-zinc-400" />
          </div>
        </Card>
      </div>

      <ProjectSectionGrid
        title="Impl 实现端实例（平台协议对接）"
        kind="impl"
        items={implList}
        busy={actionMutation.isPending}
        isAdmin={isAdmin}
        onCreate={() => openCreateModal("impl")}
        onSelectTab={(name, tab) => selectProject({ kind: "impl", instanceName: name }, tab)}
        onOpenSniffer={name => setSnifferProjectKey(toProjectKey("impl", name))}
        onAction={(op, name) => actionMutation.mutate({ op, kind: "impl", name })}
      />

      <ProjectSectionGrid
        title="App 应用端实例（功能插件与多协议桥接）"
        kind="app"
        items={appList}
        busy={actionMutation.isPending}
        isAdmin={isAdmin}
        onCreate={() => openCreateModal("app")}
        onSelectTab={(name, tab) => selectProject({ kind: "app", instanceName: name }, tab)}
        onOpenSniffer={name => setSnifferProjectKey(toProjectKey("app", name))}
        onAction={(op, name) => actionMutation.mutate({ op, kind: "app", name })}
      />
    </div>
  )
}

function ProjectSectionGrid({
  title,
  kind,
  items,
  busy,
  isAdmin,
  onCreate,
  onSelectTab,
  onOpenSniffer,
  onAction,
}: {
  title: string
  kind: ProjectKind
  items: ProjectSummaryDto[]
  busy: boolean
  isAdmin: boolean
  onCreate: () => void
  onSelectTab: (name: string, tab: NavTab) => void
  onOpenSniffer: (name: string) => void
  onAction: (op: "start" | "stop" | "restart" | "reset_crash_loop" | "delete", name: string) => void
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">{title}</h2>
        {isAdmin && (
          <Button size="xs" variant="secondary" onClick={onCreate}>
            <Plus className="w-3.5 h-3.5" />
            新建实例
          </Button>
        )}
      </div>

      {items.length === 0 ? (
        <Card className="p-8 text-center text-xs text-zinc-400">
          暂无实例，点击右上角「新建实例」通过可视化 Schema 向导快速初始化。
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {items.map(p => {
            const isRunning = p.state === "RUNNING_CLEAN" || p.state === "RUNNING_DIRTY"
            const rss = formatRssMb(p.metrics?.rssBytes)
            return (
              <Card key={p.instanceName} className="p-4 flex flex-col justify-between gap-4">
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-base font-semibold truncate">{p.instanceName}</div>
                      <div className="text-xs text-zinc-500 truncate">类型: {p.typeName}</div>
                    </div>
                    <StateBadge state={p.state} />
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <RuntimeBadge runtime={p.runtime} />
                    {p.rpcType && (
                      <Badge tone="neutral">
                        {p.rpcType} · {p.rpcRole}
                      </Badge>
                    )}
                    {p.noticeCount > 0 && <Badge tone="amber">{p.noticeCount} 条待办通知</Badge>}
                  </div>

                  {isRunning && p.metrics && (
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px] font-mono">
                        {rss && <Badge tone="sky">RSS {rss}</Badge>}
                        {p.metrics.cpuPercent !== undefined && (
                          <Badge tone="neutral">CPU {p.metrics.cpuPercent}%</Badge>
                        )}
                        <Badge tone="emerald">{p.metrics.mps ?? 0} fps</Badge>
                        <Badge tone="neutral">
                          事件 {p.metrics.inboundEvents} / API {p.metrics.apiCalls}
                        </Badge>
                      </div>
                      <MetricsSparkline kind={kind} name={p.instanceName} />
                    </div>
                  )}

                  {p.rpcTarget && (
                    <div className="text-[11px] font-mono text-zinc-400 truncate">
                      目标: {p.rpcTarget}
                    </div>
                  )}

                  {p.lastError && (
                    <div className="rounded-lg bg-rose-500/10 border border-rose-500/30 px-2.5 py-1.5 text-xs text-rose-500 break-words">
                      {p.lastError}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-zinc-200 dark:border-zinc-800">
                  <div className="flex items-center gap-1.5">
                    {isAdmin &&
                      (isRunning ? (
                        <>
                          <Button
                            size="xs"
                            variant="danger"
                            disabled={busy || Boolean(p.isSelf)}
                            title={
                              p.isSelf
                                ? "当前为承载本页面的 WebUI 自身进程，请在宿主终端停止"
                                : undefined
                            }
                            onClick={() => onAction("stop", p.instanceName)}
                          >
                            <Square className="w-3 h-3" />
                            停止
                          </Button>
                          <Button
                            size="xs"
                            variant={p.dirtyConfig ? "warning" : "secondary"}
                            disabled={busy || Boolean(p.isSelf)}
                            title={
                              p.isSelf
                                ? "当前为承载本页面的 WebUI 自身进程，请在宿主终端重启"
                                : undefined
                            }
                            onClick={() => onAction("restart", p.instanceName)}
                          >
                            <RotateCw className="w-3 h-3" />
                            重启
                          </Button>
                        </>
                      ) : p.state === "CRASH_LOOP" ? (
                        <Button
                          size="xs"
                          variant="warning"
                          disabled={busy || Boolean(p.isSelf)}
                          onClick={() => onAction("reset_crash_loop", p.instanceName)}
                        >
                          <RotateCw className="w-3 h-3" />
                          重置熔断并重启
                        </Button>
                      ) : (
                        <Button
                          size="xs"
                          variant="primary"
                          disabled={busy}
                          onClick={() => onAction("start", p.instanceName)}
                        >
                          <Play className="w-3 h-3" />
                          启动
                        </Button>
                      ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    {kind === "app" &&
                      (Boolean(p.capabilities?.includes("ai")) ||
                        p.typeName.toLowerCase() === "philia-app-ai") && (
                        <Button
                          size="xs"
                          variant="outline"
                          title="打开 AI 智能体工作台"
                          onClick={() => onSelectTab(p.instanceName, "ai")}
                        >
                          <Bot className="w-3 h-3" />
                          AI
                        </Button>
                      )}
                    {isRunning && (
                      <Button
                        size="xs"
                        variant="outline"
                        title="实时 RPC 抓包监控"
                        onClick={() => onOpenSniffer(p.instanceName)}
                      >
                        <Radio className="w-3 h-3 text-emerald-500" />
                        抓包
                      </Button>
                    )}
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => onSelectTab(p.instanceName, "config")}
                    >
                      配置
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => onSelectTab(p.instanceName, "logs")}
                    >
                      日志
                    </Button>
                    {isAdmin && (
                      <Button
                        size="xs"
                        variant="ghost"
                        disabled={busy || Boolean(p.isSelf)}
                        title={
                          p.isSelf ? "当前为承载本页面的 WebUI 自身进程，不可直接删除" : undefined
                        }
                        onClick={() => {
                          if (window.confirm(`确认删除项目 ${p.instanceName} 及其配置目录？`)) {
                            onAction("delete", p.instanceName)
                          }
                        }}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                      </Button>
                    )}
                  </div>
                </div>
              </Card>
            )
          })}
        </div>
      )}
    </section>
  )
}

function LoginScreen({ onSuccess }: { onSuccess: (role?: AuthRole) => void }) {
  const [token, setToken] = useState("")
  const pushToast = useUiStore(s => s.pushToast)

  const loginMutation = useMutation({
    mutationFn: () => api.login(token.trim()),
    onSuccess: res => {
      pushToast({ tone: "success", title: "认证通过，欢迎进入 Philia WebUI" })
      onSuccess(res.role)
    },
    onError: err => {
      pushToast({ tone: "error", title: "登录失败", detail: (err as Error).message })
    },
  })

  return (
    <div className="min-h-screen flex items-center justify-center bg-zinc-100 dark:bg-zinc-950 p-4">
      <Card className="w-full max-w-md p-6 space-y-5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-indigo-600 text-white flex items-center justify-center font-bold text-lg shadow-md shadow-indigo-600/30">
            P
          </div>
          <div>
            <h1 className="text-base font-bold">Philia WebUI 管理控制台</h1>
            <p className="text-xs text-zinc-500">基于 HttpOnly 会话与 CSPRNG 访问密钥保护</p>
          </div>
        </div>

        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900/60 p-3 text-xs text-zinc-600 dark:text-zinc-300 space-y-1">
          <div>如何获取访问密钥 (Access Token)：</div>
          <div>
            1. 直接点击终端运行 <code className="font-mono">node . webui</code> 或{" "}
            <code className="font-mono">philia-rs webui</code> 输出的免密登录链接；
          </div>
          <div>
            2. 或查看工作区 <code className="font-mono">Project/WebUI/config.yml</code> 中的{" "}
            <code className="font-mono">access_token</code> 字段。
          </div>
        </div>

        <form
          className="space-y-3"
          onSubmit={e => {
            e.preventDefault()
            if (token.trim()) loginMutation.mutate()
          }}
        >
          <div className="space-y-1.5">
            <label className="text-xs font-medium flex items-center gap-1.5">
              <KeyRound className="w-3.5 h-3.5 text-indigo-500" />
              访问密钥 (Access Token)
            </label>
            <Input
              type="password"
              placeholder="粘贴管理员密钥或只读分享密码..."
              value={token}
              onChange={e => setToken(e.target.value)}
            />
          </div>
          <Button
            type="submit"
            variant="primary"
            className="w-full"
            disabled={!token.trim()}
            loading={loginMutation.isPending}
          >
            验证并进入控制台
          </Button>
        </form>
      </Card>
    </div>
  )
}
