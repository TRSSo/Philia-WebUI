import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  BatteryCharging,
  CheckCircle2,
  HeartHandshake,
  ImagePlus,
  Plus,
  RefreshCw,
  ShieldOff,
  Trash2,
  UserCircle2,
} from "lucide-react"
import { useEffect, useState } from "react"
import type { AiMemoryDto } from "../../shared/types.js"
import { api } from "../api.js"
import { Badge, Button, Card, Input } from "../ui.js"
import { useUiStore } from "../ui-store.js"

type StudioSubSection = "memories" | "profiles" | "relationships" | "knowledge_stickers"

export function MemoryProfileStudio({ instance, isAdmin }: { instance: string; isAdmin: boolean }) {
  const queryClient = useQueryClient()
  const pushToast = useUiStore(s => s.pushToast)
  const [section, setSection] = useState<StudioSubSection>(
    isAdmin ? "memories" : "knowledge_stickers",
  )

  const [scopeFilter, setScopeFilter] = useState("")
  const [statusFilter, setStatusFilter] = useState("")
  const [debouncedScope, setDebouncedScope] = useState("")

  useEffect(() => {
    const t = setTimeout(() => setDebouncedScope(scopeFilter.trim()), 200)
    return () => clearTimeout(t)
  }, [scopeFilter])

  const memQuery = useQuery({
    queryKey: ["ai-memory", instance, debouncedScope, statusFilter],
    queryFn: () =>
      api.ai.listMemory(instance, {
        ...(debouncedScope ? { scope: debouncedScope } : {}),
        ...(statusFilter ? { status: statusFilter } : {}),
      }),
    enabled: isAdmin && section === "memories",
  })
  const profilesQuery = useQuery({
    queryKey: ["ai-profiles", instance, debouncedScope],
    queryFn: () => api.ai.listUserProfiles(instance, debouncedScope || undefined),
    enabled: isAdmin && section === "profiles",
  })
  const relsQuery = useQuery({
    queryKey: ["ai-relationships", instance, debouncedScope],
    queryFn: () => api.ai.listRelationships(instance, debouncedScope || undefined),
    enabled: isAdmin && section === "relationships",
  })
  const moodQuery = useQuery({
    queryKey: ["ai-mood", instance, debouncedScope],
    queryFn: () => api.ai.getMoodState(instance, debouncedScope || "global_public"),
    enabled: section === "relationships",
  })
  const kbQuery = useQuery({
    queryKey: ["ai-kb", instance],
    queryFn: () => api.ai.listKnowledge(instance),
    enabled: section === "knowledge_stickers",
  })
  const stickersQuery = useQuery({
    queryKey: ["ai-stickers", instance],
    queryFn: () => api.ai.listStickers(instance),
    enabled: section === "knowledge_stickers",
  })
  const stickerCandsQuery = useQuery({
    queryKey: ["ai-sticker-candidates", instance],
    queryFn: () => api.ai.listStickerCandidates(instance),
    enabled: section === "knowledge_stickers",
  })

  // Forms
  const [memForm, setMemForm] = useState({
    scope: "global_public",
    kind: "fact",
    slotKey: "",
    content: "",
  })
  const [profForm, setProfForm] = useState({
    scope: "private:u_1",
    userId: "",
    displayName: "",
    summaryText: "",
    preferencesText: "",
  })
  const [relForm, setRelForm] = useState({
    scope: "group:10001",
    userId: "",
    affinity: 50,
    customNickname: "",
    tagsText: "",
  })
  const [kbTitle, setKbTitle] = useState("")
  const [kbContent, setKbContent] = useState("")
  const [stkForm, setStkForm] = useState({
    name: "",
    tagsText: "",
    description: "",
    urlOrPath: "",
  })

  const upsertMemMut = useMutation({
    mutationFn: () =>
      api.ai.upsertMemory(instance, {
        scope: memForm.scope.trim() || "global_public",
        kind: memForm.kind,
        ...(memForm.slotKey.trim() ? { slotKey: memForm.slotKey.trim() } : {}),
        content: memForm.content.trim(),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-memory", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      setMemForm(f => ({ ...f, slotKey: "", content: "" }))
      pushToast({ tone: "success", title: "记忆条目已写入" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "写入记忆失败", detail: e.message }),
  })

  const setMemStatusMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: AiMemoryDto["status"] }) =>
      api.ai.setMemoryStatus(instance, id, status),
    onSuccess: (_, vars) => {
      queryClient.invalidateQueries({ queryKey: ["ai-memory", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({
        tone: "success",
        title: vars.status === "active" ? "已激活提升该记忆条目" : `已将状态设为 ${vars.status}`,
      })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "更新状态失败", detail: e.message }),
  })

  const deleteMemMut = useMutation({
    mutationFn: (id: string) => api.ai.deleteMemory(instance, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-memory", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({ tone: "info", title: "已删除记忆条目" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "删除记忆失败", detail: e.message }),
  })

  const upsertProfMut = useMutation({
    mutationFn: () =>
      api.ai.upsertUserProfile(instance, {
        scope: profForm.scope.trim(),
        userId: profForm.userId.trim(),
        displayName: profForm.displayName.trim(),
        summaryText: profForm.summaryText.trim(),
        preferences: profForm.preferencesText
          .split(/[,，;；]+/)
          .map(s => s.trim())
          .filter(Boolean),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-profiles", instance] })
      setProfForm(f => ({
        ...f,
        userId: "",
        displayName: "",
        summaryText: "",
        preferencesText: "",
      }))
      pushToast({ tone: "success", title: "用户画像已保存" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "保存画像失败", detail: e.message }),
  })

  const deleteProfMut = useMutation({
    mutationFn: ({ scope, userId }: { scope: string; userId: string }) =>
      api.ai.deleteUserProfile(instance, scope, userId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-profiles", instance] })
      pushToast({ tone: "info", title: "已移除用户画像" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "删除画像失败", detail: e.message }),
  })

  const upsertRelMut = useMutation({
    mutationFn: () =>
      api.ai.upsertRelationship(instance, {
        scope: relForm.scope.trim(),
        userId: relForm.userId.trim(),
        affinity: relForm.affinity,
        customNickname: relForm.customNickname.trim(),
        impressionTags: relForm.tagsText
          .split(/[,，\s]+/)
          .map(s => s.trim())
          .filter(Boolean),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-relationships", instance] })
      setRelForm(f => ({ ...f, userId: "", customNickname: "", tagsText: "" }))
      pushToast({ tone: "success", title: "互动关系与专属称呼已更新" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "更新关系失败", detail: e.message }),
  })

  const addKbMut = useMutation({
    mutationFn: () => api.ai.upsertKnowledge(instance, { title: kbTitle, content: kbContent }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-kb", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      setKbTitle("")
      setKbContent("")
      pushToast({ tone: "success", title: "知识文档已入库并完成分词索引" })
    },
    onError: (e: Error) =>
      pushToast({ tone: "error", title: "添加知识文档失败", detail: e.message }),
  })

  const deleteKbMut = useMutation({
    mutationFn: (id: string) => api.ai.deleteKnowledge(instance, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-kb", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({ tone: "info", title: "已移除知识文档" })
    },
    onError: (e: Error) =>
      pushToast({ tone: "error", title: "移除知识文档失败", detail: e.message }),
  })

  const reindexMut = useMutation({
    mutationFn: () => api.ai.reindexKnowledge(instance),
    onSuccess: res =>
      pushToast({ tone: "success", title: `已完成 ${res.indexed} 篇知识文档索引重建` }),
    onError: (e: Error) => pushToast({ tone: "error", title: "重建索引失败", detail: e.message }),
  })

  const addStickerMut = useMutation({
    mutationFn: () =>
      api.ai.upsertSticker(instance, {
        name: stkForm.name.trim(),
        tags: stkForm.tagsText
          .split(/[,，\s]+/)
          .map(s => s.trim())
          .filter(Boolean),
        description: stkForm.description.trim(),
        urlOrPath: stkForm.urlOrPath.trim(),
        status: "active",
      }),
    onSuccess: res => {
      queryClient.invalidateQueries({ queryKey: ["ai-stickers", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      setStkForm({ name: "", tagsText: "", description: "", urlOrPath: "" })
      pushToast({
        tone: "success",
        title: res.deduplicated ? "已合并相同指纹表情包元数据" : "表情包已入库",
      })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "入库表情包失败", detail: e.message }),
  })

  const deleteStickerMut = useMutation({
    mutationFn: (id: string) => api.ai.deleteSticker(instance, id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["ai-stickers", instance] })
      queryClient.invalidateQueries({ queryKey: ["ai-overview", instance] })
      pushToast({ tone: "info", title: "已移除表情包条目" })
    },
    onError: (e: Error) => pushToast({ tone: "error", title: "移除表情包失败", detail: e.message }),
  })

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ["memories", "隔离记忆与群梗晋升"],
              ["profiles", "用户画像库"],
              ["relationships", "好感度与情绪电量"],
              ["knowledge_stickers", "知识库与表情保险库"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSection(id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer ${
                section === id
                  ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                  : "bg-zinc-100 dark:bg-zinc-800/80 text-zinc-600 dark:text-zinc-400 hover:bg-zinc-200 dark:hover:bg-zinc-800"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {section !== "knowledge_stickers" && (
          <Input
            value={scopeFilter}
            onChange={e => setScopeFilter(e.target.value)}
            placeholder="按作用域过滤 (如 group:10001 / private:u_1)"
            className="max-w-64 h-8 text-xs"
          />
        )}
      </div>

      {!isAdmin && section !== "knowledge_stickers" && (
        <Card className="p-6 text-center text-xs text-zinc-500 space-y-1">
          <div className="font-medium text-zinc-700 dark:text-zinc-300">
            隐私数据受管理员权限保护
          </div>
          <p>
            为保护群成员与私聊用户隐私，个人记忆、用户画像与好感度关系档案仅向管理员开放；只读访客可切换至「知识库与表情保险库」查看公共内容。
          </p>
        </Card>
      )}

      {isAdmin && section === "memories" && (
        <Card className="p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">
              四级作用域记忆生命周期工作台 ({(memQuery.data ?? []).length})
            </h3>
            <select
              value={statusFilter}
              onChange={e => setStatusFilter(e.target.value)}
              className="h-8 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
            >
              <option value="">全部状态</option>
              <option value="active">生效中 (active)</option>
              <option value="staged">待晋升群黑话 (staged)</option>
              <option value="superseded">已被新值覆盖 (superseded)</option>
              <option value="quarantined">安全隔离 (quarantined)</option>
            </select>
          </div>

          <div className="space-y-2 max-h-96 overflow-y-auto">
            {(memQuery.data ?? []).length === 0 ? (
              <div className="text-xs text-zinc-500 py-6 text-center">
                当前筛选条件下暂无记忆条目
              </div>
            ) : (
              (memQuery.data ?? []).map(m => (
                <div
                  key={m.id}
                  className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 text-xs space-y-1.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge tone="indigo">{m.scope}</Badge>
                      <Badge tone="neutral">{m.kind}</Badge>
                      {m.slotKey && <Badge tone="sky">槽位:{m.slotKey}</Badge>}
                      <Badge
                        tone={
                          m.status === "active"
                            ? "emerald"
                            : m.status === "quarantined"
                              ? "rose"
                              : m.status === "staged"
                                ? "amber"
                                : "neutral"
                        }
                      >
                        {m.status} · 证据 {m.evidenceCount} ({m.authors.length}人)
                      </Badge>
                      {typeof m.importance === "number" && (
                        <span className="text-zinc-400">权重 {m.importance.toFixed(2)}</span>
                      )}
                    </div>
                    {isAdmin && (
                      <div className="flex items-center gap-1">
                        {m.status !== "active" && (
                          <Button
                            size="xs"
                            variant="outline"
                            onClick={() => setMemStatusMut.mutate({ id: m.id, status: "active" })}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                            直接激活
                          </Button>
                        )}
                        {m.status === "active" && (
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() =>
                              setMemStatusMut.mutate({ id: m.id, status: "quarantined" })
                            }
                          >
                            <ShieldOff className="w-3.5 h-3.5 text-amber-500" />
                            隔离
                          </Button>
                        )}
                        <Button
                          size="xs"
                          variant="ghost"
                          loading={deleteMemMut.isPending && deleteMemMut.variables === m.id}
                          onClick={() => deleteMemMut.mutate(m.id)}
                        >
                          <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                        </Button>
                      </div>
                    )}
                  </div>
                  <div className="text-zinc-700 dark:text-zinc-200">{m.content}</div>
                </div>
              ))
            )}
          </div>

          {isAdmin && (
            <div className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <Input
                  value={memForm.scope}
                  onChange={e => setMemForm(f => ({ ...f, scope: e.target.value }))}
                  placeholder="作用域 (global_public / group:123 / private:u1)"
                />
                <select
                  value={memForm.kind}
                  onChange={e => setMemForm(f => ({ ...f, kind: e.target.value }))}
                  className="h-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
                >
                  <option value="fact">客观事实 (fact)</option>
                  <option value="preference">偏好习惯 (preference)</option>
                  <option value="slang">群高频黑话 (slang)</option>
                  <option value="episodic">近期事件 (episodic)</option>
                </select>
                <Input
                  value={memForm.slotKey}
                  onChange={e => setMemForm(f => ({ ...f, slotKey: e.target.value }))}
                  placeholder="可选单值覆盖槽位 (如 city / editor)"
                />
              </div>
              <div className="flex flex-wrap sm:flex-nowrap gap-2">
                <Input
                  value={memForm.content}
                  onChange={e => setMemForm(f => ({ ...f, content: e.target.value }))}
                  placeholder="输入可核实的记忆陈述（同槽位旧记忆将自动标记为 superseded）..."
                />
                <Button
                  size="sm"
                  variant="primary"
                  className="shrink-0"
                  disabled={!memForm.content.trim()}
                  loading={upsertMemMut.isPending}
                  onClick={() => upsertMemMut.mutate()}
                >
                  <Plus className="w-3.5 h-3.5" />
                  写入记忆
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}

      {isAdmin && section === "profiles" && (
        <Card className="p-4 space-y-3">
          <div className="flex items-center gap-2">
            <UserCircle2 className="w-4 h-4 text-indigo-500" />
            <h3 className="text-sm font-semibold">
              滚动合成用户画像档案 ({(profilesQuery.data ?? []).length})
            </h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-96 overflow-y-auto">
            {(profilesQuery.data ?? []).length === 0 ? (
              <div className="text-xs text-zinc-500 py-6 text-center col-span-2">
                暂无已合成的用户画像（对话积累有效个人事实后将自动后台合成）
              </div>
            ) : (
              (profilesQuery.data ?? []).map(pr => (
                <div
                  key={`${pr.scope}:${pr.userId}`}
                  className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 text-xs space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold">{pr.displayName || pr.userId}</span>
                      <Badge tone="indigo">{pr.scope}</Badge>
                      <Badge tone="neutral">记忆源 {pr.sourceMemoryCount}</Badge>
                    </div>
                    {isAdmin && (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => deleteProfMut.mutate({ scope: pr.scope, userId: pr.userId })}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                      </Button>
                    )}
                  </div>
                  <p className="text-zinc-700 dark:text-zinc-300">{pr.summaryText}</p>
                  {pr.preferences.length > 0 && (
                    <div className="text-zinc-500">偏好：{pr.preferences.join("；")}</div>
                  )}
                </div>
              ))
            )}
          </div>

          {isAdmin && (
            <div className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <Input
                  value={profForm.scope}
                  onChange={e => setProfForm(f => ({ ...f, scope: e.target.value }))}
                  placeholder="作用域 (private:u1 或 user_in_group:g1:u1)"
                />
                <Input
                  value={profForm.userId}
                  onChange={e => setProfForm(f => ({ ...f, userId: e.target.value }))}
                  placeholder="用户 ID"
                />
                <Input
                  value={profForm.displayName}
                  onChange={e => setProfForm(f => ({ ...f, displayName: e.target.value }))}
                  placeholder="显示昵称"
                />
              </div>
              <Input
                value={profForm.summaryText}
                onChange={e => setProfForm(f => ({ ...f, summaryText: e.target.value }))}
                placeholder="画像核心概述"
              />
              <div className="flex flex-wrap sm:flex-nowrap gap-2">
                <Input
                  value={profForm.preferencesText}
                  onChange={e => setProfForm(f => ({ ...f, preferencesText: e.target.value }))}
                  placeholder="偏好习惯标签 (逗号或分号分隔)"
                />
                <Button
                  size="sm"
                  variant="secondary"
                  className="shrink-0"
                  disabled={!profForm.userId.trim() || !profForm.summaryText.trim()}
                  loading={upsertProfMut.isPending}
                  onClick={() => upsertProfMut.mutate()}
                >
                  保存画像
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}

      {isAdmin && section === "relationships" && (
        <div className="space-y-4">
          {moodQuery.data && (
            <Card className="p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-xs">
                <BatteryCharging className="w-4 h-4 text-emerald-500" />
                <span className="font-semibold">
                  当前作用域机器人状态 ({moodQuery.data.scope})：
                </span>
                <Badge tone="indigo">{moodQuery.data.mood}</Badge>
                <Badge tone="emerald">社交电量 {moodQuery.data.socialBattery}%</Badge>
              </div>
              <div className="w-48 h-2 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                <div
                  className="h-full bg-emerald-500 transition-all"
                  style={{ width: `${Math.min(100, Math.max(5, moodQuery.data.socialBattery))}%` }}
                />
              </div>
            </Card>
          )}

          <Card className="p-4 space-y-3">
            <div className="flex items-center gap-2">
              <HeartHandshake className="w-4 h-4 text-indigo-500" />
              <h3 className="text-sm font-semibold">
                好感度关系账本 (±3 迟滞分段 · 每日上限防刷 · 闲置回归基线)
              </h3>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-96 overflow-y-auto">
              {(relsQuery.data ?? []).length === 0 ? (
                <div className="text-xs text-zinc-500 py-6 text-center col-span-2">
                  暂无互动关系记录
                </div>
              ) : (
                (relsQuery.data ?? []).map(r => (
                  <div
                    key={`${r.scope}:${r.userId}`}
                    className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3 text-xs space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold">{r.userName || r.userId}</span>
                        <Badge tone="neutral">{r.scope}</Badge>
                        <Badge tone="indigo">{r.stage}</Badge>
                        {r.customNickname && <Badge tone="emerald">称呼:{r.customNickname}</Badge>}
                      </div>
                      <span className="font-mono font-semibold">{r.affinity.toFixed(1)} / 100</span>
                    </div>
                    <div className="w-full h-1.5 rounded-full bg-zinc-200 dark:bg-zinc-800 overflow-hidden">
                      <div
                        className="h-full bg-indigo-500"
                        style={{ width: `${Math.min(100, Math.max(2, r.affinity))}%` }}
                      />
                    </div>
                    <div className="text-[11px] text-zinc-500">
                      累计互动 {r.interactionDays} 天 / {r.interactionCount} 次 · 今日变动{" "}
                      {r.dailyDelta >= 0 ? `+${r.dailyDelta}` : r.dailyDelta}
                    </div>
                  </div>
                ))
              )}
            </div>

            {isAdmin && (
              <div className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                  <Input
                    value={relForm.scope}
                    onChange={e => setRelForm(f => ({ ...f, scope: e.target.value }))}
                    placeholder="作用域 (group:123 或 private:u1)"
                  />
                  <Input
                    value={relForm.userId}
                    onChange={e => setRelForm(f => ({ ...f, userId: e.target.value }))}
                    placeholder="目标用户 ID"
                  />
                  <Input
                    type="number"
                    value={String(relForm.affinity)}
                    onChange={e =>
                      setRelForm(f => ({
                        ...f,
                        affinity: Math.max(0, Math.min(100, Number(e.target.value || 15))),
                      }))
                    }
                    placeholder="好感度 (0-100)"
                  />
                  <Input
                    value={relForm.customNickname}
                    onChange={e => setRelForm(f => ({ ...f, customNickname: e.target.value }))}
                    placeholder="专属称呼 (可选)"
                  />
                </div>
                <div className="flex flex-wrap sm:flex-nowrap gap-2">
                  <Input
                    value={relForm.tagsText}
                    onChange={e => setRelForm(f => ({ ...f, tagsText: e.target.value }))}
                    placeholder="印象标签 (逗号分隔)"
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    className="shrink-0"
                    disabled={!relForm.scope.trim() || !relForm.userId.trim()}
                    loading={upsertRelMut.isPending}
                    onClick={() => upsertRelMut.mutate()}
                  >
                    覆盖保存关系
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      )}

      {section === "knowledge_stickers" && (
        <div className="space-y-4">
          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold">混合检索知识库 (FTS5 + 向量 RRF)</h3>
              {isAdmin && (
                <Button
                  size="xs"
                  variant="outline"
                  loading={reindexMut.isPending}
                  onClick={() => reindexMut.mutate()}
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  重建索引
                </Button>
              )}
            </div>
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {(kbQuery.data ?? []).length === 0 ? (
                <div className="text-xs text-zinc-500 py-4 text-center">暂无知识文档</div>
              ) : (
                (kbQuery.data ?? []).map(doc => (
                  <div
                    key={doc.id}
                    className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2.5 flex items-start justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium truncate">{doc.title}</div>
                      <div className="text-zinc-500 line-clamp-2">{doc.content}</div>
                    </div>
                    {isAdmin && (
                      <Button
                        size="xs"
                        variant="danger"
                        loading={deleteKbMut.isPending && deleteKbMut.variables === doc.id}
                        onClick={() => deleteKbMut.mutate(doc.id)}
                      >
                        删除
                      </Button>
                    )}
                  </div>
                ))
              )}
            </div>
            {isAdmin && (
              <div className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                <Input
                  value={kbTitle}
                  onChange={e => setKbTitle(e.target.value)}
                  placeholder="知识文档标题"
                />
                <textarea
                  value={kbContent}
                  onChange={e => setKbContent(e.target.value)}
                  rows={3}
                  placeholder="输入知识正文内容（自动执行中文分词与混合索引）"
                  className="w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 p-2.5 text-xs"
                />
                <Button
                  size="sm"
                  variant="primary"
                  disabled={!kbTitle.trim() || !kbContent.trim()}
                  loading={addKbMut.isPending}
                  onClick={() => addKbMut.mutate()}
                >
                  添加知识文档
                </Button>
              </div>
            )}
          </Card>

          <Card className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ImagePlus className="w-4 h-4 text-indigo-500" />
                <h3 className="text-sm font-semibold">
                  表情包保险库 ({(stickersQuery.data ?? []).length}) · 零往返 [表情:标签] 联动
                </h3>
              </div>
              {(stickerCandsQuery.data ?? []).length > 0 && (
                <Badge tone="sky">群有机观察候选 {(stickerCandsQuery.data ?? []).length} 张</Badge>
              )}
            </div>

            {(stickersQuery.data ?? []).length === 0 ? (
              <div className="text-xs text-zinc-500 py-2">暂无已登记表情包素材。</div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 max-h-64 overflow-y-auto">
                {(stickersQuery.data ?? []).map(stk => (
                  <div
                    key={stk.id}
                    className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-2.5 flex items-start justify-between gap-2 text-xs"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold truncate">{stk.name || stk.id}</span>
                        <Badge tone={stk.status === "active" ? "emerald" : "amber"}>
                          {stk.status} · {stk.usageCount}次
                        </Badge>
                      </div>
                      {stk.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {stk.tags.map(tag => (
                            <Badge key={tag} tone="indigo">
                              #{tag}
                            </Badge>
                          ))}
                        </div>
                      )}
                      {stk.description && (
                        <div className="text-zinc-500 line-clamp-1">{stk.description}</div>
                      )}
                    </div>
                    {isAdmin && (
                      <Button
                        size="xs"
                        variant="ghost"
                        loading={
                          deleteStickerMut.isPending && deleteStickerMut.variables === stk.id
                        }
                        onClick={() => deleteStickerMut.mutate(stk.id)}
                      >
                        <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}

            {isAdmin && (
              <div className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <Input
                    value={stkForm.name}
                    onChange={e => setStkForm(f => ({ ...f, name: e.target.value }))}
                    placeholder="表情名称 (如 点赞认可)"
                  />
                  <Input
                    value={stkForm.tagsText}
                    onChange={e => setStkForm(f => ({ ...f, tagsText: e.target.value }))}
                    placeholder="情绪标签 (逗号分隔，如 开心,点赞)"
                  />
                  <Input
                    value={stkForm.description}
                    onChange={e => setStkForm(f => ({ ...f, description: e.target.value }))}
                    placeholder="画面语义简述"
                  />
                </div>
                <div className="flex flex-wrap sm:flex-nowrap gap-2">
                  <Input
                    value={stkForm.urlOrPath}
                    onChange={e => setStkForm(f => ({ ...f, urlOrPath: e.target.value }))}
                    placeholder="图片 HTTPS URL 或 data:image/png;base64,..."
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    className="shrink-0"
                    disabled={!stkForm.name.trim() || !stkForm.urlOrPath.trim()}
                    loading={addStickerMut.isPending}
                    onClick={() => addStickerMut.mutate()}
                  >
                    <Plus className="w-3.5 h-3.5" />
                    添加表情包
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  )
}
