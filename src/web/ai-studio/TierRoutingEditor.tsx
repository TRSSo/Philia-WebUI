import { useMutation, useQueryClient } from "@tanstack/react-query"
import { ArrowDownUp, Plus, Save, Trash2 } from "lucide-react"
import { useEffect, useState } from "react"
import type { AiProviderDto, AiRoutingDto, AiTierRouteDto } from "../../shared/types.js"
import { api } from "../api.js"
import { Badge, Button, Card, Input } from "../ui.js"
import { useUiStore } from "../ui-store.js"

const TIER_META: Array<{
  key: "auxiliary" | "chat" | "agent"
  title: string
  hint: string
  defaultTokens: number
}> = [
  {
    key: "auxiliary",
    title: "辅助后台层 (auxiliary)",
    hint: "旁听意愿门控、异步记忆提炼、爬楼分片摘要与群黑话核验（建议轻量低成本模型）",
    defaultTokens: 512,
  },
  {
    key: "chat",
    title: "日常对话层 (chat)",
    hint: "纯聊天寒暄与轻量接话回合（追求首字响应速度与自然语感）",
    defaultTokens: 4096,
  },
  {
    key: "agent",
    title: "工具推理层 (agent)",
    hint: "报错排查、代码推理与多步能力编排回合（自动前置路由锁定，避免跨模型粘性分裂）",
    defaultTokens: 4096,
  },
]

