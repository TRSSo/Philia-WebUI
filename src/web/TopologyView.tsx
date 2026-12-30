import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertTriangle, Link2, MessageSquareCode, Radio, Settings2, Unlink } from "lucide-react"
import { useState } from "react"
import type { TopologyEdgeDto, TopologyNodeDto } from "../shared/types.js"
import { api } from "./api.js"
import { Badge, Button, Card, StateBadge } from "./ui.js"
import { useUiStore } from "./ui-store.js"

const ROW_HEIGHT = 116
const HEADER_OFFSET = 28

function edgeStatusMeta(edge: TopologyEdgeDto): {
  label: string
  tone: "emerald" | "indigo" | "neutral" | "rose" | "amber"
  stroke: string
  dash?: string
} {
  if (!edge.healthy || edge.liveStatus === "CONFLICT") {
    return {
      label: "配置冲突",
      tone: "rose",
      stroke: "url(#philiaEdgeWarn)",
      dash: "6 4",
    }
  }
  if (edge.liveStatus === "CONNECTED") {
    return {
      label: "实时已连接",
      tone: "emerald",
      stroke: "url(#philiaEdgeConnected)",
    }
  }
  if (edge.liveStatus === "WAITING") {
    return {
      label: "等待握手",
      tone: "amber",
      stroke: "url(#philiaEdgeWaiting)",
      dash: "5 4",
    }
  }
  return {
    label: "静态已配置",
    tone: "neutral",
    stroke: "url(#philiaEdgeStopped)",
    dash: "4 4",
  }
}

