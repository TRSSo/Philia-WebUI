import { useQuery } from "@tanstack/react-query"
import { ChevronDown, ChevronRight, Gauge, Layers, Pause, Play } from "lucide-react"
import { useEffect, useState } from "react"
import type { AiTraceEventDto } from "../../shared/types.js"
import { projectAiTraceStore, useProjectAiTraces } from "../ai-trace-buffer.js"
import { api } from "../api.js"
import { Badge, Button, Card } from "../ui.js"
import { toProjectKey } from "../ui-store.js"
import { realtimeWs } from "../ws.js"

function stageTone(
  stage: AiTraceEventDto["stage"],
): "indigo" | "sky" | "emerald" | "amber" | "rose" | "neutral" {
  switch (stage) {
    case "llm":
      return "indigo"
    case "tool":
    case "delegate":
      return "sky"
    case "reply":
      return "emerald"
    case "artifact":
      return "amber"
    case "error":
      return "rose"
    default:
      return "neutral"
  }
}

export function TelemetryTracesPanel({ instance }: { instance: string }) {
  const projectKey = toProjectKey("app", instance)
  const liveTraces = useProjectAiTraces(projectKey)
  const [paused, setPaused] = useState(() => projectAiTraceStore.isPaused(projectKey))
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({})

  const telemetryQuery = useQuery({
    queryKey: ["ai-telemetry", instance],
    queryFn: () => api.ai.getTelemetrySummary(instance, 500),
    retry: false,
    refetchInterval: q => (q.state.error ? false : 6000),
  })

  const historyQuery = useQuery({
    queryKey: ["ai-traces-init", instance],
    queryFn: () => api.ai.listTraces(instance, 80),
  })

  useEffect(() => {
    if (historyQuery.data?.length) {
      projectAiTraceStore.seedInitial(projectKey, historyQuery.data)
    }
  }, [historyQuery.data, projectKey])

  useEffect(() => {
    return realtimeWs.subscribeAiTraces(projectKey)
  }, [projectKey])

  const tm = telemetryQuery.data

  return (
    <div className="space-y-4">
      {telemetryQuery.isError && (
        <Card className="p-3 text-xs text-amber-600 dark:text-amber-400">
          当前运行中的 Philia-App-AI 实例暂未暴露 KV-Cache
          遥测汇总接口，升级插件后即可查看命中率与延迟分布。
        </Card>
      )}
      {tm && (
        <Card className="p-4 space-y-3">
          <div className="flex items-center gap-2">
            <Gauge className="w-4 h-4 text-indigo-500" />
            <h3 className="text-sm font-semibold">
              Token 消耗、KV-Cache 前缀命中率与模型延迟遥测 (最近 {tm.windowTraces} 条事件)
            </h3>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
            <div className="p-2.5 rounded-lg bg-zinc-100/80 dark:bg-zinc-800/60">
              <div className="text-zinc-500">KV 缓存命中率</div>
              <div className="text-base font-mono font-semibold text-emerald-600 dark:text-emerald-400 mt-0.5">
                {tm.cacheHitRate}%
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-zinc-100/80 dark:bg-zinc-800/60">
              <div className="text-zinc-500">LLM / 工具调用数</div>
              <div className="text-base font-mono font-semibold mt-0.5">
                {tm.llmCalls} / {tm.toolCalls}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-zinc-100/80 dark:bg-zinc-800/60">
              <div className="text-zinc-500">总输入 Token</div>
              <div className="text-base font-mono font-semibold mt-0.5">
                {tm.totalInputTokens.toLocaleString()}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-zinc-100/80 dark:bg-zinc-800/60">
              <div className="text-zinc-500">缓存复用 Token</div>
              <div className="text-base font-mono font-semibold text-indigo-600 dark:text-indigo-400 mt-0.5">
                {tm.totalCachedTokens.toLocaleString()}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-zinc-100/80 dark:bg-zinc-800/60">
              <div className="text-zinc-500">输出 / 思考 Token</div>
              <div className="text-base font-mono font-semibold mt-0.5">
                {tm.totalOutputTokens.toLocaleString()}
                {tm.totalReasoningTokens > 0 ? ` (${tm.totalReasoningTokens})` : ""}
              </div>
            </div>
            <div className="p-2.5 rounded-lg bg-zinc-100/80 dark:bg-zinc-800/60">
              <div className="text-zinc-500">平均 LLM 延迟</div>
              <div className="text-base font-mono font-semibold mt-0.5">{tm.avgLlmLatencyMs}ms</div>
            </div>
          </div>

          {tm.byModel.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1 text-xs">
              {tm.byModel.map(m => (
                <Badge key={m.modelKey} tone="neutral">
                  {m.modelKey}: {m.calls}次 · avg {m.avgLatencyMs}ms · in {m.inputTokens} (cache{" "}
                  {m.cachedTokens})
                </Badge>
              ))}
            </div>
          )}
        </Card>
      )}

      <Card className="p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-indigo-500" />
            <h3 className="text-sm font-semibold">
              实时推理与并行工具调用链路流 ({liveTraces.length})
            </h3>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                const next = !paused
                projectAiTraceStore.setPaused(projectKey, next)
                setPaused(next)
              }}
            >
              {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              {paused ? "继续滚动" : "暂停"}
            </Button>
            <Button size="xs" variant="ghost" onClick={() => projectAiTraceStore.clear(projectKey)}>
              清空
            </Button>
          </div>
        </div>

        {liveTraces.length === 0 ? (
          <div className="text-xs text-zinc-500 py-8 text-center">
            正在监听 {projectKey} 的实时 AI 推理链路，触发对话或工具调用后将在此实时显示。
          </div>
        ) : (
          <div className="space-y-1.5 max-h-[480px] overflow-y-auto font-mono text-xs">
            {[...liveTraces].reverse().map(t => {
              const hasPayload = Boolean(t.payloadJson)
              const expanded = Boolean(expandedIds[t.id])
              return (
                <div
                  key={t.id}
                  className="rounded-lg border border-zinc-200/80 dark:border-zinc-800 px-3 py-2 space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                      {hasPayload && (
                        <button
                          type="button"
                          onClick={() => setExpandedIds(prev => ({ ...prev, [t.id]: !prev[t.id] }))}
                          className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                        >
                          {expanded ? (
                            <ChevronDown className="w-3.5 h-3.5" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5" />
                          )}
                        </button>
                      )}
                      <span className="text-zinc-400">{new Date(t.ts).toLocaleTimeString()}</span>
                      <Badge tone={stageTone(t.stage)}>{t.stage}</Badge>
                      <span className="text-zinc-500">[{t.scene}]</span>
                      <span className="text-zinc-800 dark:text-zinc-200 break-all">
                        {t.summary}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {t.tokenUsage && (
                        <Badge tone="neutral">
                          in {t.tokenUsage.inputTokens} / out {t.tokenUsage.outputTokens}
                          {t.tokenUsage.cachedTokens ? ` (cache ${t.tokenUsage.cachedTokens})` : ""}
                          {t.tokenUsage.reasoningTokens
                            ? ` (think ${t.tokenUsage.reasoningTokens})`
                            : ""}
                        </Badge>
                      )}
                      {typeof t.durationMs === "number" && (
                        <Badge tone="sky">{t.durationMs}ms</Badge>
                      )}
                    </div>
                  </div>
                  {hasPayload && expanded && (
                    <pre className="rounded bg-zinc-100 dark:bg-zinc-900 p-2 text-[11px] overflow-x-auto whitespace-pre-wrap text-zinc-600 dark:text-zinc-300">
                      {(() => {
                        try {
                          return JSON.stringify(JSON.parse(t.payloadJson ?? "{}"), null, 2)
                        } catch {
                          return t.payloadJson
                        }
                      })()}
                    </pre>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </Card>
    </div>
  )
}
