import { ArrowDownLeft, ArrowUpRight, Pause, Play, Radio, Trash2, X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import type { RpcPacketEventDto } from "../shared/types.js"
import { projectPacketStore, useProjectPackets } from "./packet-buffer.js"
import { Badge, Button, Input } from "./ui.js"
import { useUiStore } from "./ui-store.js"
import { realtimeWs } from "./ws.js"

export function PacketSnifferDrawer() {
  const projectKey = useUiStore(s => s.snifferProjectKey)
  const setSnifferProjectKey = useUiStore(s => s.setSnifferProjectKey)
  const packets = useProjectPackets(projectKey)

  const [filterText, setFilterText] = useState("")
  const [dirFilter, setDirFilter] = useState<"all" | "rx" | "tx">("all")
  const [paused, setPaused] = useState(false)
  const [includeHeartbeat, setIncludeHeartbeat] = useState(false)
  const [selectedPacket, setSelectedPacket] = useState<RpcPacketEventDto | null>(null)

  useEffect(() => {
    if (!projectKey) return
    setPaused(projectPacketStore.isPaused(projectKey))
    setSelectedPacket(null)
    return realtimeWs.subscribePackets(projectKey, includeHeartbeat)
  }, [projectKey, includeHeartbeat])

  const filtered = useMemo(() => {
    const kw = filterText.trim().toLowerCase()
    return [...packets].reverse().filter(p => {
      if (dirFilter !== "all" && p.direction !== dirFilter) return false
      if (!kw) return true
      return (
        p.method.toLowerCase().includes(kw) ||
        p.previewJson.toLowerCase().includes(kw) ||
        (p.peerName ?? p.peerId).toLowerCase().includes(kw)
      )
    })
  }, [packets, filterText, dirFilter])

  if (!projectKey) return null

  const prettyJson = (raw: string) => {
    if (!raw) return "(空负载)"
    try {
      return JSON.stringify(JSON.parse(raw), null, 2)
    } catch {
      return raw
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-xs">
      <div className="w-full max-w-3xl h-full bg-white dark:bg-zinc-950 border-l border-zinc-200 dark:border-zinc-800 flex flex-col shadow-2xl">
        <div className="px-4 py-3.5 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <Radio className="w-4 h-4 text-emerald-500 animate-pulse shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-semibold truncate">
                RPC 实时报文抓包监控 · {projectKey}
              </div>
              <div className="text-[11px] text-zinc-500">
                自动脱敏敏感凭据字段 · 单帧截断上限 4 KB · 环形缓冲 {packets.length}/500 帧
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              variant={includeHeartbeat ? "primary" : "outline"}
              onClick={() => setIncludeHeartbeat(v => !v)}
            >
              {includeHeartbeat ? "含心跳" : "过滤心跳"}
            </Button>
            <Button
              size="xs"
              variant={paused ? "warning" : "outline"}
              onClick={() => {
                const next = !paused
                setPaused(next)
                projectPacketStore.setPaused(projectKey, next)
              }}
            >
              {paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
              {paused ? "继续捕获" : "暂停"}
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                projectPacketStore.clear(projectKey)
                setSelectedPacket(null)
              }}
            >
              <Trash2 className="w-3 h-3" />
              清空
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setSnifferProjectKey(null)}>
              <X className="w-4 h-4" />
            </Button>
          </div>
        </div>

        <div className="px-4 py-2.5 border-b border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center gap-2 bg-zinc-50/70 dark:bg-zinc-900/50">
          <div className="flex items-center gap-1">
            {(["all", "rx", "tx"] as const).map(d => (
              <button
                key={d}
                type="button"
                onClick={() => setDirFilter(d)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                  dirFilter === d
                    ? "bg-indigo-600 text-white"
                    : "text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200/70 dark:hover:bg-zinc-800"
                }`}
              >
                {d === "all" ? "全部方向" : d === "rx" ? "RX 入站" : "TX 出站"}
              </button>
            ))}
          </div>
          <div className="flex-1 min-w-[200px]">
            <Input
              placeholder="按 RPC 方法名 (如 sendMsg / receiveEvent) 或 JSON 关键字过滤..."
              value={filterText}
              onChange={e => setFilterText(e.target.value)}
            />
          </div>
        </div>

        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[1fr_300px] divide-y lg:divide-y-0 lg:divide-x divide-zinc-200 dark:divide-zinc-800">
          <div className="overflow-y-auto divide-y divide-zinc-100 dark:divide-zinc-800/80">
            {filtered.length === 0 ? (
              <div className="p-10 text-center text-xs text-zinc-400">
                暂未捕获匹配的 RPC 数据面报文。保持抽屉开启并触发消息或 API 调用即可实时观测帧流。
              </div>
            ) : (
              filtered.map((pkt, idx) => {
                const active =
                  selectedPacket?.id === pkt.id &&
                  selectedPacket?.kind === pkt.kind &&
                  selectedPacket?.ts === pkt.ts
                return (
                  <button
                    key={`${pkt.id}-${pkt.kind}-${pkt.ts}-${idx}`}
                    type="button"
                    onClick={() => setSelectedPacket(pkt)}
                    className={`w-full text-left px-4 py-2.5 hover:bg-zinc-50 dark:hover:bg-zinc-900/70 transition cursor-pointer ${
                      active ? "bg-indigo-500/10" : ""
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        {pkt.direction === "rx" ? (
                          <Badge tone="emerald">
                            <ArrowDownLeft className="w-3 h-3" />
                            RX
                          </Badge>
                        ) : (
                          <Badge tone="sky">
                            <ArrowUpRight className="w-3 h-3" />
                            TX
                          </Badge>
                        )}
                        <span className="font-mono text-xs font-semibold truncate">
                          {pkt.method}
                        </span>
                        <Badge
                          tone={
                            pkt.kind === "error"
                              ? "rose"
                              : pkt.kind === "response"
                                ? "neutral"
                                : "indigo"
                          }
                        >
                          {pkt.kind}
                        </Badge>
                      </div>
                      <div className="flex items-center gap-2 text-[11px] font-mono text-zinc-400 shrink-0">
                        {pkt.durationMs !== undefined && (
                          <span className="text-emerald-500">{pkt.durationMs}ms</span>
                        )}
                        <span>{pkt.sizeBytes}B</span>
                        <span>
                          {new Date(pkt.ts).toLocaleTimeString("zh-CN", { hour12: false })}
                        </span>
                      </div>
                    </div>
                    {pkt.previewJson && (
                      <div className="mt-1 text-[11px] font-mono text-zinc-500 truncate">
                        {pkt.previewJson}
                      </div>
                    )}
                  </button>
                )
              })
            )}
          </div>

          <div className="flex flex-col min-h-0 bg-zinc-50/60 dark:bg-zinc-900/40">
            <div className="px-3.5 py-2 border-b border-zinc-200 dark:border-zinc-800 text-xs font-semibold text-zinc-500">
              帧载荷详情 (JSON Inspector)
            </div>
            <div className="flex-1 overflow-auto p-3">
              {selectedPacket ? (
                <div className="space-y-2 text-xs">
                  <div className="font-mono text-[11px] text-zinc-500 space-y-0.5">
                    <div>帧 ID: {selectedPacket.id}</div>
                    <div>对端: {selectedPacket.peerName || selectedPacket.peerId}</div>
                    <div>
                      方向/类型: {selectedPacket.direction.toUpperCase()} · {selectedPacket.kind}
                    </div>
                    {selectedPacket.durationMs !== undefined && (
                      <div>往返耗时: {selectedPacket.durationMs} ms</div>
                    )}
                  </div>
                  <pre className="rounded-lg bg-zinc-950 text-zinc-100 p-3 text-[11px] font-mono overflow-x-auto whitespace-pre-wrap break-all">
                    {prettyJson(selectedPacket.previewJson)}
                  </pre>
                </div>
              ) : (
                <div className="text-xs text-zinc-400 text-center py-8">
                  点击左侧任意报文查看脱敏后的完整 JSON 载荷
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