export function TopologyView() {
  const queryClient = useQueryClient()
  const selectProject = useUiStore(s => s.selectProject)
  const setActiveTab = useUiStore(s => s.setActiveTab)
  const setSnifferProjectKey = useUiStore(s => s.setSnifferProjectKey)
  const pushToast = useUiStore(s => s.pushToast)
  const [selectedImplName, setSelectedImplName] = useState<string | null>(null)
  const [unlinkingEdgeId, setUnlinkingEdgeId] = useState<string | null>(null)

  const topoQuery = useQuery({
    queryKey: ["topology"],
    queryFn: () => api.getTopology(),
  })

  const linkMutation = useMutation({
    mutationFn: ({ implName, appName }: { implName: string; appName: string }) =>
      api.linkTopology(implName, appName),
    onSuccess: data => {
      queryClient.setQueryData(["topology"], data)
      queryClient.invalidateQueries({ queryKey: ["projects"] })
      queryClient.invalidateQueries({ queryKey: ["tty-state"] })
      setSelectedImplName(null)
      pushToast({
        tone: "success",
        title: "已建立 Philia RPC 拓扑连接",
        detail: "连接关系与目标配置已实时同步",
      })
    },
    onError: err => {
      pushToast({ tone: "error", title: "建立连接失败", detail: (err as Error).message })
    },
  })

  const unlinkMutation = useMutation({
    mutationFn: ({
      edgeId,
      clientKey,
      rawPath,
    }: {
      edgeId: string
      clientKey: string
      rawPath: string
    }) => {
      setUnlinkingEdgeId(edgeId)
      return api.unlinkTopology(clientKey, rawPath)
    },
    onSuccess: data => {
      setUnlinkingEdgeId(null)
      queryClient.setQueryData(["topology"], data)
      queryClient.invalidateQueries({ queryKey: ["projects"] })
      queryClient.invalidateQueries({ queryKey: ["tty-state"] })
      pushToast({ tone: "info", title: "已断开 RPC 拓扑连线" })
    },
    onError: err => {
      setUnlinkingEdgeId(null)
      pushToast({ tone: "error", title: "断开连接失败", detail: (err as Error).message })
    },
  })

  const graph = topoQuery.data
  if (!graph) {
    return (
      <Card className="p-8 text-center text-sm text-zinc-500">正在构建双向 RPC 连接拓扑图...</Card>
    )
  }

  const maxRows = Math.max(graph.implNodes.length, graph.appNodes.length, 1)
  const svgHeight = maxRows * ROW_HEIGHT + HEADER_OFFSET
  const implIndexMap = new Map(graph.implNodes.map((n, idx) => [n.key, idx]))
  const appIndexMap = new Map(graph.appNodes.map((n, idx) => [n.key, idx]))
  const connectedCount = graph.edges.filter(e => e.liveStatus === "CONNECTED").length

  const resolveSnifferTarget = (edge: TopologyEdgeDto): string | null => {
    for (const candidate of [edge.clientKey, edge.fromKey, edge.toKey]) {
      if (!candidate.startsWith("TTY/") && !candidate.startsWith("External/")) {
        return candidate
      }
    }
    return null
  }

  return (
    <div className="space-y-4">
      <Card className="p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">实现端 (Impl) ↔ 应用端 (App) 实时 RPC 拓扑编排</h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            自动识别静态配置、WebTTY
            客户端/服务端直连与外部活动进程；实线代表实时已握手会话，虚线代表等待连接或未启动。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {selectedImplName ? (
            <Badge tone="indigo">
              <Link2 className="w-3.5 h-3.5" />
              已选中 {selectedImplName}，请点击右侧目标 App 完成配对
            </Badge>
          ) : (
            <>
              <Badge tone="emerald">{connectedCount} 条实时已连接</Badge>
              <Badge tone="neutral">共 {graph.edges.length} 条拓扑边</Badge>
            </>
          )}
          {selectedImplName && (
            <Button size="xs" variant="ghost" onClick={() => setSelectedImplName(null)}>
              取消选择
            </Button>
          )}
        </div>
      </Card>

      {graph.warnings.length > 0 && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 space-y-1">
          {graph.warnings.map((w, idx) => (
            <div
              key={idx}
              className="flex items-center gap-2 text-xs text-amber-800 dark:text-amber-200"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      <Card className="p-5 overflow-x-auto">
        <div className="min-w-[780px] grid grid-cols-[270px_1fr_270px] items-start gap-2">
          <div className="space-y-4">
            <div className="text-xs font-semibold uppercase tracking-wider text-zinc-500 px-1">
              Impl 实现端与虚拟终端 ({graph.implNodes.length})
            </div>
            {graph.implNodes.length === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-800 p-5 text-xs text-zinc-400 text-center">
                暂无 Impl 实例
              </div>
            ) : (
              graph.implNodes.map(node => (
                <TopologyNodeCard
                  key={node.key}
                  node={node}
                  selected={selectedImplName === node.instanceName}
                  onSelect={() => {
                    if (node.external) return
                    setSelectedImplName(prev =>
                      prev === node.instanceName ? null : node.instanceName,
                    )
                  }}
                  onOpenSniffer={() => {
                    if (node.key === "TTY/WebTTY") setActiveTab("tty")
                    else if (!node.external) setSnifferProjectKey(node.key)
                  }}
                  onOpenConfig={() => {
                    if (node.key === "TTY/WebTTY") setActiveTab("tty")
                    else if (!node.external) {
                      selectProject({ kind: "impl", instanceName: node.instanceName }, "config")
                    }
                  }}
                />
              ))
            )}
          </div>

          <div className="relative pt-7">
            <svg
              viewBox={`0 0 300 ${svgHeight}`}
              preserveAspectRatio="none"
              className="w-full overflow-visible"
              style={{ height: `${svgHeight}px` }}
            >
              <title>Philia RPC 拓扑连接图</title>
              <defs>
                <linearGradient id="philiaEdgeConnected" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="#6366f1" />
                  <stop offset="100%" stopColor="#10b981" />
                </linearGradient>
                <linearGradient id="philiaEdgeWaiting" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="#818cf8" />
                  <stop offset="100%" stopColor="#f59e0b" />
                </linearGradient>
                <linearGradient id="philiaEdgeStopped" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="#71717a" />
                  <stop offset="100%" stopColor="#a1a1aa" />
                </linearGradient>
                <linearGradient id="philiaEdgeWarn" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="#f59e0b" />
                  <stop offset="100%" stopColor="#ef4444" />
                </linearGradient>
              </defs>

              {graph.edges.map(edge => {
                const fromLeft = implIndexMap.has(edge.fromKey)
                const toRight = appIndexMap.has(edge.toKey)
                const meta = edgeStatusMeta(edge)
                const snifferKey = resolveSnifferTarget(edge)

                let d = ""
                let labelX = 150
                let midY = 50
                if (fromLeft && toRight) {
                  const iIdx = implIndexMap.get(edge.fromKey) ?? 0
                  const aIdx = appIndexMap.get(edge.toKey) ?? 0
                  const y1 = iIdx * ROW_HEIGHT + 50
                  const y2 = aIdx * ROW_HEIGHT + 50
                  d = `M 4 ${y1} C 130 ${y1}, 170 ${y2}, 296 ${y2}`
                  midY = (y1 + y2) / 2
                } else if (appIndexMap.has(edge.fromKey) && implIndexMap.has(edge.toKey)) {
                  const iIdx = implIndexMap.get(edge.toKey) ?? 0
                  const aIdx = appIndexMap.get(edge.fromKey) ?? 0
                  const y1 = iIdx * ROW_HEIGHT + 50
                  const y2 = aIdx * ROW_HEIGHT + 50
                  d = `M 4 ${y1} C 130 ${y1}, 170 ${y2}, 296 ${y2}`
                  midY = (y1 + y2) / 2
                } else if (implIndexMap.has(edge.fromKey) && implIndexMap.has(edge.toKey)) {
                  const y1 = (implIndexMap.get(edge.fromKey) ?? 0) * ROW_HEIGHT + 50
                  const y2 = (implIndexMap.get(edge.toKey) ?? 0) * ROW_HEIGHT + 50
                  d = `M 4 ${y1} C 110 ${y1}, 110 ${y2}, 4 ${y2}`
                  labelX = 92
                  midY = (y1 + y2) / 2
                } else {
                  const y1 = (appIndexMap.get(edge.fromKey) ?? 0) * ROW_HEIGHT + 50
                  const y2 = (appIndexMap.get(edge.toKey) ?? 0) * ROW_HEIGHT + 50
                  d = `M 296 ${y1} C 190 ${y1}, 190 ${y2}, 296 ${y2}`
                  labelX = 208
                  midY = (y1 + y2) / 2
                }

                return (
                  <g
                    key={edge.id}
                    className={snifferKey ? "cursor-pointer" : undefined}
                    onClick={() => {
                      if (snifferKey) setSnifferProjectKey(snifferKey)
                    }}
                  >
                    <path
                      d={d}
                      fill="none"
                      stroke={meta.stroke}
                      strokeWidth={edge.liveStatus === "CONNECTED" ? 3 : 2.2}
                      strokeDasharray={meta.dash}
                    />
                    <rect
                      x={labelX - 68}
                      y={midY - 12}
                      width={136}
                      height={24}
                      rx={12}
                      className="fill-white dark:fill-zinc-900 stroke-zinc-300 dark:stroke-zinc-700 hover:stroke-emerald-500 dark:hover:stroke-emerald-400 transition"
                    />
                    <text
                      x={labelX}
                      y={midY + 4}
                      textAnchor="middle"
                      className="fill-zinc-700 dark:fill-zinc-200 text-[10px] font-mono"
                    >
                      {edge.transport} · {meta.label}
                    </text>
                  </g>
                )
              })}
            </svg>
          </div>

          <div className="space-y-4">
            <div className="text-xs font-semibold uppercase tracking-wider text-zinc-500 px-1">
              App 应用端与外部对端 ({graph.appNodes.length})
            </div>
            {graph.appNodes.length === 0 ? (
              <div className="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-800 p-5 text-xs text-zinc-400 text-center">
                暂无 App 实例
              </div>
            ) : (
              graph.appNodes.map(node => (
                <TopologyNodeCard
                  key={node.key}
                  node={node}
                  linkTargetReady={Boolean(selectedImplName && !node.external && !node.virtual)}
                  onSelect={() => {
                    if (selectedImplName && !node.external && !node.virtual) {
                      linkMutation.mutate({
                        implName: selectedImplName,
                        appName: node.instanceName,
                      })
                    } else if (node.key === "TTY/WebTTY") {
                      setActiveTab("tty")
                    }
                  }}
                  onOpenSniffer={() => {
                    if (node.key === "TTY/WebTTY") setActiveTab("tty")
                    else if (!node.external) setSnifferProjectKey(node.key)
                  }}
                  onOpenConfig={() => {
                    if (node.key === "TTY/WebTTY") setActiveTab("tty")
                    else if (!node.external) {
                      selectProject({ kind: "app", instanceName: node.instanceName }, "config")
                    }
                  }}
                />
              ))
            )}
          </div>
        </div>

        {graph.edges.length > 0 && (
          <div className="mt-6 pt-4 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
            <div className="text-xs font-semibold text-zinc-500">拓扑连接与实时握手明细</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {graph.edges.map(edge => {
                const meta = edgeStatusMeta(edge)
                const snifferKey = resolveSnifferTarget(edge)
                const isExternalClient = edge.clientKey.startsWith("External/")
                return (
                  <div
                    key={edge.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/50 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="font-medium truncate flex items-center gap-1.5">
                        <span>
                          {edge.fromKey} ↔ {edge.toKey}
                        </span>
                        <Badge tone={meta.tone}>{meta.label}</Badge>
                      </div>
                      <div className="text-[11px] text-zinc-500 font-mono truncate">
                        发起端: {edge.clientKey} · {edge.transport} ({edge.rawPath})
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {snifferKey && (
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() => setSnifferProjectKey(snifferKey)}
                        >
                          <Radio className="w-3 h-3 text-emerald-500" />
                          抓包
                        </Button>
                      )}
                      {!isExternalClient && (
                        <Button
                          size="xs"
                          variant="danger"
                          loading={unlinkMutation.isPending && unlinkingEdgeId === edge.id}
                          disabled={unlinkMutation.isPending && unlinkingEdgeId !== edge.id}
                          onClick={() =>
                            unlinkMutation.mutate({
                              edgeId: edge.id,
                              clientKey: edge.clientKey,
                              rawPath: edge.rawPath,
                            })
                          }
                        >
                          <Unlink className="w-3 h-3" />
                          {edge.clientKey === "TTY/WebTTY" ? "断开TTY" : "断开"}
                        </Button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </Card>
    </div>
  )
}

function TopologyNodeCard({
  node,
  selected,
  linkTargetReady,
  onSelect,
  onOpenSniffer,
  onOpenConfig,
}: {
  node: TopologyNodeDto
  selected?: boolean
  linkTargetReady?: boolean
  onSelect: () => void
  onOpenSniffer: () => void
  onOpenConfig: () => void
}) {
  const isRunning = node.state === "RUNNING_CLEAN" || node.state === "RUNNING_DIRTY"
  const isWebTty = node.key === "TTY/WebTTY"

  return (
    <div
      onClick={onSelect}
      className={`h-[100px] rounded-xl border p-3.5 flex flex-col justify-between transition cursor-pointer ${
        selected
          ? "border-indigo-500 ring-2 ring-indigo-500/30 bg-indigo-500/10"
          : linkTargetReady
            ? "border-emerald-500/60 hover:border-emerald-400 bg-emerald-500/5"
            : isWebTty
              ? "border-indigo-400/50 bg-indigo-500/5 hover:border-indigo-400"
              : node.external
                ? "border-dashed border-emerald-500/50 bg-emerald-500/5"
                : "border-zinc-200 dark:border-zinc-800 bg-zinc-50/80 dark:bg-zinc-950/60 hover:border-indigo-400/60"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold truncate flex items-center gap-1.5">
            {isWebTty && <MessageSquareCode className="w-3.5 h-3.5 text-indigo-500 shrink-0" />}
            <span className="truncate">{node.instanceName}</span>
          </div>
          <div className="text-[11px] text-zinc-500 truncate">
            {node.typeName} · {node.rpcType} ({node.rpcRole})
          </div>
        </div>
        <div className="flex items-center gap-0.5">
          {isRunning && !node.external && !isWebTty && (
            <button
              type="button"
              onClick={e => {
                e.stopPropagation()
                onOpenSniffer()
              }}
              className="text-emerald-500 hover:text-emerald-400 p-1 cursor-pointer"
              title="打开此节点实时 RPC 抓包监控"
            >
              <Radio className="w-3.5 h-3.5" />
            </button>
          )}
          {!node.external && (
            <button
              type="button"
              onClick={e => {
                e.stopPropagation()
                onOpenConfig()
              }}
              className="text-zinc-400 hover:text-indigo-500 p-1 cursor-pointer"
              title={isWebTty ? "打开 WebTTY 调试终端" : "编辑此节点配置"}
            >
              <Settings2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <StateBadge state={node.state} />
          {typeof node.activeConnections === "number" && node.activeConnections > 0 && (
            <Badge tone="emerald">{node.activeConnections} 连接</Badge>
          )}
        </div>
        <span className="text-[11px] font-mono text-zinc-400 truncate max-w-[125px]">
          {node.listenEndpoint}
        </span>
      </div>
    </div>
  )
}
