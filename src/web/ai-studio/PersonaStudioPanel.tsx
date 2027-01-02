import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Edit3, FlaskConical, Plus, Sparkles, Trash2, Wand2 } from "lucide-react"
import { useState } from "react"
import type {
  AiDryRunResultDto,
  AiGroupPolicyDto,
  AiGroupSocialStyle,
  AiPersonaDto,
} from "../../shared/types.js"
import { api } from "../api.js"
import { Badge, Button, Card, Input, SwitchToggle } from "../ui.js"
import { useUiStore } from "../ui-store.js"

function splitTags(raw: string): string[] {
  return raw
    .split(/[,，、;\n]+/)
    .map(s => s.trim())
    .filter(Boolean)
}

export function PersonaStudioPanel({ instance, isAdmin }: { instance: string; isAdmin: boolean }) {
  const queryClient = useQueryClient()
  const pushToast = useUiStore(s => s.pushToast)

  const personasQuery = useQuery({
    queryKey: ["ai-personas", instance],
    queryFn: () => api.ai.listPersonas(instance),
  })
  const templatesQuery = useQuery({
    queryKey: ["ai-persona-templates", instance],
    queryFn: () => api.ai.listPersonaTemplates(instance),
  })
  const groupsQuery = useQuery({
    queryKey: ["ai-groups", instance],
    queryFn: () => api.ai.listGroupPolicies(instance),
  })

  const emptyPersonaForm = {
    id: "",
    name: "",
    tagline: "",
    prompt: "",
    temperature: 0.72,
    voiceEnabled: false,
    aliasesText: "",
    interestsText: "",
    roleTitle: "",
    tone: "",
    groupStyle: "",
    privateStyle: "",
    bannedText: "",
    exampleUser: "",
    exampleAssistant: "",
  }
  const [pForm, setPForm] = useState(emptyPersonaForm)
  const [editingBase, setEditingBase] = useState<AiPersonaDto | null>(null)

  const emptyGroupForm = {
    groupId: "",
    personaId: "",
    triggerMode: "mention" as AiGroupPolicyDto["triggerMode"],
    ambientEnabled: false,
    groupStyle: "natural_peer" as AiGroupSocialStyle,
    rateLimitPerMin: 15,
    showProfileInGroup: false,
    stickerLearningEnabled: false,
    slangMiningEnabled: true,
    pokeEnabled: true,
  }
  const [gForm, setGForm] = useState(emptyGroupForm)

  // Dry-Run Playground state
  const [dryScene, setDryScene] = useState<"group" | "private">("group")
  const [dryGroupId, setDryGroupId] = useState("10001")
  const [dryUserId, setDryUserId] = useState("u_demo")
  const [dryPersonaId, setDryPersonaId] = useState("")
  const [dryPrompt, setDryPrompt] = useState("最近容器老报 database is locked，怎么快速定位？")
  const [dryExecuteLlm, setDryExecuteLlm] = useState(false)
  const [dryResult, setDryResult] = useState<AiDryRunResultDto | null>(null)

  const loadPersonaIntoForm = (p: AiPersonaDto) => {
    setEditingBase(p)
    const firstEx = p.examples?.[0]
    setPForm({
      id: p.id,
      name: p.name,
      tagline: p.tagline ?? "",
      prompt: p.prompt,
      temperature: p.temperature,
      voiceEnabled: p.voiceEnabled,
      aliasesText: (p.aliases ?? []).join(", "),
      interestsText: (p.interestTags ?? []).join(", "),
      roleTitle: p.identity?.roleTitle ?? "",
      tone: p.voice?.tone ?? "",
      groupStyle: p.register?.groupStyle ?? "",
      privateStyle: p.register?.privateStyle ?? "",
      bannedText: (p.voice?.bannedCliches ?? []).join(", "),
      exampleUser: firstEx?.user ?? "",
      exampleAssistant: firstEx?.assistant ?? "",
    })
  }

  const applyTplMut = useMutation({
    mutationFn: (tplId: string) =>
      api.ai.applyPersonaTemplate(instance, tplId, { bindGlobal: true }),
    onSuccess: res => {
      queryClient.invalidateQueries({ queryKey: ["ai-personas", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({
        tone: res.ok ? "success" : "error",
        title: res.ok ? `已启用并设为全局默认人格：${res.persona?.name}` : "应用模板失败",
        detail: res.error,
      })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "应用模板失败", detail: e.message }),
  })

  const savePersonaMut = useMutation({
    mutationFn: () => {
      const base = editingBase && editingBase.id === pForm.id ? editingBase : null
      const restExamples = base?.examples?.slice(1) ?? []
      const hasFirstExample = Boolean(pForm.exampleUser.trim() && pForm.exampleAssistant.trim())
      const mergedExamples = hasFirstExample
        ? [
            {
              ...(base?.examples?.[0]?.scene ? { scene: base.examples[0].scene } : {}),
              user: pForm.exampleUser.trim(),
              assistant: pForm.exampleAssistant.trim(),
            },
            ...restExamples,
          ]
        : restExamples.length > 0
          ? restExamples
          : undefined

      return api.ai.upsertPersona(instance, {
        ...(pForm.id ? { id: pForm.id } : {}),
        name: pForm.name.trim(),
        tagline: pForm.tagline.trim(),
        prompt: pForm.prompt.trim(),
        temperature: pForm.temperature,
        voiceEnabled: pForm.voiceEnabled,
        aliases: splitTags(pForm.aliasesText),
        interestTags: splitTags(pForm.interestsText),
        identity: {
          ...base?.identity,
          roleTitle: pForm.roleTitle.trim() || undefined,
        },
        voice: {
          ...base?.voice,
          tone: pForm.tone.trim() || undefined,
          bannedCliches: pForm.bannedText.trim() ? splitTags(pForm.bannedText) : undefined,
        },
        register: {
          ...base?.register,
          groupStyle: pForm.groupStyle.trim() || undefined,
          privateStyle: pForm.privateStyle.trim() || undefined,
        },
        examples: mergedExamples,
      })
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-personas", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      setEditingBase(null)
      setPForm(emptyPersonaForm)
      pushToast({ tone: "success", title: "结构化人格灵魂已编译并保存" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "保存人格失败", detail: e.message }),
  })

  const deletePersonaMut = useMutation({
    mutationFn: (id: string) => api.ai.deletePersona(instance, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-personas", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({ tone: "info", title: "已移除自定义人格" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "移除人格失败", detail: e.message }),
  })

  const saveGroupMut = useMutation({
    mutationFn: () =>
      api.ai.saveGroupPolicy(instance, gForm.groupId.trim(), {
        personaId: gForm.personaId || undefined,
        triggerMode: gForm.triggerMode,
        ambientEnabled: gForm.ambientEnabled || gForm.triggerMode === "ambient",
        groupStyle: gForm.groupStyle,
        rateLimitPerMin: gForm.rateLimitPerMin,
        showProfileInGroup: gForm.showProfileInGroup,
        stickerLearningEnabled: gForm.stickerLearningEnabled,
        slangMiningEnabled: gForm.slangMiningEnabled,
        pokeEnabled: gForm.pokeEnabled,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-groups", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      setGForm(emptyGroupForm)
      pushToast({ tone: "success", title: "分群社交触发与人格绑定策略已保存" })
    },
    onError: (e: Error) =>
      pushToast({ tone: "error", title: "保存分群策略失败", detail: e.message }),
  })

  const deleteGroupMut = useMutation({
    mutationFn: (groupId: string) => api.ai.deleteGroupPolicy(instance, groupId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-groups", instance] })
      pushToast({ tone: "info", title: "已移除分群覆盖策略" })
    },
    onError: (e: Error) =>
      pushToast({ tone: "error", title: "移除分群策略失败", detail: e.message }),
  })

  const dryRunMut = useMutation({
    mutationFn: () =>
      api.ai.dryRunChat(instance, {
        scene: dryScene,
        groupId: dryScene === "group" ? dryGroupId.trim() : undefined,
        userId: dryUserId.trim() || "u_demo",
        personaId: dryPersonaId || undefined,
        userText: dryPrompt,
        executeLlm: dryExecuteLlm,
      }),
    onSuccess: res => {
      setDryResult(res)
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "试聊预览失败", detail: e.message }),
  })

  const personas = personasQuery.data ?? []

  return (
    <div className="space-y-4">
      {/* Official Persona Templates Strip */}
      {(templatesQuery.data ?? []).length > 0 && (
        <Card className="p-4 space-y-2.5">
          <div className="flex items-center gap-2">
            <Wand2 className="w-4 h-4 text-indigo-500" />
            <h3 className="text-sm font-semibold">
              官方人格灵魂模板库（骨在神先 · 群/私双语域 · 去客服腔）
            </h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-2.5">
            {(templatesQuery.data ?? []).map(tpl => (
              <div
                key={tpl.id}
                className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 flex flex-col justify-between gap-2 text-xs"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-semibold text-sm">{tpl.name}</span>
                    <Badge tone="indigo">{tpl.category}</Badge>
                  </div>
                  <p className="text-zinc-500 leading-relaxed">{tpl.tagline}</p>
                </div>
                {isAdmin && (
                  <Button
                    size="xs"
                    variant="outline"
                    loading={applyTplMut.isPending && applyTplMut.variables === tpl.id}
                    onClick={() => applyTplMut.mutate(tpl.id)}
                  >
                    设为全局默认人格
                  </Button>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Structured Persona Workshop */}
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-indigo-500" />
              <h3 className="text-sm font-semibold">结构化人格工坊 ({personas.length})</h3>
            </div>
            {pForm.id && (
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  setEditingBase(null)
                  setPForm(emptyPersonaForm)
                }}
              >
                取消编辑
              </Button>
            )}
          </div>

          <div className="space-y-2 max-h-72 overflow-y-auto">
            {personas.map(p => (
              <div
                key={p.id}
                className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 space-y-1.5 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-sm font-medium">{p.name}</span>
                    <Badge tone="neutral">[{p.id}]</Badge>
                    <Badge tone="sky">温度 {p.temperature}</Badge>
                    {p.isBuiltin && <Badge tone="indigo">官方内置</Badge>}
                    {p.voiceEnabled && <Badge tone="emerald">TTS 语音</Badge>}
                    {p.compiledHash && (
                      <span className="font-mono text-[10px] text-zinc-400">
                        #{p.compiledHash.slice(0, 8)}
                      </span>
                    )}
                  </div>
                  {isAdmin && (
                    <div className="flex items-center gap-1">
                      <Button size="xs" variant="ghost" onClick={() => loadPersonaIntoForm(p)}>
                        <Edit3 className="w-3.5 h-3.5" />
                        编辑
                      </Button>
                      {p.id !== "default" && !p.isBuiltin && (
                        <Button
                          size="xs"
                          variant="ghost"
                          loading={
                            deletePersonaMut.isPending && deletePersonaMut.variables === p.id
                          }
                          onClick={() => deletePersonaMut.mutate(p.id)}
                        >
                          <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                        </Button>
                      )}
                    </div>
                  )}
                </div>
                {p.tagline && (
                  <div className="text-indigo-600 dark:text-indigo-400">{p.tagline}</div>
                )}
                <p className="text-zinc-500 line-clamp-2">{p.prompt}</p>
                {((p.aliases?.length ?? 0) > 0 || (p.interestTags?.length ?? 0) > 0) && (
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {(p.aliases ?? []).map(a => (
                      <Badge key={`al-${a}`} tone="neutral">
                        唤醒词:{a}
                      </Badge>
                    ))}
                    {(p.interestTags ?? []).slice(0, 4).map(t => (
                      <Badge key={`tag-${t}`} tone="sky">
                        #{t}
                      </Badge>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>

          {isAdmin && (
            <div className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input
                  value={pForm.name}
                  onChange={e => setPForm(f => ({ ...f, name: e.target.value }))}
                  placeholder="角色名称 (如 阿岚)"
                />
                <Input
                  value={pForm.tagline}
                  onChange={e => setPForm(f => ({ ...f, tagline: e.target.value }))}
                  placeholder="一句话定位副标题"
                />
              </div>
              <textarea
                value={pForm.prompt}
                onChange={e => setPForm(f => ({ ...f, prompt: e.target.value }))}
                rows={2}
                placeholder="核心人设简述（确定性编译进系统前缀，保持 100% KV-Cache 命中）"
                className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2.5 text-xs"
              />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input
                  value={pForm.aliasesText}
                  onChange={e => setPForm(f => ({ ...f, aliasesText: e.target.value }))}
                  placeholder="群聊免 @ 唤醒别名 (逗号分隔，如 岚哥,小岚)"
                />
                <Input
                  value={pForm.interestsText}
                  onChange={e => setPForm(f => ({ ...f, interestsText: e.target.value }))}
                  placeholder="关注兴趣标签 (如 Linux,硬件,游戏)"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input
                  value={pForm.groupStyle}
                  onChange={e => setPForm(f => ({ ...f, groupStyle: e.target.value }))}
                  placeholder="群聊语域分寸 (如 短句接梗不刷屏)"
                />
                <Input
                  value={pForm.privateStyle}
                  onChange={e => setPForm(f => ({ ...f, privateStyle: e.target.value }))}
                  placeholder="私聊语域分寸 (如 耐心细致深聊)"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input
                  value={pForm.tone}
                  onChange={e => setPForm(f => ({ ...f, tone: e.target.value }))}
                  placeholder="语气质感 (如 松弛、冷幽默)"
                />
                <Input
                  value={pForm.bannedText}
                  onChange={e => setPForm(f => ({ ...f, bannedText: e.target.value }))}
                  placeholder="额外禁用套话 (默认已内置去AI腔词表)"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input
                  value={pForm.exampleUser}
                  onChange={e => setPForm(f => ({ ...f, exampleUser: e.target.value }))}
                  placeholder="语气标尺示例 — 用户输入"
                />
                <Input
                  value={pForm.exampleAssistant}
                  onChange={e => setPForm(f => ({ ...f, exampleAssistant: e.target.value }))}
                  placeholder="语气标尺示例 — 理想回复"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-2">
                  <span>温度</span>
                  <Input
                    type="number"
                    step="0.05"
                    value={String(pForm.temperature)}
                    onChange={e =>
                      setPForm(f => ({
                        ...f,
                        temperature: Math.max(0, Math.min(2, Number(e.target.value || 0.7))),
                      }))
                    }
                    className="w-20 h-8 text-xs"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <span>原生 TTS 语音气泡</span>
                  <SwitchToggle
                    checked={pForm.voiceEnabled}
                    onCheckedChange={v => setPForm(f => ({ ...f, voiceEnabled: v }))}
                  />
                </div>
              </div>
              <Button
                size="sm"
                variant="primary"
                className="w-full"
                disabled={!pForm.name.trim() || !pForm.prompt.trim()}
                loading={savePersonaMut.isPending}
                onClick={() => savePersonaMut.mutate()}
              >
                <Plus className="w-3.5 h-3.5" />
                {pForm.id ? `更新人格 (${pForm.id})` : "编译并保存人格"}
              </Button>
            </div>
          )}
        </Card>

        {/* Full Group Social Policy Binding Editor */}
        <Card className="p-4 space-y-3">
          <h3 className="text-sm font-semibold">分群人格绑定、五层触发与社交自治策略</h3>
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {(groupsQuery.data ?? []).length === 0 ? (
              <div className="text-xs text-zinc-500 py-3">
                当前未设置特殊分群策略（默认支持 @提及、引用机器人消息及名字唤醒）。
              </div>
            ) : (
              (groupsQuery.data ?? []).map(g => (
                <div
                  key={g.groupId}
                  className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 text-xs space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono font-semibold">群 {g.groupId}</span>
                      {g.personaId && <Badge tone="indigo">人格:{g.personaId}</Badge>}
                      <Badge tone="sky">触发:{g.triggerMode}</Badge>
                      <Badge tone="neutral">{g.groupStyle ?? "natural_peer"}</Badge>
                      <Badge tone="neutral">{g.rateLimitPerMin}/min</Badge>
                    </div>
                    {isAdmin && (
                      <div className="flex items-center gap-1">
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            setGForm({
                              groupId: g.groupId,
                              personaId: g.personaId ?? "",
                              triggerMode: g.triggerMode,
                              ambientEnabled: g.ambientEnabled,
                              groupStyle: g.groupStyle ?? "natural_peer",
                              rateLimitPerMin: g.rateLimitPerMin,
                              showProfileInGroup: Boolean(g.showProfileInGroup),
                              stickerLearningEnabled: Boolean(g.stickerLearningEnabled),
                              slangMiningEnabled: g.slangMiningEnabled !== false,
                              pokeEnabled: g.pokeEnabled !== false,
                            })
                          }
                        >
                          编辑
                        </Button>
                        <Button
                          size="xs"
                          variant="danger"
                          loading={
                            deleteGroupMut.isPending && deleteGroupMut.variables === g.groupId
                          }
                          onClick={() => deleteGroupMut.mutate(g.groupId)}
                        >
                          移除
                        </Button>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[11px] text-zinc-500">
                    <span>旁听:{g.ambientEnabled ? "开" : "关"}</span>
                    <span>· 群内画像:{g.showProfileInGroup ? "公开本群画像" : "隐私折叠"}</span>
                    <span>· 表情学习:{g.stickerLearningEnabled ? "开" : "关"}</span>
                    <span>· 群梗挖掘:{g.slangMiningEnabled !== false ? "开" : "关"}</span>
                    <span>· 戳一戳:{g.pokeEnabled !== false ? "开" : "关"}</span>
                  </div>
                </div>
              ))
            )}
          </div>

          {isAdmin && (
            <div className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <Input
                  value={gForm.groupId}
                  onChange={e => setGForm(f => ({ ...f, groupId: e.target.value }))}
                  placeholder="目标群号 ID"
                />
                <select
                  value={gForm.personaId}
                  onChange={e => setGForm(f => ({ ...f, personaId: e.target.value }))}
                  className="h-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
                >
                  <option value="">继承全局默认人格</option>
                  {personas.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.id})
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <select
                  value={gForm.triggerMode}
                  onChange={e =>
                    setGForm(f => ({
                      ...f,
                      triggerMode: e.target.value as AiGroupPolicyDto["triggerMode"],
                    }))
                  }
                  className="h-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
                >
                  <option value="mention">@提及 + 引用 + 名字唤醒</option>
                  <option value="prefix">前缀唤醒模式 (prefix)</option>
                  <option value="ambient">全时智能旁听 (ambient)</option>
                  <option value="disabled">停用本群触发 (disabled)</option>
                </select>
                <select
                  value={gForm.groupStyle}
                  onChange={e =>
                    setGForm(f => ({
                      ...f,
                      groupStyle: e.target.value as AiGroupSocialStyle,
                    }))
                  }
                  className="h-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
                >
                  <option value="strict_helper">克制助手 (仅技术求助插话)</option>
                  <option value="natural_peer">自然群友 (专业契合接话)</option>
                  <option value="lively_companion">活跃搭子 (热聊自然接梗)</option>
                </select>
                <Input
                  type="number"
                  value={String(gForm.rateLimitPerMin)}
                  onChange={e =>
                    setGForm(f => ({
                      ...f,
                      rateLimitPerMin: Math.max(1, Math.min(120, Number(e.target.value || 15))),
                    }))
                  }
                  placeholder="每分钟限流"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
                <div className="flex items-center justify-between">
                  <span>启用潜伏旁听门控</span>
                  <SwitchToggle
                    checked={gForm.ambientEnabled}
                    onCheckedChange={v => setGForm(f => ({ ...f, ambientEnabled: v }))}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span>允许群内展开 /ai画像</span>
                  <SwitchToggle
                    checked={gForm.showProfileInGroup}
                    onCheckedChange={v => setGForm(f => ({ ...f, showProfileInGroup: v }))}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span>高频群表情自动观察学习</span>
                  <SwitchToggle
                    checked={gForm.stickerLearningEnabled}
                    onCheckedChange={v => setGForm(f => ({ ...f, stickerLearningEnabled: v }))}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span>群高频黑话核验挖掘</span>
                  <SwitchToggle
                    checked={gForm.slangMiningEnabled}
                    onCheckedChange={v => setGForm(f => ({ ...f, slangMiningEnabled: v }))}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span>允许戳一戳互动回戳</span>
                  <SwitchToggle
                    checked={gForm.pokeEnabled}
                    onCheckedChange={v => setGForm(f => ({ ...f, pokeEnabled: v }))}
                  />
                </div>
              </div>
              <Button
                size="sm"
                variant="secondary"
                className="w-full"
                disabled={!gForm.groupId.trim()}
                loading={saveGroupMut.isPending}
                onClick={() => saveGroupMut.mutate()}
              >
                保存分群策略
              </Button>
            </div>
          )}
        </Card>
      </div>

      {/* Zero-Side-Effect Persona & Memory Dry-Run Playground */}
      {isAdmin && (
        <Card className="p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FlaskConical className="w-4 h-4 text-indigo-500" />
              <h3 className="text-sm font-semibold">
                零副作用人格与记忆召回沙盒试聊 (Dry-Run Playground)
              </h3>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <span>同时发起真实模型试聊</span>
              <SwitchToggle checked={dryExecuteLlm} onCheckedChange={setDryExecuteLlm} />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs">
            <select
              value={dryScene}
              onChange={e => setDryScene(e.target.value as "group" | "private")}
              className="h-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
            >
              <option value="group">模拟群聊语域 (group)</option>
              <option value="private">模拟私聊语域 (private)</option>
            </select>
            <Input
              disabled={dryScene !== "group"}
              value={dryGroupId}
              onChange={e => setDryGroupId(e.target.value)}
              placeholder="模拟群号 (如 10001)"
            />
            <Input
              value={dryUserId}
              onChange={e => setDryUserId(e.target.value)}
              placeholder="模拟发言用户 ID"
            />
            <select
              value={dryPersonaId}
              onChange={e => setDryPersonaId(e.target.value)}
              className="h-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
            >
              <option value="">按群/用户绑定自动解析人格</option>
              {personas.map(p => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.id})
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap sm:flex-nowrap gap-2">
            <Input
              value={dryPrompt}
              onChange={e => setDryPrompt(e.target.value)}
              placeholder="输入测试发言，预览 KV-Cache 前缀哈希、<recalled_context> 召回与严肃模式判定..."
            />
            <Button
              size="sm"
              variant="primary"
              className="shrink-0"
              disabled={!dryPrompt.trim()}
              loading={dryRunMut.isPending}
              onClick={() => dryRunMut.mutate()}
            >
              运行沙盒预览
            </Button>
          </div>

          {dryResult && (
            <div className="space-y-2.5 pt-2 border-t border-zinc-200 dark:border-zinc-800 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge tone="indigo">生效人格: {dryResult.persona.name}</Badge>
                <Badge tone="sky">前置路由层: {dryResult.selectedTier}</Badge>
                <Badge tone={dryResult.seriousOverride ? "amber" : "emerald"}>
                  {dryResult.seriousOverride ? "骨在神先: 严肃技术覆盖开启" : "常规社交互动模式"}
                </Badge>
                <Badge tone="neutral">
                  关系: {dryResult.relationship.stage} ({dryResult.relationship.affinity})
                </Badge>
                <Badge tone="neutral">前缀哈希: {dryResult.stablePrefixHash.slice(0, 12)}...</Badge>
              </div>

              {dryResult.llmExecuted && (
                <div className="rounded-lg bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900 p-3 space-y-1">
                  <div className="text-[11px] text-indigo-600 dark:text-indigo-400 font-medium">
                    试聊回复 ({dryResult.providerId}/{dryResult.model})
                    {dryResult.inlineStickers?.length
                      ? ` · 捕获内联表情 [${dryResult.inlineStickers.join(", ")}]`
                      : ""}
                  </div>
                  <div className="whitespace-pre-wrap text-zinc-800 dark:text-zinc-100">
                    {dryResult.replyText || "（空回复）"}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-2">
                <div className="space-y-1">
                  <div className="font-medium text-zinc-500">
                    编译后稳定系统前缀 (100% KV-Cache 锁定)
                  </div>
                  <pre className="max-h-48 overflow-auto rounded-lg bg-zinc-100 dark:bg-zinc-900 p-2.5 font-mono text-[11px] whitespace-pre-wrap">
                    {dryResult.systemPrompt}
                  </pre>
                </div>
                <div className="space-y-1">
                  <div className="font-medium text-zinc-500">
                    动态用户回合组装 (&lt;recalled_context&gt; + &lt;interaction_state&gt;)
                  </div>
                  <pre className="max-h-48 overflow-auto rounded-lg bg-zinc-100 dark:bg-zinc-900 p-2.5 font-mono text-[11px] whitespace-pre-wrap">
                    {dryResult.dynamicTurnContent}
                  </pre>
                </div>
              </div>
            </div>
          )}
        </Card>
      )}
    </div>
  )
}
