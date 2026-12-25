import { Search } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { Dialog } from "./ui.js"
import { useUiStore } from "./ui-store.js"

export function CommandPalette() {
  const open = useUiStore(s => s.commandPaletteOpen)
  const setOpen = useUiStore(s => s.setCommandPaletteOpen)
  const setActiveTab = useUiStore(s => s.setActiveTab)
  const selectProject = useUiStore(s => s.selectProject)
  const openCreateModal = useUiStore(s => s.openCreateModal)
  const toggleTheme = useUiStore(s => s.toggleTheme)
  const projects = useUiStore(s => s.projects)
  const [query, setQuery] = useState("")

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault()
        setOpen(!useUiStore.getState().commandPaletteOpen)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [setOpen])

  const actions = useMemo(() => {
    const base = [
      {
        id: "nav-overview",
        label: "前往：项目总览仪表盘",
        run: () => setActiveTab("overview"),
      },
      {
        id: "nav-config",
        label: "前往：同源 Schema + YAML 配置中心",
        run: () => setActiveTab("config"),
      },
      {
        id: "nav-topology",
        label: "前往：Impl ↔ App 双向连接拓扑图",
        run: () => setActiveTab("topology"),
      },
      {
        id: "nav-logs",
        label: "前往：实时日志与 .log.zst 归档终端",
        run: () => setActiveTab("logs"),
      },
      {
        id: "nav-tty",
        label: "前往：WebTTY 聊天调试沙盒",
        run: () => setActiveTab("tty"),
      },
      {
        id: "nav-plugins",
        label: "前往：TS / Rust 插件工作区管理",
        run: () => setActiveTab("plugins"),
      },
      {
        id: "new-impl",
        label: "操作：新建 Impl 实现端项目实例",
        run: () => openCreateModal("impl"),
      },
      {
        id: "new-app",
        label: "操作：新建 App 应用端项目实例",
        run: () => openCreateModal("app"),
      },
      {
        id: "toggle-theme",
        label: "外观：切换深色 / 浅色主题",
        run: () => toggleTheme(),
      },
      ...projects.map(p => ({
        id: `proj-cfg-${p.kind}-${p.instanceName}`,
        label: `编辑配置：[${p.kind === "impl" ? "Impl" : "App"}] ${p.instanceName} (${p.typeName})`,
        run: () => selectProject({ kind: p.kind, instanceName: p.instanceName }, "config"),
      })),
      ...projects.map(p => ({
        id: `proj-log-${p.kind}-${p.instanceName}`,
        label: `查看日志：[${p.kind === "impl" ? "Impl" : "App"}] ${p.instanceName}`,
        run: () => selectProject({ kind: p.kind, instanceName: p.instanceName }, "logs"),
      })),
    ]
    const kw = query.trim().toLowerCase()
    return kw ? base.filter(a => a.label.toLowerCase().includes(kw)) : base
  }, [query, projects, openCreateModal, selectProject, setActiveTab, toggleTheme])

  return (
    <Dialog.Root
      open={open}
      onOpenChange={v => {
        setOpen(v)
        if (!v) setQuery("")
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/55 backdrop-blur-xs" />
        <Dialog.Popup className="fixed left-1/2 top-[16vh] z-50 w-[92vw] max-w-lg -translate-x-1/2 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shadow-2xl overflow-hidden">
          <div className="flex items-center gap-2.5 px-4 py-3 border-b border-zinc-200 dark:border-zinc-800">
            <Search className="w-4 h-4 text-zinc-400 shrink-0" />
            <input
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="搜索项目、视图切换或快捷指令..."
              className="w-full bg-transparent text-sm focus:outline-none"
            />
          </div>
          <div className="max-h-80 overflow-y-auto p-2 space-y-0.5">
            {actions.map(item => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  item.run()
                  setOpen(false)
                  setQuery("")
                }}
                className="w-full text-left px-3 py-2 rounded-lg text-xs font-medium hover:bg-indigo-600 hover:text-white transition cursor-pointer"
              >
                {item.label}
              </button>
            ))}
            {actions.length === 0 && (
              <div className="py-8 text-center text-xs text-zinc-400">未匹配到相关操作</div>
            )}
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
