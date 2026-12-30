import { useQuery } from "@tanstack/react-query"
import Anser from "anser"
import { Archive, ArrowDownToLine, Download, Eraser, RefreshCw, TerminalSquare } from "lucide-react"
import React, { Suspense, useEffect, useMemo, useRef, useState } from "react"
import { VList } from "virtua"
import { api } from "./api.js"
import {
  type MergedLoggerEvent,
  mergeProjectLogs,
  projectLogStore,
  useMultiProjectVersion,
} from "./log-buffer.js"
import { Badge, Button, Card, Input } from "./ui.js"
import { parseProjectKey, toProjectKey, useUiStore } from "./ui-store.js"
import { realtimeWs } from "./ws.js"

const LazyXtermPane = React.lazy(() => import("./XtermPane.js"))

const LEVEL_META: Array<{ label: string; color: string }> = [
  { label: "TRACE", color: "text-zinc-400" },
  { label: "DEBUG", color: "text-sky-400" },
  { label: "INFO", color: "text-emerald-400" },
  { label: "WARN", color: "text-amber-400" },
  { label: "ERROR", color: "text-rose-400" },
  { label: "FATAL", color: "text-rose-500 font-bold" },
]

function AnsiSpanRow({ text }: { text: string }) {
  const spans = useMemo(() => Anser.ansiToJson(text, { remove_empty: true }), [text])
  return (
    <span>
      {spans.map((part, idx) => (
        <span
          key={idx}
          style={{
            color: part.fg ? `rgb(${part.fg})` : undefined,
            backgroundColor: part.bg ? `rgb(${part.bg})` : undefined,
            fontWeight: part.decorations?.includes("bold") ? 600 : undefined,
            fontStyle: part.decorations?.includes("italic") ? "italic" : undefined,
            textDecoration: part.decorations?.includes("underline") ? "underline" : undefined,
          }}
        >
          {part.content}
        </span>
      ))}
    </span>
  )
}

function downloadBlob(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  a.click()
  URL.revokeObjectURL(url)
}