export function TierRoutingEditor({
  instance,
  isAdmin,
  providers,
  routing,
}: {
  instance: string
  isAdmin: boolean
  providers: AiProviderDto[]
  routing: AiRoutingDto
}) {
  const queryClient = useQueryClient()
  const pushToast = useUiStore(s => s.pushToast)

  const [defaultProviderId, setDefaultProviderId] = useState(routing.defaultProviderId)
  const [defaultModel, setDefaultModel] = useState(routing.defaultModel)
  const [maxInteractive, setMaxInteractive] = useState(routing.maxInteractiveConcurrency)
  const [maxBackground, setMaxBackground] = useState(routing.maxBackgroundConcurrency)
  const [cooldownSec, setCooldownSec] = useState(Math.round(routing.cooldownMs / 1000))
  const [tiers, setTiers] = useState<AiRoutingDto["tiers"]>(routing.tiers ?? {})
  const [fallbackChain, setFallbackChain] = useState<Array<{ providerId: string; model: string }>>(
    routing.fallbackChain ?? [],
  )
  const [fbProviderId, setFbProviderId] = useState("")
  const [fbModel, setFbModel] = useState("")

  useEffect(() => {
    setDefaultProviderId(routing.defaultProviderId)
    setDefaultModel(routing.defaultModel)
    setMaxInteractive(routing.maxInteractiveConcurrency)
    setMaxBackground(routing.maxBackgroundConcurrency)
    setCooldownSec(Math.round(routing.cooldownMs / 1000))
    setTiers(routing.tiers ?? {})
    setFallbackChain(routing.fallbackChain ?? [])
  }, [routing])

  const saveMut = useMutation({
    mutationFn: () => {
      const normalizedTiers: Record<string, AiTierRouteDto | null> = {}
      for (const k of ["auxiliary", "chat", "agent"] as const) {
        const entry = tiers[k]
        if (!entry?.providerId.trim()) {
          normalizedTiers[k] = null
        } else {
          normalizedTiers[k] = {
            providerId: entry.providerId.trim(),
            model: entry.model.trim(),
            ...(entry.maxOutputTokens ? { maxOutputTokens: entry.maxOutputTokens } : {}),
            ...(entry.reasoningEffort ? { reasoningEffort: entry.reasoningEffort } : {}),
          }
        }
      }
      return api.ai.saveRouting(instance, {
        defaultProviderId: defaultProviderId.trim(),
        defaultModel: defaultModel.trim(),
        maxInteractiveConcurrency: maxInteractive,
        maxBackgroundConcurrency: maxBackground,
        cooldownMs: Math.max(5, cooldownSec) * 1000,
        tiers: normalizedTiers as AiRoutingDto["tiers"],
        fallbackChain,
      })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-routing", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({ tone: "success", title: "三层分级路由与故障转移链已保存" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "保存路由失败", detail: e.message }),
  })

  const updateTierField = (
    tierKey: "auxiliary" | "chat" | "agent",
    patch: Partial<AiTierRouteDto>,
  ) => {
    setTiers(prev => {
      const cur = prev[tierKey] ?? { providerId: "", model: "" }
      const next = { ...cur, ...patch }
      if (patch.providerId !== undefined && patch.model === undefined) {
        const matched = providers.find(p => p.id === patch.providerId)
        if (matched && !cur.model) next.model = matched.defaultModel
      }
      return { ...prev, [tierKey]: next }
    })
  }

  return (
    <Card className="p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ArrowDownUp className="w-4 h-4 text-indigo-500" />
          <h3 className="text-sm font-semibold">三层分级模型路由、并发双通道与故障转移链</h3>
        </div>
        {isAdmin && (
          <Button
            size="xs"
            variant="primary"
            loading={saveMut.isPending}
            onClick={() => saveMut.mutate()}
          >
            <Save className="w-3.5 h-3.5" />
            保存路由策略
          </Button>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 text-xs">
        <div>
          <label className="block text-zinc-500 mb-1">默认主提供商</label>
          <select
            disabled={!isAdmin}
            value={defaultProviderId}
            onChange={e => {
              const pid = e.target.value
              setDefaultProviderId(pid)
              const found = providers.find(p => p.id === pid)
              if (found) setDefaultModel(found.defaultModel)
            }}
            className="h-9 w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
          >
            <option value="default">default (自动回退首个可用)</option>
            {providers.map(p => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.id})
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-zinc-500 mb-1">默认主模型</label>
          <Input
            disabled={!isAdmin}
            value={defaultModel}
            onChange={e => setDefaultModel(e.target.value)}
            placeholder="gpt-4.1-mini"
          />
        </div>
        <div>
          <label className="block text-zinc-500 mb-1">交互并发上限</label>
          <Input
            type="number"
            disabled={!isAdmin}
            value={String(maxInteractive)}
            onChange={e =>
              setMaxInteractive(Math.max(1, Math.min(64, Number(e.target.value || 8))))
            }
          />
        </div>
        <div>
          <label className="block text-zinc-500 mb-1">后台并发上限</label>
          <Input
            type="number"
            disabled={!isAdmin}
            value={String(maxBackground)}
            onChange={e => setMaxBackground(Math.max(1, Math.min(32, Number(e.target.value || 3))))}
          />
        </div>
        <div>
          <label className="block text-zinc-500 mb-1">故障冷却秒数 (仅 429/5xx)</label>
          <Input
            type="number"
            disabled={!isAdmin}
            value={String(cooldownSec)}
            onChange={e => setCooldownSec(Math.max(5, Math.min(600, Number(e.target.value || 60))))}
          />
        </div>
      </div>

      <div className="space-y-2">
        <div className="text-xs font-medium text-zinc-600 dark:text-zinc-300">
          按职责分层绑定模型（未指定时自动继承上方默认主模型）
        </div>
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-2.5">
          {TIER_META.map(meta => {
            const cur = tiers[meta.key]
            return (
              <div
                key={meta.key}
                className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 space-y-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">{meta.title}</span>
                  <Badge tone={cur?.providerId ? "indigo" : "neutral"}>
                    {cur?.providerId ? "独立绑定" : "继承默认"}
                  </Badge>
                </div>
                <p className="text-[11px] text-zinc-500 leading-relaxed">{meta.hint}</p>
                <select
                  disabled={!isAdmin}
                  value={cur?.providerId ?? ""}
                  onChange={e => updateTierField(meta.key, { providerId: e.target.value })}
                  className="h-8 w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 text-xs"
                >
                  <option value="">跟随默认主模型</option>
                  {providers.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.id})
                    </option>
                  ))}
                </select>
                {cur?.providerId && (
                  <div className="space-y-1.5 pt-1">
                    <Input
                      disabled={!isAdmin}
                      value={cur.model ?? ""}
                      onChange={e => updateTierField(meta.key, { model: e.target.value })}
                      placeholder="指定模型名"
                      className="h-8 text-xs"
                    />
                    <div className="grid grid-cols-2 gap-1.5">
                      <select
                        disabled={!isAdmin}
                        value={cur.reasoningEffort ?? ""}
                        onChange={e =>
                          updateTierField(meta.key, {
                            reasoningEffort: (e.target.value ||
                              undefined) as AiTierRouteDto["reasoningEffort"],
                          })
                        }
                        className="h-8 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 text-xs"
                      >
                        <option value="">思考强度: 默认</option>
                        <option value="off">关闭思考 (off)</option>
                        <option value="minimal">极简 (minimal)</option>
                        <option value="low">轻量 (low)</option>
                        <option value="medium">均衡 (medium)</option>
                        <option value="high">深度 (high)</option>
                      </select>
                      <Input
                        type="number"
                        disabled={!isAdmin}
                        value={cur.maxOutputTokens ? String(cur.maxOutputTokens) : ""}
                        onChange={e =>
                          updateTierField(meta.key, {
                            maxOutputTokens: e.target.value
                              ? Math.max(64, Math.min(32768, Number(e.target.value)))
                              : undefined,
                          })
                        }
                        placeholder={`输出上限 (${meta.defaultTokens})`}
                        className="h-8 text-xs"
                      />
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>

      <div className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800 text-xs">
        <div className="font-medium text-zinc-600 dark:text-zinc-300">
          有序故障转移备用链 (Fallback Chain · {fallbackChain.length})
        </div>
        {fallbackChain.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {fallbackChain.map((fb, idx) => (
              <div
                key={`${fb.providerId}:${fb.model}:${idx}`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-900 px-2.5 py-1"
              >
                <span className="text-zinc-400">#{idx + 1}</span>
                <span className="font-mono font-medium">
                  {fb.providerId}/{fb.model}
                </span>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setFallbackChain(list => list.filter((_, i) => i !== idx))}
                    className="text-rose-500 hover:text-rose-600 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
        {isAdmin && (
          <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
            <select
              value={fbProviderId}
              onChange={e => {
                const pid = e.target.value
                setFbProviderId(pid)
                const found = providers.find(p => p.id === pid)
                if (found) setFbModel(found.defaultModel)
              }}
              className="h-8 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
            >
              <option value="">选择备用提供商...</option>
              {providers.map(p => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.id})
                </option>
              ))}
            </select>
            <Input
              value={fbModel}
              onChange={e => setFbModel(e.target.value)}
              placeholder="备用模型名称"
              className="h-8 text-xs"
            />
            <Button
              size="xs"
              variant="secondary"
              className="shrink-0"
              disabled={!fbProviderId || !fbModel.trim()}
              onClick={() => {
                setFallbackChain(prev => [
                  ...prev,
                  { providerId: fbProviderId, model: fbModel.trim() },
                ])
                setFbProviderId("")
                setFbModel("")
              }}
            >
              <Plus className="w-3.5 h-3.5" />
              追加备用节点
            </Button>
          </div>
        )}
      </div>
    </Card>
  )
}
