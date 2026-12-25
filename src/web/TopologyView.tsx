import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { AlertTriangle, Link2, Radio, Settings2, Unlink } from "lucide-react"
import { useState } from "react"
import type { TopologyNodeDto } from "../shared/types.js"
import { api } from "./api.js"
import { Badge, Button, Card, StateBadge } from "./ui.js"
import { useUiStore } from "./ui-store.js"

const ROW_HEIGHT = 116
const HEADER_OFFSET = 28

export function TopologyView() {
  const queryClient = useQueryClient()
  const selectProject = useUiStore(s => s.selectProject)
  const setSnifferProjectKey = useUiStore(s => s.setSnifferProjectKey)
  const pushToast = useUiStore(s => s.pushToast)
  const [selectedImplName, setSelectedImplName] = useState<string | null>(null)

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
      setSelectedImplName(null)
      pushToast({
        tone: "success",
        title: "已建立 Philia RPC 拓扑连接",
        detail: "目标项目的 config.yml 已通过 AST 无损写回",
      })
    },
    onError: err => {
      pushToast({ tone: "error", title: "建立连接失败", detail: (err as Error).message })
    },
  })

  const unlinkMutation = useMutation({
    mutationFn: ({ clientKey, rawPath }: { clientKey: string; rawPath: string }) =>
      api.unlinkTopology(clientKey, rawPath),
    onSuccess: data => {
      queryClient.setQueryData(["topology"], data)
      queryClient.invalidateQueries({ queryKey: ["projects"] })
      pushToast({ tone: "info", title: "已断开 RPC 拓扑连线" })
    },
    onError: err => {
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
  const svgHeight = maxRows * ROW_HEIGHT + HEADER_OFFSET * 2
  const implIndexMap = new Map(graph.implNodes.map((n, idx) => [n.key, idx]))
  const appIndexMap = new Map(graph.appNodes.map((n, idx) => [n.key, idx]))

  return (
    <div className="space-y-4">
      <Card className="p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">实现端 (Impl) ↔ 应用端 (App) 双列 RPC 拓扑编排</h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            点击左侧实现端再点右侧应用端即可自动配对；点击中间连线胶囊或节点雷达图标可直接打开实时
            RPC 抓包抽屉。
          </p>
        </div>
        <div className="flex items-center gap-2">
          {selectedImplName ? (
            <Badge tone="indigo">
              <Link2 className="w-3.5 h-3.5" />
              已选中 Impl/{selectedImplName}，请点击右侧目标 App 完成配对
            </Badge>
          ) : (
            <Badge tone="neutral">{graph.edges.length} 条活动拓扑边</Badge>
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
              Impl 实现端协议适配器 ({graph.implNodes.length})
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
                  onSelect={() =>
                    setSelectedImplName(prev =>
                      prev === node.instanceName ? null : node.instanceName,
                    )
                  }
                  onOpenSniffer={() => setSnifferProjectKey(node.key)}
                  onOpenConfig={() =>
                    selectProject({ kind: "impl", instanceName: node.instanceName }, "config")
                  }
                />
              ))
            )}
          </div>

          <div className="relative pt-7">
            <svg
              viewBox={`0 0 300 ${svgHeight}`}
              className="w-full overflow-visible"
              style={{ height: `${svgHeight}px` }}
            >
              <title>Philia RPC 拓扑连接图</title>
              <defs>
                <linearGradient id="philiaEdgeHealthy" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="#6366f1" />
                  <stop offset="100%" stopColor="#10b981" />
                </linearGradient>
                <linearGradient id="philiaEdgeWarn" x1="0%" y1="0%" x2="100%" y2="0%">
                  <stop offset="0%" stopColor="#f59e0b" />
                  <stop offset="100%" stopColor="#ef4444" />
                </linearGradient>
              </defs>

              {graph.edges.map(edge => {
                const iIdx = implIndexMap.get(edge.fromKey) ?? 0
                const aIdx = appIndexMap.get(edge.toKey) ?? 0
                const y1 = iIdx * ROW_HEIGHT + 52
                const y2 = aIdx * ROW_HEIGHT + 52
                const d = `M 4 ${y1} C 130 ${y1}, 170 ${y2}, 296 ${y2}`
                const midY = (y1 + y2) / 2
                return (
                  <g
                    key={edge.id}
                    className="cursor-pointer"
                    onClick={() => setSnifferProjectKey(edge.clientKey)}
                  >
                    <path
                      d={d}
                      fill="none"
                      stroke={edge.healthy ? "url(#philiaEdgeHealthy)" : "url(#philiaEdgeWarn)"}
                      strokeWidth={2.5}
                      strokeDasharray={edge.healthy ? undefined : "6 4"}
                    />
                    <circle cx={4} cy={y1} r={4} fill="#6366f1" />
                    <circle cx={296} cy={y2} r={4} fill="#10b981" />
                    <rect
                      x={88}
                      y={midY - 12}
                      width={124}
                      height={24}
                      rx={12}
                      className="fill-zinc-900 stroke-zinc-700 hover:stroke-emerald-400 transition"
                    />
                    <text
                      x={150}
                      y={midY + 4}
                      textAnchor="middle"
                      className="fill-zinc-200 text-[10px] font-mono"
                    >
                      {edge.transport} · 抓包
                    </text>
                  </g>
                )
              })}
            </svg>
          </div>

          <div className="space-y-4">
            <div className="text-xs font-semibold uppercase tracking-wider text-zinc-500 px-1">
              App 应用端业务插件 ({graph.appNodes.length})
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
                  linkTargetReady={Boolean(selectedImplName)}
                  onSelect={() => {
                    if (selectedImplName) {
                      linkMutation.mutate({
                        implName: selectedImplName,
                        appName: node.instanceName,
                      })
                    }
                  }}
                  onOpenSniffer={() => setSnifferProjectKey(node.key)}
                  onOpenConfig={() =>
                    selectProject({ kind: "app", instanceName: node.instanceName }, "config")
                  }
                />
              ))
            )}
          </div>
        </div>

        {graph.edges.length > 0 && (
          <div className="mt-6 pt-4 border-t border-zinc-200 dark:border-zinc-800 space-y-2">
            <div className="text-xs font-semibold text-zinc-500">已配置连接明细</div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
              {graph.edges.map(edge => (
                <div
                  key={edge.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/50 px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium truncate">
                      {edge.fromKey} ↔ {edge.toKey}
                    </div>
                    <div className="text-[11px] text-zinc-500 font-mono truncate">
                      客户端: {edge.clientKey} · {edge.transport} ({edge.rawPath})
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => setSnifferProjectKey(edge.clientKey)}
                    >
                      <Radio className="w-3 h-3 text-emerald-500" />
                      抓包
                    </Button>
                    <Button
                      size="xs"
                      variant="danger"
                      loading={unlinkMutation.isPending}
                      onClick={() =>
                        unlinkMutation.mutate({
                          clientKey: edge.clientKey,
                          rawPath: edge.rawPath,
                        })
                      }
                    >
                      <Unlink className="w-3 h-3" />
                      断开
                    </Button>
                  </div>
                </div>
              ))}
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
  return (
    <div
      onClick={onSelect}
      className={`h-[100px] rounded-xl border p-3.5 flex flex-col justify-between transition cursor-pointer ${
        selected
          ? "border-indigo-500 ring-2 ring-indigo-500/30 bg-indigo-500/10"
          : linkTargetReady
            ? "border-emerald-500/60 hover:border-emerald-400 bg-emerald-500/5"
            : "border-zinc-200 dark:border-zinc-800 bg-zinc-50/80 dark:bg-zinc-950/60 hover:border-indigo-400/60"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-sm font-semibold truncate">{node.instanceName}</div>
          <div className="text-[11px] text-zinc-500 truncate">
            {node.typeName} · {node.rpcType} ({node.rpcRole})
          </div>
        </div>
        <div className="flex items-center gap-0.5">
          {isRunning && (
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
          <button
            type="button"
            onClick={e => {
              e.stopPropagation()
              onOpenConfig()
            }}
            className="text-zinc-400 hover:text-indigo-500 p-1 cursor-pointer"
            title="编辑此节点配置"
          >
            <Settings2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
      <div className="flex items-center justify-between gap-2">
        <StateBadge state={node.state} />
        <span className="text-[11px] font-mono text-zinc-400 truncate max-w-[130px]">
          {node.listenEndpoint}
        </span>
      </div>
    </div>
  )
}
