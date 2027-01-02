import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertTriangle,
  CheckCircle2,
  DownloadCloud,
  GitBranch,
  Hammer,
  Layers,
  PackagePlus,
  Plus,
  Puzzle,
  RefreshCw,
  RotateCcw,
  SearchCheck,
  Trash2,
  X,
} from "lucide-react"
import { useEffect, useState } from "react"
import type { ProjectKind } from "../shared/types.js"
import { api } from "./api.js"
import { Badge, Button, Card, Dialog, Input, RuntimeBadge, SwitchToggle } from "./ui.js"
import { useUiStore } from "./ui-store.js"

export function PluginManagerView() {
  const queryClient = useQueryClient()
  const projects = useUiStore(s => s.projects)
  const role = useUiStore(s => s.role)
  const isAdmin = role !== "viewer"
  const openCreateModal = useUiStore(s => s.openCreateModal)
  const pushToast = useUiStore(s => s.pushToast)

  const [newName, setNewName] = useState("")
  const [newRuntime, setNewRuntime] = useState<"typescript" | "rust">("typescript")
  const [customGitUrl, setCustomGitUrl] = useState("")
  const [customGitBranch, setCustomGitBranch] = useState("")
  const [marketRuntime, setMarketRuntime] = useState<"all" | "typescript" | "rust">("all")
  const [marketKind, setMarketKind] = useState<"all" | ProjectKind>("all")
  const [marketQueryText, setMarketQueryText] = useState("")
  const [debouncedMarketQ, setDebouncedMarketQ] = useState("")
  const [installingId, setInstallingId] = useState<string | null>(null)
  const [updatingPlugin, setUpdatingPlugin] = useState<string | null>(null)
  const [buildingPlugin, setBuildingPlugin] = useState<string | null>(null)
  const [uninstallingPlugin, setUninstallingPlugin] = useState<string | null>(null)
  const [checkingPlugin, setCheckingPlugin] = useState<string | null>(null)
  const [confirmUninstall, setConfirmUninstall] = useState<{
    name: string
    forceRequired?: boolean
    detail?: string
  } | null>(null)
  const [updateStatusMap, setUpdateStatusMap] = useState<
    Record<string, { updateAvailable: boolean; remoteCommit?: string; dirty: boolean }>
  >({})

  useEffect(() => {
    const t = setTimeout(() => setDebouncedMarketQ(marketQueryText.trim()), 220)
    return () => clearTimeout(t)
  }, [marketQueryText])

  const runningApps = projects.filter(
    p => p.kind === "app" && (p.state === "RUNNING_CLEAN" || p.state === "RUNNING_DIRTY"),
  )
  const [selectedRunningApp, setSelectedRunningApp] = useState<string>("")

  useEffect(() => {
    if (!selectedRunningApp && runningApps[0]) {
      setSelectedRunningApp(runningApps[0].instanceName)
    } else if (
      selectedRunningApp &&
      !runningApps.some(a => a.instanceName === selectedRunningApp)
    ) {
      setSelectedRunningApp(runningApps[0]?.instanceName ?? "")
    }
  }, [runningApps, selectedRunningApp])

  const pluginsQuery = useQuery({
    queryKey: ["plugins"],
    queryFn: () => api.getPlugins(),
  })

  const marketQuery = useQuery({
    queryKey: ["plugin-market", marketRuntime, marketKind, debouncedMarketQ],
    queryFn: () =>
      api.getPluginMarketWithMeta({
        runtime: marketRuntime,
        kind: marketKind,
        q: debouncedMarketQ,
      }),
    enabled: isAdmin,
    retry: false,
  })

  const subPluginsQuery = useQuery({
    queryKey: ["subplugins", selectedRunningApp],
    queryFn: () => api.getProjectSubPlugins("app", selectedRunningApp),
    enabled: isAdmin && Boolean(selectedRunningApp),
    retry: false,
  })

  const installGitMutation = useMutation({
    mutationFn: (payload: { repoUrl: string; branch?: string; cardId?: string }) =>
      api.installGitPlugin({
        repoUrl: payload.repoUrl,
        ...(payload.branch ? { branch: payload.branch } : {}),
      }),
    onMutate: payload => {
      setInstallingId(payload.cardId ?? "__custom__")
    },
    onSettled: () => {
      setInstallingId(null)
    },
    onSuccess: res => {
      queryClient.setQueryData(["plugins"], res.plugins)
      queryClient.invalidateQueries({ queryKey: ["plugin-market"] })
      queryClient.invalidateQueries({ queryKey: ["templates"] })
      setCustomGitUrl("")
      setCustomGitBranch("")
      pushToast({
        tone: "success",
        title: `已从 Git 安装插件 ${res.pluginName}`,
        detail: `检出分支: ${res.branch}`,
      })
    },
    onError: err => {
      pushToast({ tone: "error", title: "Git 安装插件失败", detail: (err as Error).message })
    },
  })

  const checkUpdateMutation = useMutation({
    mutationFn: (name: string) => api.checkPluginUpdate(name),
    onMutate: name => setCheckingPlugin(name),
    onSettled: () => setCheckingPlugin(null),
    onSuccess: (res, name) => {
      setUpdateStatusMap(prev => ({
        ...prev,
        [name]: {
          updateAvailable: res.updateAvailable,
          remoteCommit: res.remoteCommit,
          dirty: res.dirty,
        },
      }))
      pushToast({
        tone: res.updateAvailable ? "info" : "success",
        title: res.updateAvailable
          ? `插件 ${name} 有可用更新 (${res.remoteCommit})`
          : `插件 ${name} 已是最新提交`,
        detail: res.dirty ? "检测到工作区存在未提交的本地修改，可使用重置更新覆盖" : undefined,
      })
    },
    onError: err => {
      pushToast({ tone: "error", title: "检查更新失败", detail: (err as Error).message })
    },
  })

  const updateGitMutation = useMutation({
    mutationFn: (payload: { name: string; resetToRemote?: boolean; build?: boolean }) =>
      api.updateGitPlugin(payload.name, {
        resetToRemote: payload.resetToRemote,
        build: payload.build,
      }),
    onMutate: payload => setUpdatingPlugin(payload.name),
    onSettled: () => setUpdatingPlugin(null),
    onSuccess: (res, payload) => {
      queryClient.setQueryData(["plugins"], res.plugins)
      queryClient.invalidateQueries({ queryKey: ["templates"] })
      setUpdateStatusMap(prev => {
        const next = { ...prev }
        delete next[payload.name]
        return next
      })
      pushToast({
        tone: "success",
        title: `插件 ${payload.name} 已更新`,
        detail: res.commit
          ? `${res.branch ?? "HEAD"} @ ${res.commit}${res.resetPerformed ? " (已重置到远端)" : ""}${res.built ? " · 已自动编译" : ""}`
          : undefined,
      })
    },
    onError: err => {
      pushToast({ tone: "error", title: "更新 Git 插件失败", detail: (err as Error).message })
    },
  })

  const uninstallMutation = useMutation({
    mutationFn: (payload: { name: string; force?: boolean }) =>
      api.uninstallPlugin(payload.name, payload.force),
    onMutate: payload => setUninstallingPlugin(payload.name),
    onSettled: () => setUninstallingPlugin(null),
    onSuccess: (res, payload) => {
      setConfirmUninstall(null)
      queryClient.setQueryData(["plugins"], res.plugins)
      queryClient.invalidateQueries({ queryKey: ["plugin-market"] })
      queryClient.invalidateQueries({ queryKey: ["templates"] })
      pushToast({
        tone: "success",
        title: `已卸载插件 ${payload.name}`,
      })
    },
    onError: (err, payload) => {
      const msg = (err as Error).message
      if (!payload.force && msg.includes("force: true")) {
        setConfirmUninstall({
          name: payload.name,
          forceRequired: true,
          detail: msg,
        })
        return
      }
      setConfirmUninstall(null)
      pushToast({ tone: "error", title: "卸载插件失败", detail: msg })
    },
  })

  const toggleSubPluginMutation = useMutation({
    mutationFn: (payload: { id: string; enabled: boolean }) =>
      api.toggleProjectSubPlugin("app", selectedRunningApp, payload),
    onSuccess: list => {
      queryClient.setQueryData(["subplugins", selectedRunningApp], list)
      pushToast({ tone: "success", title: "子插件启用状态已即时生效" })
    },
    onError: err => {
      pushToast({ tone: "error", title: "切换子插件状态失败", detail: (err as Error).message })
    },
  })

  const reloadSubPluginsMutation = useMutation({
    mutationFn: () => api.reloadProjectSubPlugins("app", selectedRunningApp),
    onSuccess: list => {
      queryClient.setQueryData(["subplugins", selectedRunningApp], list)
      pushToast({
        tone: "success",
        title: "已完成子插件热重载",
        detail: `当前共挂载 ${list.length} 个子插件模块`,
      })
    },
    onError: err => {
      pushToast({ tone: "error", title: "子插件热重载失败", detail: (err as Error).message })
    },
  })

  const scaffoldMutation = useMutation({
    mutationFn: async () => {
      const createdName = newName.trim()
      const list = await api.scaffoldPlugin(createdName, newRuntime)
      return { list, createdName }
    },
    onSuccess: ({ list, createdName }) => {
      queryClient.setQueryData(["plugins"], list)
      queryClient.invalidateQueries({ queryKey: ["templates"] })
      setNewName("")
      pushToast({
        tone: "success",
        title: "已生成插件工程脚手架",
        detail: `目录 plugin/${createdName} 已就绪`,
      })
    },
    onError: err => {
      pushToast({
        tone: "error",
        title: "生成插件脚手架失败",
        detail: (err as Error).message,
      })
    },
  })

  const buildMutation = useMutation({
    mutationFn: (name: string) => api.buildPlugin(name),
    onMutate: name => setBuildingPlugin(name),
    onSettled: () => setBuildingPlugin(null),
    onSuccess: list => {
      queryClient.setQueryData(["plugins"], list)
      queryClient.invalidateQueries({ queryKey: ["templates"] })
      pushToast({ tone: "success", title: "插件编译构建完成" })
    },
    onError: err => {
      pushToast({ tone: "error", title: "插件构建失败", detail: (err as Error).message })
    },
  })

  const plugins = pluginsQuery.data ?? []
  const catalog = marketQuery.data?.catalog ?? []
  const remoteRegistryWarning = marketQuery.data?.remoteRegistryWarning
  const subPlugins = subPluginsQuery.data ?? []

  return (
    <div className="space-y-5">
      {/* 1. Official Git Plugin Market & Custom HTTPS Git Installer */}
      <Card className="p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <DownloadCloud className="w-4 h-4 text-indigo-500" />
              官方原生插件市场与 Git 仓库一键安装
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              自动探测预编译 <code className="font-mono">lib</code>{" "}
              分支（免本地编译开箱即用），支持按端类型与运行时筛选及任意 HTTPS Git 插件源克隆。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <div className="flex items-center rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 p-0.5 text-xs">
              {(["all", "impl", "app"] as const).map(kd => (
                <button
                  key={kd}
                  type="button"
                  onClick={() => setMarketKind(kd)}
                  className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer ${
                    marketKind === kd
                      ? "bg-indigo-600 text-white"
                      : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
                  }`}
                >
                  {kd === "all" ? "全部端" : kd === "impl" ? "Impl" : "App"}
                </button>
              ))}
            </div>
            <div className="flex items-center rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 p-0.5 text-xs">
              {(["all", "typescript", "rust"] as const).map(rt => (
                <button
                  key={rt}
                  type="button"
                  onClick={() => setMarketRuntime(rt)}
                  className={`px-2.5 py-1 rounded-md font-medium transition cursor-pointer ${
                    marketRuntime === rt
                      ? "bg-indigo-600 text-white"
                      : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-zinc-100"
                  }`}
                >
                  {rt === "all" ? "全部语言" : rt === "typescript" ? "TS" : "Rust"}
                </button>
              ))}
            </div>
            <div className="w-full sm:w-48">
              <Input
                placeholder="筛选插件名称/描述..."
                value={marketQueryText}
                onChange={e => setMarketQueryText(e.target.value)}
              />
            </div>
          </div>
        </div>

        {remoteRegistryWarning && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span className="break-words">{remoteRegistryWarning}</span>
          </div>
        )}

        {marketQuery.isLoading ? (
          <div className="py-8 text-center text-xs text-zinc-500">正在加载官方插件目录...</div>
        ) : marketQuery.isError ? (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/5 p-4 text-xs text-rose-500">
            加载插件市场失败: {(marketQuery.error as Error)?.message ?? "未知错误"}
          </div>
        ) : catalog.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-800 p-6 text-center text-xs text-zinc-400">
            未匹配到符合筛选条件的插件条目
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
            {catalog.map(item => (
              <div
                key={item.id}
                className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/50 p-3.5 flex flex-col justify-between gap-3"
              >
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-sm font-semibold break-all">{item.name}</div>
                    <RuntimeBadge runtime={item.runtime} />
                  </div>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">{item.description}</p>
                </div>
                <div className="flex items-center justify-between gap-2 pt-2 border-t border-zinc-200/80 dark:border-zinc-800/80">
                  <div className="flex gap-1">
                    {item.kinds.map(k => (
                      <Badge key={k} tone="indigo">
                        {k === "impl" ? "Impl" : "App"}
                      </Badge>
                    ))}
                  </div>
                  {item.installed ? (
                    <Badge tone="emerald">
                      <CheckCircle2 className="w-3 h-3" />
                      已安装
                    </Badge>
                  ) : isAdmin ? (
                    <Button
                      size="xs"
                      variant="primary"
                      loading={installingId === item.id}
                      disabled={installingId !== null && installingId !== item.id}
                      onClick={() =>
                        installGitMutation.mutate({ repoUrl: item.repoUrl, cardId: item.id })
                      }
                    >
                      <DownloadCloud className="w-3.5 h-3.5" />
                      一键安装
                    </Button>
                  ) : (
                    <Badge tone="neutral">未安装</Badge>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {isAdmin && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
            <div className="flex-1 min-w-[220px]">
              <Input
                placeholder="输入第三方 HTTPS Git 插件仓库地址 (如 https://github.com/org/philia-plugin.git)..."
                value={customGitUrl}
                onChange={e => setCustomGitUrl(e.target.value)}
              />
            </div>
            <div className="w-full sm:w-44">
              <Input
                placeholder="指定分支 (默认自动探测 lib)"
                value={customGitBranch}
                onChange={e => setCustomGitBranch(e.target.value)}
              />
            </div>
            <Button
              size="md"
              variant="secondary"
              disabled={
                !customGitUrl.trim() || (installingId !== null && installingId !== "__custom__")
              }
              loading={installingId === "__custom__"}
              onClick={() =>
                installGitMutation.mutate({
                  repoUrl: customGitUrl.trim(),
                  cardId: "__custom__",
                  ...(customGitBranch.trim() ? { branch: customGitBranch.trim() } : {}),
                })
              }
            >
              <DownloadCloud className="w-4 h-4" />
              克隆安装
            </Button>
          </div>
        )}
      </Card>

      {/* 2. Running App Sub-Plugin Inspector (Toggle & Hot-Reload) */}
      <Card className="p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <Layers className="w-4 h-4 text-emerald-500" />
              运行中应用实例 · 子插件开关与零停机热重载
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              实时透视正在运行的 TS / Rust
              应用实例内部挂载的所有子插件（命令、事件钩子、中间件与定时任务），支持动态启停与 ESM
              缓存穿透热重载。
            </p>
          </div>

          {runningApps.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={selectedRunningApp}
                onChange={e => setSelectedRunningApp(e.target.value)}
                className="h-8 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs font-medium"
              >
                {runningApps.map(a => (
                  <option key={a.instanceName} value={a.instanceName}>
                    App/{a.instanceName} ({a.typeName})
                  </option>
                ))}
              </select>
              {isAdmin && (
                <Button
                  size="xs"
                  variant="outline"
                  loading={reloadSubPluginsMutation.isPending}
                  onClick={() => reloadSubPluginsMutation.mutate()}
                >
                  <RefreshCw className="w-3 h-3" />
                  热重载子插件
                </Button>
              )}
            </div>
          )}
        </div>

        {runningApps.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-800 p-5 text-center text-xs text-zinc-400">
            当前暂无处于运行中的 App 应用实例。启动任意基于 PluginManager
            的应用实例后即可在此动态开关或热重载子插件。
          </div>
        ) : subPluginsQuery.isError ? (
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-4 text-xs text-zinc-500">
            当前实例 ({selectedRunningApp}) 为纯协议桥接器或未挂载子插件管理器。
          </div>
        ) : subPlugins.length === 0 ? (
          <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-4 text-xs text-zinc-500">
            该应用实例当前未注册任何子插件模块。
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {subPlugins.map(sp => (
              <div
                key={sp.id}
                className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/50 p-3 flex items-start justify-between gap-3"
              >
                <div className="space-y-1.5 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold truncate">{sp.name}</span>
                    <Badge tone="neutral">优先级 {sp.priority}</Badge>
                    {sp.hotReloadable && <Badge tone="sky">支持热重载</Badge>}
                  </div>
                  {sp.desc && <div className="text-xs text-zinc-500">{sp.desc}</div>}
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    <Badge tone="indigo">命令 {sp.commands.length}</Badge>
                    <Badge tone="neutral">事件钩子 {sp.eventCount}</Badge>
                    <Badge tone="neutral">中间件 {sp.middlewareCount}</Badge>
                    {sp.scheduleCount > 0 && <Badge tone="amber">定时 {sp.scheduleCount}</Badge>}
                  </div>
                </div>
                <SwitchToggle
                  checked={sp.enabled}
                  disabled={!isAdmin || toggleSubPluginMutation.isPending}
                  onCheckedChange={enabled =>
                    toggleSubPluginMutation.mutate({ id: sp.id, enabled })
                  }
                />
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* 3. Scaffold Generator (Admin Only) & Installed Workspace Plugins */}
      {isAdmin && (
        <Card className="p-4 flex flex-wrap items-end justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold flex items-center gap-2">
              <PackagePlus className="w-4 h-4 text-indigo-500" />
              生成新插件脚手架 (TypeScript / Rust)
            </h2>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              在 <code className="font-mono">plugin/&lt;名称&gt;</code> 下初始化带完整{" "}
              <code className="font-mono">philia.yml</code> 与 Draft 2020-12 配置 Schema
              的插件模板。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            <div className="w-full sm:w-52">
              <Input
                placeholder="插件目录名称 (如 Echo-App)"
                value={newName}
                onChange={e => setNewName(e.target.value)}
              />
            </div>
            <select
              value={newRuntime}
              onChange={e => setNewRuntime(e.target.value as "typescript" | "rust")}
              className="h-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-medium"
            >
              <option value="typescript">TypeScript (Philia-App-Template)</option>
              <option value="rust">Rust (philia-rs-app-template)</option>
            </select>
            <Button
              size="md"
              variant="primary"
              disabled={!newName.trim()}
              loading={scaffoldMutation.isPending}
              onClick={() => scaffoldMutation.mutate()}
            >
              <Plus className="w-4 h-4" />
              创建脚手架
            </Button>
          </div>
        </Card>
      )}

      {plugins.length === 0 ? (
        <Card className="p-10 text-center space-y-2">
          <Puzzle className="w-8 h-8 text-zinc-400 mx-auto" />
          <div className="text-sm font-medium">plugin/ 目录下暂未发现外部插件仓库</div>
          <p className="text-xs text-zinc-500">
            可通过上方插件市场一键安装，或使用脚手架快速初始化新插件。
          </p>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {plugins.map(plugin => {
            const updateInfo = updateStatusMap[plugin.name]
            const isUpdating = updatingPlugin === plugin.name
            const isBuilding = buildingPlugin === plugin.name
            const isUninstalling = uninstallingPlugin === plugin.name
            const isChecking = checkingPlugin === plugin.name
            const isBusy = isChecking || isUpdating || isBuilding || isUninstalling
            return (
              <Card key={plugin.name} className="p-4 flex flex-col justify-between gap-4">
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-semibold">{plugin.name}</div>
                      <div className="text-[11px] font-mono text-zinc-400">
                        {plugin.sourceDir}/{plugin.name}
                      </div>
                    </div>
                    <RuntimeBadge runtime={plugin.runtime} />
                  </div>

                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    {plugin.description || "Philia 模块化插件包"}
                  </p>

                  <div className="flex flex-wrap gap-1.5">
                    {plugin.kinds.map(k => (
                      <Badge key={k} tone="indigo">
                        支持 {k === "impl" ? "Impl 实现端" : "App 应用端"}
                      </Badge>
                    ))}
                    {plugin.built ? (
                      <Badge tone="emerald">构建产物就绪</Badge>
                    ) : (
                      <Badge tone="amber">尚未编译</Badge>
                    )}
                    {plugin.gitBranch && (
                      <Badge tone="neutral">
                        <GitBranch className="w-3 h-3" />
                        {plugin.gitBranch}
                        {plugin.gitCommit ? `@${plugin.gitCommit}` : ""}
                      </Badge>
                    )}
                    {updateInfo?.updateAvailable && (
                      <Badge tone="amber">有可用更新 ({updateInfo.remoteCommit})</Badge>
                    )}
                    {updateInfo?.dirty && <Badge tone="rose">本地已修改</Badge>}
                  </div>
                </div>

                {isAdmin && (
                  <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                    {plugin.gitRemoteUrl && (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={isChecking}
                          disabled={isBusy && !isChecking}
                          onClick={() => checkUpdateMutation.mutate(plugin.name)}
                        >
                          <SearchCheck className="w-3.5 h-3.5" />
                          检查更新
                        </Button>
                        {updateInfo?.dirty ? (
                          <Button
                            size="sm"
                            variant="warning"
                            loading={isUpdating}
                            disabled={isBusy && !isUpdating}
                            onClick={() =>
                              updateGitMutation.mutate({
                                name: plugin.name,
                                resetToRemote: true,
                                build: plugin.gitBranch !== "lib",
                              })
                            }
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            重置并更新
                          </Button>
                        ) : (
                          <Button
                            size="sm"
                            variant={updateInfo?.updateAvailable ? "warning" : "outline"}
                            loading={isUpdating}
                            disabled={isBusy && !isUpdating}
                            onClick={() =>
                              updateGitMutation.mutate({
                                name: plugin.name,
                                build: !plugin.built && plugin.gitBranch !== "lib",
                              })
                            }
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            拉取更新
                          </Button>
                        )}
                      </>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      loading={isBuilding}
                      disabled={isBusy && !isBuilding}
                      onClick={() => buildMutation.mutate(plugin.name)}
                    >
                      <Hammer className="w-3.5 h-3.5" />
                      编译构建
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      loading={isUninstalling}
                      disabled={isBusy && !isUninstalling}
                      title="卸载插件"
                      onClick={() => setConfirmUninstall({ name: plugin.name })}
                    >
                      <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={isBusy}
                      onClick={() => openCreateModal(plugin.kinds[0] ?? "app", plugin.name)}
                    >
                      <Plus className="w-3.5 h-3.5" />
                      新建实例
                    </Button>
                  </div>
                )}
              </Card>
            )
          })}
        </div>
      )}

      {/* Uninstall & Force-Uninstall Confirmation Dialog */}
      <Dialog.Root
        open={Boolean(confirmUninstall)}
        onOpenChange={open => {
          if (!open && !uninstallMutation.isPending) setConfirmUninstall(null)
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/60 backdrop-blur-xs" />
          <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[92vw] max-w-md max-h-[90dvh] overflow-y-auto -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <Dialog.Title className="text-base font-semibold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-500" />
                {confirmUninstall?.forceRequired ? "插件存在引用关系" : "确认卸载插件"}
              </Dialog.Title>
              <Dialog.Close className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer">
                <X className="w-4 h-4" />
              </Dialog.Close>
            </div>
            <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed break-words">
              {confirmUninstall?.forceRequired
                ? confirmUninstall.detail
                : `确认卸载插件 ${confirmUninstall?.name ?? ""} 并彻底删除其工作区目录吗？此操作不可撤销。`}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                size="sm"
                variant="outline"
                disabled={uninstallMutation.isPending}
                onClick={() => setConfirmUninstall(null)}
              >
                取消
              </Button>
              <Button
                size="sm"
                variant="danger"
                loading={uninstallMutation.isPending}
                onClick={() => {
                  if (!confirmUninstall) return
                  uninstallMutation.mutate({
                    name: confirmUninstall.name,
                    force: Boolean(confirmUninstall.forceRequired),
                  })
                }}
              >
                {confirmUninstall?.forceRequired ? "强制卸载" : "确认卸载"}
              </Button>
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  )
}