export function LogConsole() {
  const projects = useUiStore(s => s.projects)
  const selectedProject = useUiStore(s => s.selectedProject)
  const selectProject = useUiStore(s => s.selectProject)

  const [viewMode, setViewMode] = useState<"virtual" | "xterm" | "archive">("virtual")
  const [minLevel, setMinLevel] = useState(0)
  const [keyword, setKeyword] = useState("")
  const [selectedArchive, setSelectedArchive] = useState<{
    category: string
    file: string
  } | null>(null)

  const primaryProjectKey = selectedProject
    ? toProjectKey(selectedProject.kind, selectedProject.instanceName)
    : ""

  const [selectedKeys, setSelectedKeys] = useState<string[]>(() =>
    primaryProjectKey ? [primaryProjectKey] : [],
  )
  const prevPrimaryKeyRef = useRef(primaryProjectKey)

  useEffect(() => {
    if (!primaryProjectKey) return
    if (prevPrimaryKeyRef.current !== primaryProjectKey) {
      prevPrimaryKeyRef.current = primaryProjectKey
      setSelectedKeys(prev => (prev.includes(primaryProjectKey) ? prev : [primaryProjectKey]))
      setSelectedArchive(null)
    } else if (selectedKeys.length === 0) {
      setSelectedKeys([primaryProjectKey])
    }
  }, [primaryProjectKey, selectedKeys.length])

  const activeKeys = useMemo(() => {
    if (selectedKeys.length > 0) return selectedKeys
    return primaryProjectKey ? [primaryProjectKey] : []
  }, [selectedKeys, primaryProjectKey])

  const toggleProjectKey = (key: string) => {
    setSelectedKeys(prev => {
      if (prev.includes(key)) {
        return prev.length > 1 ? prev.filter(k => k !== key) : prev
      }
      return [...prev, key]
    })
    const parsed = parseProjectKey(key)
    if (parsed) {
      prevPrimaryKeyRef.current = key
      selectProject(parsed)
      setSelectedArchive(null)
    }
  }

  // Initial memory log backfill + live WS subscription for all selected projects
  useEffect(() => {
    if (activeKeys.length === 0) return
    let cancelled = false
    const unsubs: Array<() => void> = []

    for (const key of activeKeys) {
      const parsed = parseProjectKey(key)
      if (parsed) {
        api
          .getMemoryLogs(parsed.kind, parsed.instanceName, 0, 500)
          .then(events => {
            if (!cancelled && events.length > 0) {
              projectLogStore.replaceAll(key, events)
            }
          })
          .catch(() => {})
      }
      unsubs.push(realtimeWs.subscribeLogs(key, 0))
    }

    return () => {
      cancelled = true
      for (const u of unsubs) u()
    }
  }, [activeKeys])

  const version = useMultiProjectVersion(activeKeys)

  const mergedEvents = useMemo(() => {
    void version
    return mergeProjectLogs(activeKeys)
  }, [activeKeys, version])

  const filteredEvents = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    return mergedEvents.filter(({ projectKey, event: ev }) => {
      if (ev.level < minLevel) return false
      if (!kw) return true
      return (
        projectKey.toLowerCase().includes(kw) ||
        ev.name.toLowerCase().includes(kw) ||
        ev.data.some(chunk => chunk.toLowerCase().includes(kw))
      )
    })
  }, [mergedEvents, minLevel, keyword])

  const handleExportLog = () => {
    const lines = filteredEvents.map(({ projectKey, event: ev }) => {
      const meta = LEVEL_META[ev.level] ?? LEVEL_META[2]
      const ts = new Date(ev.time).toISOString()
      return `[${ts}] [${meta.label}] [${projectKey}] [${ev.name}] ${ev.data.join(" ")}`
    })
    downloadBlob(
      `${lines.join("\n")}\n`,
      `philia-logs-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.log`,
      "text/plain;charset=utf-8",
    )
  }

  const handleExportJsonl = () => {
    const lines = filteredEvents.map(({ projectKey, event: ev }) =>
      JSON.stringify({ project: projectKey, ...ev }),
    )
    downloadBlob(
      `${lines.join("\n")}\n`,
      `philia-logs-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.jsonl`,
      "application/x-ndjson;charset=utf-8",
    )
  }

  const filesQuery = useQuery({
    queryKey: ["log-files", selectedProject?.kind, selectedProject?.instanceName],
    queryFn: () => api.getLogFiles(selectedProject!.kind, selectedProject!.instanceName),
    enabled: Boolean(selectedProject && viewMode === "archive"),
  })

  const archiveContentQuery = useQuery({
    queryKey: [
      "log-file-content",
      selectedProject?.kind,
      selectedProject?.instanceName,
      selectedArchive?.category,
      selectedArchive?.file,
    ],
    queryFn: () =>
      api.getLogFileContent(
        selectedProject!.kind,
        selectedProject!.instanceName,
        selectedArchive!.category,
        selectedArchive!.file,
        2500,
      ),
    enabled: Boolean(selectedProject && selectedArchive && viewMode === "archive"),
  })

  if (!projects.length) {
    return (
      <Card className="p-8 text-center text-sm text-zinc-500">
        当前工作区暂无项目，创建并启动项目后即可查看实时 ANSI 彩色日志流与 Zstd 压缩归档日志。
      </Card>
    )
  }

  const showProjectBadge = activeKeys.length > 1

  return (
    <div className="space-y-4">
      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={minLevel}
              onChange={e => setMinLevel(Number(e.target.value))}
              className="h-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
            >
              <option value={0}>全部级别 (&gt;= TRACE)</option>
              <option value={1}>&gt;= DEBUG</option>
              <option value={2}>&gt;= INFO</option>
              <option value={3}>&gt;= WARN</option>
              <option value={4}>&gt;= ERROR</option>
            </select>

            <div className="w-56">
              <Input
                placeholder="过滤项目、模块名或关键字..."
                value={keyword}
                onChange={e => setKeyword(e.target.value)}
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-zinc-300 dark:border-zinc-700 p-0.5 bg-zinc-100 dark:bg-zinc-800/80">
              <button
                type="button"
                onClick={() => setViewMode("virtual")}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                  viewMode === "virtual"
                    ? "bg-white dark:bg-zinc-900 text-indigo-600 dark:text-indigo-300"
                    : "text-zinc-600 dark:text-zinc-400"
                }`}
              >
                <ArrowDownToLine className="w-3.5 h-3.5" />
                虚拟流列表 ({filteredEvents.length})
              </button>
              <button
                type="button"
                onClick={() => setViewMode("xterm")}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                  viewMode === "xterm"
                    ? "bg-white dark:bg-zinc-900 text-indigo-600 dark:text-indigo-300"
                    : "text-zinc-600 dark:text-zinc-400"
                }`}
              >
                <TerminalSquare className="w-3.5 h-3.5" />
                原始终端
              </button>
              <button
                type="button"
                onClick={() => setViewMode("archive")}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                  viewMode === "archive"
                    ? "bg-white dark:bg-zinc-900 text-indigo-600 dark:text-indigo-300"
                    : "text-zinc-600 dark:text-zinc-400"
                }`}
              >
                <Archive className="w-3.5 h-3.5" />
                .log.zst 归档
              </button>
            </div>

            {viewMode === "virtual" && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={filteredEvents.length === 0}
                  onClick={handleExportLog}
                >
                  <Download className="w-3.5 h-3.5" />
                  .log
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={filteredEvents.length === 0}
                  onClick={handleExportJsonl}
                >
                  <Download className="w-3.5 h-3.5" />
                  .jsonl
                </Button>
              </>
            )}

            {viewMode !== "archive" && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  for (const key of activeKeys) projectLogStore.clear(key)
                }}
              >
                <Eraser className="w-3.5 h-3.5" />
                清屏
              </Button>
            )}
          </div>
        </div>

        {/* Multi-project selector chips */}
        <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-zinc-200 dark:border-zinc-800">
          <span className="text-[11px] text-zinc-500 mr-1">订阅实例 (支持多选合并):</span>
          {projects.map(p => {
            const key = toProjectKey(p.kind, p.instanceName)
            const active = activeKeys.includes(key)
            return (
              <button
                key={key}
                type="button"
                onClick={() => toggleProjectKey(key)}
                className={`px-2.5 py-1 rounded-full text-[11px] font-medium border transition cursor-pointer ${
                  active
                    ? "bg-indigo-600 text-white border-indigo-600"
                    : "bg-zinc-50 dark:bg-zinc-900 text-zinc-600 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700 hover:border-indigo-400"
                }`}
              >
                [{p.kind === "impl" ? "Impl" : "App"}] {p.instanceName}
              </button>
            )
          })}
        </div>
      </Card>

      {viewMode === "virtual" ? (
        <div className="h-[540px] rounded-xl border border-zinc-800 bg-[#09090b] text-zinc-200 font-mono text-xs p-2 overflow-hidden">
          {filteredEvents.length === 0 ? (
            <div className="h-full flex items-center justify-center text-zinc-500">
              等待实时日志推送（若项目未运行，可切换至「.log.zst 归档」查看历史磁盘日志）
            </div>
          ) : (
            <VList style={{ height: "100%" }}>
              {filteredEvents.map((item: MergedLoggerEvent, idx: number) => {
                const ev = item.event
                const meta = LEVEL_META[ev.level] ?? LEVEL_META[2]
                const timeStr = new Date(ev.time).toLocaleTimeString("zh-CN", {
                  hour12: false,
                })
                return (
                  <div
                    key={`${item.projectKey}-${ev.time}-${idx}`}
                    className="py-0.5 px-2 hover:bg-zinc-900/90 rounded flex items-start gap-2 leading-5 break-all"
                  >
                    <span className="text-zinc-500 shrink-0">[{timeStr}]</span>
                    <span className={`w-12 shrink-0 ${meta.color}`}>[{meta.label}]</span>
                    {showProjectBadge && (
                      <span className="text-emerald-400 shrink-0">[{item.projectKey}]</span>
                    )}
                    <span className="text-indigo-400 shrink-0">[{ev.name}]</span>
                    <span className="text-zinc-100 whitespace-pre-wrap">
                      <AnsiSpanRow text={ev.data.join(" ")} />
                    </span>
                  </div>
                )
              })}
            </VList>
          )}
        </div>
      ) : viewMode === "xterm" ? (
        <Suspense
          fallback={
            <Card className="p-8 text-center text-sm text-zinc-500">
              正在按需加载 @xterm/xterm 终端渲染引擎...
            </Card>
          }
        >
          <LazyXtermPane projectKey={primaryProjectKey || activeKeys[0] || ""} />
        </Suspense>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] gap-4">
          <Card className="p-3.5 space-y-3 max-h-[540px] overflow-y-auto">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-zinc-500">磁盘日志与 Zstd 归档</span>
              <Button size="xs" variant="ghost" onClick={() => filesQuery.refetch()}>
                <RefreshCw className="w-3 h-3" />
              </Button>
            </div>
            {filesQuery.data?.length ? (
              filesQuery.data.map(cat => (
                <div key={cat.category} className="space-y-1">
                  <div className="text-[11px] font-mono font-semibold text-indigo-500 px-1">
                    Log/{cat.category}
                  </div>
                  {cat.files.map(f => {
                    const active =
                      selectedArchive?.category === cat.category && selectedArchive?.file === f.name
                    return (
                      <button
                        key={f.name}
                        type="button"
                        onClick={() => setSelectedArchive({ category: cat.category, file: f.name })}
                        className={`w-full text-left px-2.5 py-1.5 rounded-lg text-xs flex items-center justify-between gap-2 cursor-pointer transition ${
                          active
                            ? "bg-indigo-600 text-white"
                            : "hover:bg-zinc-100 dark:hover:bg-zinc-800"
                        }`}
                      >
                        <span className="font-mono truncate">{f.name}</span>
                        {f.compressed && (
                          <Badge
                            tone={active ? "neutral" : "amber"}
                            className="text-[10px] px-1.5 py-0"
                          >
                            ZST
                          </Badge>
                        )}
                      </button>
                    )
                  })}
                </div>
              ))
            ) : (
              <div className="text-xs text-zinc-400 py-6 text-center">
                该项目 Log/ 目录下暂无归档文件
              </div>
            )}
          </Card>

          <div className="space-y-2">
            {selectedArchive && archiveContentQuery.data && (
              <div className="flex items-center justify-between text-xs text-zinc-500 px-1">
                <span className="font-mono">
                  Log/{selectedArchive.category}/{selectedArchive.file}（共{" "}
                  {archiveContentQuery.data.totalLines} 行）
                </span>
                {archiveContentQuery.data.truncated && (
                  <Badge tone="amber">已截取末尾 2500 行</Badge>
                )}
              </div>
            )}
            <div className="h-[510px] rounded-xl border border-zinc-800 bg-[#09090b] text-zinc-200 font-mono text-xs p-3 overflow-auto">
              {!selectedArchive ? (
                <div className="h-full flex items-center justify-center text-zinc-500">
                  请从左侧选择 .log 或 .log.zst 压缩归档文件（服务端通过 Node.js 24 原生流式 Zstd
                  解压）
                </div>
              ) : archiveContentQuery.isLoading ? (
                <div className="h-full flex items-center justify-center text-zinc-400">
                  正在流式解压读取日志内容...
                </div>
              ) : (
                <pre className="leading-5 whitespace-pre-wrap break-all">
                  <AnsiSpanRow text={archiveContentQuery.data?.content ?? ""} />
                </pre>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
