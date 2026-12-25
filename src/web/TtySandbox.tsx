import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AtSign,
  CornerUpLeft,
  Hand,
  ImagePlus,
  Link2,
  MessageSquareCode,
  Paperclip,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  Square,
  Trash2,
  UserPlus,
  X,
} from "lucide-react"
import { useEffect, useRef, useState } from "react"
import type { TtyModeConfig, TtySegmentInput, TtySimulateEventInput } from "../shared/types.js"
import { api } from "./api.js"
import { Badge, Button, Card, Input } from "./ui.js"
import { useUiStore } from "./ui-store.js"

interface StagedAttachment {
  kind: "image" | "file"
  name: string
  mimeType: string
  base64Data: string
  previewUrl?: string
}

export function TtySandbox() {
  const queryClient = useQueryClient()
  const storeTty = useUiStore(s => s.tty)
  const setTty = useUiStore(s => s.setTty)
  const pushToast = useUiStore(s => s.pushToast)

  // Connection mode & existing config attachment state
  const [roleMode, setRoleMode] = useState<"Client" | "Server">("Client")
  const [selectedTargetKey, setSelectedTargetKey] = useState<string>("")
  const [transport, setTransport] = useState<"Socket" | "WebSocket">("Socket")
  const [customEndpoint, setCustomEndpoint] = useState<string>("")

  // Conversation context state
  const [scene, setScene] = useState<"group" | "user">("group")
  const [senderId, setSenderId] = useState("20001")
  const [senderName, setSenderName] = useState("测试开发者")
  const [senderRole, setSenderRole] = useState<"owner" | "admin" | "member">("admin")
  const [groupId, setGroupId] = useState("80001")
  const [groupName, setGroupName] = useState("Philia 插件测试群")
  const [mentionBot, setMentionBot] = useState(false)
  const [replyTarget, setReplyTarget] = useState<{ id: string; summary: string } | null>(null)
  const [imageUrl, setImageUrl] = useState("")
  const [showImageInput, setShowImageInput] = useState(false)
  const [attachments, setAttachments] = useState<StagedAttachment[]>([])
  const [messageText, setMessageText] = useState("/help")
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const timelineEndRef = useRef<HTMLDivElement | null>(null)

  const ttyQuery = useQuery({
    queryKey: ["tty-state"],
    queryFn: () => api.getTtyState(),
  })

  const targetsQuery = useQuery({
    queryKey: ["tty-targets"],
    queryFn: () => api.getTtyTargets(),
  })

  useEffect(() => {
    if (ttyQuery.data) setTty(ttyQuery.data)
  }, [ttyQuery.data, setTty])

  const tty = storeTty ?? ttyQuery.data
  const targets = targetsQuery.data ?? []

  // Auto-select first Server target when targets arrive and WebTTY is not running yet
  useEffect(() => {
    if (tty?.running) {
      if (tty.role) setRoleMode(tty.role)
      if (tty.transport) setTransport(tty.transport)
      if (tty.targetKey) setSelectedTargetKey(tty.targetKey)
      return
    }
    if (!selectedTargetKey && targets.length > 0) {
      const firstServer = targets.find(t => t.rpcRole === "Server")
      if (firstServer) {
        setRoleMode("Client")
        setSelectedTargetKey(firstServer.key)
        setTransport(firstServer.rpcType === "WebSocket" ? "WebSocket" : "Socket")
        setCustomEndpoint(firstServer.endpoint)
      } else {
        setRoleMode("Server")
      }
    }
  }, [targets, tty?.running, tty?.role, tty?.transport, tty?.targetKey, selectedTargetKey])

  const msgCount = tty?.messages.length ?? 0
  // Auto-scroll timeline on new message
  useEffect(() => {
    if (msgCount > 0) {
      timelineEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" })
    }
  }, [msgCount])

  const handlePickTarget = (key: string) => {
    setSelectedTargetKey(key)
    if (!key || key === "__custom__") return
    const matched = targets.find(t => t.key === key)
    if (matched) {
      setRoleMode(matched.suggestedTtyRole)
      setTransport(matched.rpcType === "WebSocket" ? "WebSocket" : "Socket")
      setCustomEndpoint(matched.endpoint)
    }
  }

  const handleSelectLocalFiles = async (files: FileList | null) => {
    if (!files?.length) return
    const added: StagedAttachment[] = []
    for (const file of Array.from(files)) {
      if (file.size > 8 * 1024 * 1024) {
        pushToast({ tone: "error", title: `文件 ${file.name} 超过 8MB 沙盒限制` })
        continue
      }
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result ?? ""))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(file)
      })
      const base64Data = dataUrl.replace(/^data:[^;]+;base64,/, "")
      const isImg = file.type.startsWith("image/")
      added.push({
        kind: isImg ? "image" : "file",
        name: file.name,
        mimeType: file.type || "application/octet-stream",
        base64Data,
        ...(isImg ? { previewUrl: dataUrl } : {}),
      })
    }
    if (added.length) setAttachments(prev => [...prev, ...added])
  }

  const buildStartPayload = (): TtyModeConfig => {
    if (roleMode === "Client") {
      if (selectedTargetKey && selectedTargetKey !== "__custom__") {
        return {
          role: "Client",
          targetKey: selectedTargetKey,
        }
      }
      return {
        role: "Client",
        type: transport,
        path: customEndpoint.trim(),
      }
    }
    // Server mode
    if (selectedTargetKey && selectedTargetKey !== "__custom__") {
      return {
        role: "Server",
        targetKey: selectedTargetKey,
      }
    }
    return {
      role: "Server",
      type: transport,
      ...(customEndpoint.trim()
        ? {
            path: transport === "WebSocket" ? Number(customEndpoint.trim()) : customEndpoint.trim(),
          }
        : {}),
    }
  }

  const startMutation = useMutation({
    mutationFn: (cfg: TtyModeConfig) => api.startTty(cfg),
    onSuccess: next => {
      setTty(next)
      queryClient.invalidateQueries({ queryKey: ["topology"] })
      pushToast({
        tone: "success",
        title:
          next.role === "Client"
            ? `WebTTY 客户端已发起连接 (${next.targetKey ?? next.targetEndpoint ?? ""})`
            : "WebTTY 虚拟服务端已启动监听",
      })
    },
    onError: err => {
      pushToast({
        tone: "error",
        title: "启动或连接 WebTTY 失败",
        detail: (err as Error).message,
      })
    },
  })

  const stopMutation = useMutation({
    mutationFn: () => api.stopTty(),
    onSuccess: next => {
      setTty(next)
      queryClient.invalidateQueries({ queryKey: ["topology"] })
      pushToast({ tone: "info", title: "WebTTY 会话已断开停止" })
    },
    onError: err => {
      pushToast({
        tone: "error",
        title: "停止 WebTTY 失败",
        detail: (err as Error).message,
      })
    },
  })

  const clearMutation = useMutation({
    mutationFn: () => api.clearTtyMessages(),
    onSuccess: next => {
      setTty(next)
      setReplyTarget(null)
    },
  })

  const sendMutation = useMutation({
    mutationFn: async () => {
      const segments: TtySegmentInput[] = []
      if (replyTarget) {
        segments.push({
          type: "reply",
          targetId: replyTarget.id,
        })
      }
      if (mentionBot) {
        segments.push({
          type: "mention",
          targetId: tty?.botSelf.id ?? "10000",
          targetName: tty?.botSelf.name ?? "Philia 沙盒机器人",
        })
      }
      if (messageText.trim()) {
        segments.push({
          type: "text",
          text: mentionBot ? ` ${messageText}` : messageText,
        })
      }
      if (showImageInput && imageUrl.trim()) {
        segments.push({
          type: "image",
          url: imageUrl.trim(),
        })
      }
      for (const att of attachments) {
        segments.push({
          type: att.kind,
          name: att.name,
          mimeType: att.mimeType,
          base64Data: att.base64Data,
        })
      }
      if (!segments.length) throw Error("消息内容或附件不能为空")
      return api.sendTtyMessage({
        scene,
        senderId,
        senderName,
        senderRole,
        groupId,
        groupName,
        segments,
      })
    },
    onSuccess: next => {
      setTty(next)
      setMessageText("")
      setImageUrl("")
      setReplyTarget(null)
      setAttachments([])
    },
    onError: err => {
      pushToast({
        tone: "error",
        title: "发送沙盒消息失败",
        detail: (err as Error).message,
      })
    },
  })

  const eventMutation = useMutation({
    mutationFn: (payload: TtySimulateEventInput) =>
      api.simulateTtyEvent({
        scene,
        senderId,
        senderName,
        groupId,
        groupName,
        ...payload,
      }),
    onSuccess: next => {
      setTty(next)
    },
    onError: err => {
      pushToast({
        tone: "error",
        title: "注入模拟事件失败",
        detail: (err as Error).message,
      })
    },
  })

  const extractButtonsFromSegments = (segments: Array<Record<string, any>>) => {
    const out: Array<{ label: string; link?: string; input?: string; callback?: string }> = []
    const visit = (item: any) => {
      if (!item || typeof item !== "object") return
      if (Array.isArray(item)) {
        for (const sub of item) visit(sub)
        return
      }
      if (item.type === "button") {
        visit(item.data)
        return
      }
      if (typeof item.text === "string" || typeof item.label === "string") {
        out.push({
          label: String(item.text ?? item.label),
          link: typeof item.link === "string" ? item.link : undefined,
          input: typeof item.input === "string" ? item.input : undefined,
          callback:
            typeof item.callback === "string"
              ? item.callback
              : typeof item.data === "string"
                ? item.data
                : undefined,
        })
      }
      if (Array.isArray(item.buttons)) visit(item.buttons)
      if (Array.isArray(item.rows)) visit(item.rows)
    }
    visit(segments)
    return out
  }

  const renderStatusBadge = () => {
    if (!tty?.running) return <Badge tone="neutral">未启动</Badge>
    if (tty.connectionStatus === "connected") {
      return <Badge tone="emerald">已连接 ({tty.connectedClients})</Badge>
    }
    if (tty.connectionStatus === "connecting") {
      return <Badge tone="amber">连接目标中...</Badge>
    }
    if (tty.connectionStatus === "error") {
      return <Badge tone="rose">连接异常</Badge>
    }
    return <Badge tone="indigo">监听中 ({tty.connectedClients})</Badge>
  }

  const serverTargets = targets.filter(t => t.rpcRole === "Server")
  const clientTargets = targets.filter(t => t.rpcRole === "Client")
  const canDispatch = !tty?.running
    ? roleMode === "Server"
    : tty.role === "Client"
      ? tty.connectedClients > 0
      : true

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[350px_1fr] gap-4 items-start">
      <Card className="p-4 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <MessageSquareCode className="w-4 h-4 text-indigo-500" />
            <h2 className="text-sm font-semibold">全事件 WebTTY 调试终端</h2>
          </div>
          {renderStatusBadge()}
        </div>

        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          既可作为 <strong>客户端 (Client)</strong> 直连任意已有 Server 项目配置进行联调，也可作为{" "}
          <strong>虚拟服务端 (Server)</strong> 供 Client 插件接入。
        </p>

        {/* Connection Mode & Existing Config Selector */}
        <div className="space-y-2.5 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/50 p-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-zinc-600 dark:text-zinc-300 flex items-center gap-1.5">
              <Link2 className="w-3.5 h-3.5 text-indigo-500" />
              连接角色与目标配置
            </span>
            <button
              type="button"
              onClick={() => targetsQuery.refetch()}
              className="text-[11px] text-zinc-400 hover:text-indigo-500 inline-flex items-center gap-1 cursor-pointer"
              title="刷新已有配置列表"
            >
              <RefreshCw className="w-3 h-3" />
              刷新配置
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => {
                setRoleMode("Client")
                if (selectedTargetKey && selectedTargetKey !== "__custom__") {
                  const t = targets.find(x => x.key === selectedTargetKey)
                  if (t?.rpcRole !== "Server") {
                    const firstSrv = serverTargets[0]
                    setSelectedTargetKey(firstSrv ? firstSrv.key : "__custom__")
                    if (firstSrv) {
                      setTransport(firstSrv.rpcType === "WebSocket" ? "WebSocket" : "Socket")
                      setCustomEndpoint(firstSrv.endpoint)
                    }
                  }
                } else if (!selectedTargetKey && serverTargets[0]) {
                  setSelectedTargetKey(serverTargets[0].key)
                  setTransport(serverTargets[0].rpcType === "WebSocket" ? "WebSocket" : "Socket")
                  setCustomEndpoint(serverTargets[0].endpoint)
                }
              }}
              className={`h-8 rounded-lg text-xs font-medium border cursor-pointer ${
                roleMode === "Client"
                  ? "bg-indigo-600 text-white border-indigo-500"
                  : "border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
              }`}
            >
              客户端直连 (Client)
            </button>
            <button
              type="button"
              onClick={() => {
                setRoleMode("Server")
                if (selectedTargetKey && selectedTargetKey !== "__custom__") {
                  const t = targets.find(x => x.key === selectedTargetKey)
                  if (t?.rpcRole === "Server") {
                    setSelectedTargetKey("")
                    setCustomEndpoint("")
                  }
                }
              }}
              className={`h-8 rounded-lg text-xs font-medium border cursor-pointer ${
                roleMode === "Server"
                  ? "bg-indigo-600 text-white border-indigo-500"
                  : "border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900"
              }`}
            >
              服务端监听 (Server)
            </button>
          </div>

          {roleMode === "Client" ? (
            <div className="space-y-2">
              <div>
                <label className="text-[11px] text-zinc-500">选择要连接的已有配置 (Server)</label>
                <select
                  value={selectedTargetKey || (serverTargets.length === 0 ? "__custom__" : "")}
                  onChange={e => handlePickTarget(e.target.value)}
                  className="mt-0.5 h-9 w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
                >
                  {serverTargets.length === 0 && (
                    <option value="__custom__">手工输入自定义 Socket / WS 地址...</option>
                  )}
                  {serverTargets.map(t => {
                    const running = t.state === "RUNNING_CLEAN" || t.state === "RUNNING_DIRTY"
                    return (
                      <option key={t.key} value={t.key}>
                        {running ? "🟢 [运行中]" : "⚪ [未启动]"} {t.key} ({t.typeName} ·{" "}
                        {t.rpcType})
                      </option>
                    )
                  })}
                  {serverTargets.length > 0 && (
                    <option value="__custom__">手工输入自定义 Socket / WS 地址...</option>
                  )}
                </select>
              </div>

              {(selectedTargetKey === "__custom__" || serverTargets.length === 0) && (
                <div className="grid grid-cols-[104px_1fr] gap-1.5">
                  <select
                    value={transport}
                    onChange={e => setTransport(e.target.value as "Socket" | "WebSocket")}
                    className="h-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 text-xs"
                  >
                    <option value="Socket">Socket</option>
                    <option value="WebSocket">WebSocket</option>
                  </select>
                  <Input
                    placeholder={
                      transport === "WebSocket"
                        ? "ws://127.0.0.1:2536"
                        : "App/my-bot 或 tcp://127.0.0.1:9000"
                    }
                    value={customEndpoint}
                    onChange={e => setCustomEndpoint(e.target.value)}
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <div>
                <label className="text-[11px] text-zinc-500">监听绑定方式</label>
                <select
                  value={selectedTargetKey}
                  onChange={e => handlePickTarget(e.target.value)}
                  className="mt-0.5 h-9 w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
                >
                  <option value="">默认内置沙盒路径 (Project/TTY/Philia)</option>
                  {clientTargets.map(t => (
                    <option key={t.key} value={t.key}>
                      匹配已有客户端配置: {t.key} ({t.rpcType} → {t.endpoint || "默认"})
                    </option>
                  ))}
                  <option value="__custom__">自定义监听 Socket 路径或 WS 端口...</option>
                </select>
              </div>

              {selectedTargetKey === "__custom__" && (
                <div className="grid grid-cols-[104px_1fr] gap-1.5">
                  <select
                    value={transport}
                    onChange={e => setTransport(e.target.value as "Socket" | "WebSocket")}
                    className="h-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2 text-xs"
                  >
                    <option value="Socket">Socket</option>
                    <option value="WebSocket">WebSocket</option>
                  </select>
                  <Input
                    placeholder={
                      transport === "WebSocket"
                        ? "监听端口 (如 2536，0 为随机)"
                        : "自定义 Socket 路径"
                    }
                    value={customEndpoint}
                    onChange={e => setCustomEndpoint(e.target.value)}
                  />
                </div>
              )}
            </div>
          )}

          <div className="flex gap-2 pt-1">
            <Button
              size="sm"
              variant="primary"
              className="flex-1"
              loading={startMutation.isPending}
              onClick={() => startMutation.mutate(buildStartPayload())}
            >
              <Play className="w-3.5 h-3.5" />
              {tty?.running
                ? roleMode === "Client"
                  ? "切换/重连目标"
                  : "应用并重启监听"
                : roleMode === "Client"
                  ? "连接目标配置"
                  : "启动沙盒监听"}
            </Button>
            {tty?.running && (
              <Button
                size="sm"
                variant="danger"
                loading={stopMutation.isPending}
                onClick={() => stopMutation.mutate()}
              >
                <Square className="w-3.5 h-3.5" />
                断开
              </Button>
            )}
          </div>
        </div>

        {tty?.running && (
          <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/60 p-2.5 space-y-1.5 text-xs">
            <div className="flex items-center justify-between text-zinc-500">
              <span>
                当前模式:{" "}
                <strong className="text-zinc-800 dark:text-zinc-200">
                  {tty.transport ?? "Socket"} · {tty.role ?? "Server"}
                </strong>
              </span>
              <span>
                活动对端: <strong>{tty.connectedClients}</strong>
              </span>
            </div>
            <div className="font-mono text-[11px] break-all text-indigo-500">
              {tty.role === "Client"
                ? `${tty.targetKey ? `${tty.targetKey} → ` : ""}${tty.targetEndpoint ?? tty.listenPath}`
                : tty.transport === "WebSocket"
                  ? tty.listenPath
                  : `file://${tty.listenPath}`}
            </div>
            {tty.role === "Client" && tty.connectedClients === 0 && (
              <div className="text-[11px] text-amber-600 dark:text-amber-400">
                等待目标服务端握手响应（若目标项目尚未启动，启动后将自动建立连接）。
              </div>
            )}
            {(tty.peers?.filter(p => p.open).length ?? 0) > 0 && (
              <div className="flex flex-wrap gap-1 pt-0.5">
                {tty.peers
                  ?.filter(p => p.open)
                  .map((p, idx) => (
                    <Badge key={`${p.id}-${idx}`} tone="emerald">
                      对端: {p.name} {p.id ? `(${p.id.slice(-6)})` : ""}
                    </Badge>
                  ))}
              </div>
            )}
          </div>
        )}

        <div className="space-y-3 pt-2 border-t border-zinc-200 dark:border-zinc-800">
          <div className="text-xs font-semibold text-zinc-500">模拟会话上下文</div>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => setScene("group")}
              className={`h-8 rounded-lg text-xs font-medium border cursor-pointer ${
                scene === "group"
                  ? "bg-indigo-600 text-white border-indigo-500"
                  : "border-zinc-300 dark:border-zinc-700"
              }`}
            >
              群聊场景 (group)
            </button>
            <button
              type="button"
              onClick={() => setScene("user")}
              className={`h-8 rounded-lg text-xs font-medium border cursor-pointer ${
                scene === "user"
                  ? "bg-indigo-600 text-white border-indigo-500"
                  : "border-zinc-300 dark:border-zinc-700"
              }`}
            >
              私聊场景 (user)
            </button>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="text-[11px] text-zinc-500">发送者 ID</label>
              <Input value={senderId} onChange={e => setSenderId(e.target.value)} />
            </div>
            <div>
              <label className="text-[11px] text-zinc-500">发送者昵称</label>
              <Input value={senderName} onChange={e => setSenderName(e.target.value)} />
            </div>
          </div>

          {scene === "group" && (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-[11px] text-zinc-500">测试群号</label>
                  <Input value={groupId} onChange={e => setGroupId(e.target.value)} />
                </div>
                <div>
                  <label className="text-[11px] text-zinc-500">群角色权限</label>
                  <select
                    value={senderRole}
                    onChange={e => setSenderRole(e.target.value as any)}
                    className="h-9 w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-2.5 text-xs"
                  >
                    <option value="owner">群主 (owner)</option>
                    <option value="admin">管理员 (admin)</option>
                    <option value="member">普通成员 (member)</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="text-[11px] text-zinc-500">测试群名称</label>
                <Input value={groupName} onChange={e => setGroupName(e.target.value)} />
              </div>
            </>
          )}
        </div>

        <div className="space-y-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
          <div className="text-xs font-semibold text-zinc-500">通知与请求事件模拟器</div>
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              size="xs"
              variant="outline"
              disabled={!canDispatch}
              loading={eventMutation.isPending}
              onClick={() => eventMutation.mutate({ eventKind: "poke" })}
            >
              <Hand className="w-3 h-3" />
              戳一戳机器人
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!canDispatch}
              loading={eventMutation.isPending}
              onClick={() =>
                eventMutation.mutate({
                  eventKind: scene === "group" ? "group_recall" : "friend_recall",
                })
              }
            >
              <RotateCcw className="w-3 h-3" />
              撤回最近消息
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!canDispatch}
              loading={eventMutation.isPending}
              onClick={() => eventMutation.mutate({ eventKind: "group_member_increase" })}
            >
              <UserPlus className="w-3 h-3" />
              模拟新员入群
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!canDispatch}
              loading={eventMutation.isPending}
              onClick={() =>
                eventMutation.mutate({
                  eventKind: "friend_request",
                  comment: "你好，请求添加机器人好友",
                })
              }
            >
              好友添加请求
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!canDispatch}
              loading={eventMutation.isPending}
              onClick={() =>
                eventMutation.mutate({
                  eventKind: "group_add_request",
                  comment: "申请加入测试群",
                })
              }
            >
              加群验证请求
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!canDispatch}
              loading={eventMutation.isPending}
              onClick={() =>
                eventMutation.mutate({
                  eventKind: "group_invite_request",
                  comment: "邀请机器人进群",
                })
              }
            >
              群聊邀请请求
            </Button>
          </div>
        </div>
      </Card>

      <Card
        className="flex flex-col h-[680px] overflow-hidden"
        onDragOver={e => e.preventDefault()}
        onDrop={e => {
          e.preventDefault()
          handleSelectLocalFiles(e.dataTransfer.files)
        }}
      >
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between gap-2">
          <div>
            <div className="text-sm font-semibold">
              {scene === "group"
                ? `${groupName} (${groupId})`
                : `与 ${tty?.botSelf.name ?? "沙盒机器人"} 私聊`}
            </div>
            <div className="text-xs text-zinc-500">
              机器人身份: {tty?.botSelf.name ?? "Philia 沙盒机器人"} ({tty?.botSelf.id ?? "10000"})
            </div>
          </div>
          <div className="flex items-center gap-2">
            {(tty?.pendingRequests?.filter(r => r.status === "pending").length ?? 0) > 0 && (
              <Badge tone="amber">
                {tty?.pendingRequests?.filter(r => r.status === "pending").length} 条待处理请求
              </Badge>
            )}
            <Badge tone="indigo">{tty?.messages.length ?? 0} 条记录</Badge>
            {(tty?.messages.length ?? 0) > 0 && (
              <Button
                size="xs"
                variant="ghost"
                loading={clearMutation.isPending}
                onClick={() => clearMutation.mutate()}
                title="清空当前沙盒时间线消息"
              >
                <Trash2 className="w-3.5 h-3.5" />
                清空
              </Button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-zinc-50/50 dark:bg-zinc-950/50">
          {!tty?.messages.length ? (
            <div className="h-full flex items-center justify-center text-xs text-zinc-400 text-center px-6">
              在左侧选择已有 Server
              配置以客户端直连（或启动内置服务端监听），随后即可发送指令、拖拽图片/文件或注入模拟事件。该连接亦会实时呈现在「RPC
              拓扑图」中。
            </div>
          ) : (
            tty.messages.map(m => {
              if (m.direction === "system") {
                return (
                  <div key={m.id} className="flex justify-center">
                    <span className="px-3 py-1 rounded-full bg-zinc-200/80 dark:bg-zinc-800/90 text-[11px] text-zinc-600 dark:text-zinc-300">
                      {m.summary}
                    </span>
                  </div>
                )
              }

              const isInbound = m.direction === "inbound"
              const buttons = extractButtonsFromSegments(m.segments ?? [])
              const inlineImages = (m.segments ?? []).filter(
                s =>
                  s?.type === "image" &&
                  ((typeof s.data === "string" && s.data.startsWith("base64://")) ||
                    typeof s.url === "string"),
              )

              return (
                <div
                  key={m.id}
                  className={`flex flex-col ${isInbound ? "items-end" : "items-start"}`}
                >
                  <div className="text-[11px] text-zinc-400 mb-1 px-1 flex items-center gap-1.5">
                    <span>
                      {m.senderName} ({m.senderId}){" "}
                      {new Date(m.timestamp).toLocaleTimeString("zh-CN", { hour12: false })}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setReplyTarget({
                          id: m.id,
                          summary: m.summary.slice(0, 36),
                        })
                      }
                      className="text-zinc-400 hover:text-indigo-500 inline-flex items-center gap-0.5 cursor-pointer"
                      title="引用回复该消息"
                    >
                      <CornerUpLeft className="w-3 h-3" />
                      回复
                    </button>
                    {m.recalled && <Badge tone="rose">已撤回</Badge>}
                  </div>
                  <div
                    className={`max-w-[78%] rounded-2xl px-3.5 py-2 text-sm shadow-2xs break-words whitespace-pre-wrap space-y-2 ${
                      m.recalled ? "opacity-50 line-through " : ""
                    }${
                      isInbound
                        ? "bg-indigo-600 text-white rounded-br-sm"
                        : "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 border border-zinc-200 dark:border-zinc-700 rounded-bl-sm"
                    }`}
                  >
                    <div>{m.summary}</div>

                    {inlineImages.length > 0 && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {inlineImages.map((img, i) => {
                          const src =
                            typeof img.data === "string" && img.data.startsWith("base64://")
                              ? `data:${img.mimeType || "image/png"};base64,${img.data.slice("base64://".length)}`
                              : img.url
                          return (
                            <img
                              key={i}
                              src={src}
                              alt={img.name || "image"}
                              className="max-h-36 rounded-lg border border-black/10 object-contain"
                            />
                          )
                        })}
                      </div>
                    )}

                    {buttons.length > 0 && (
                      <div className="flex flex-wrap gap-1.5 pt-1.5 border-t border-zinc-200/40 dark:border-zinc-700/60">
                        {buttons.map((btn, idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => {
                              if (btn.link && /^https?:\/\//i.test(btn.link)) {
                                window.open(btn.link, "_blank", "noopener,noreferrer")
                              } else if (btn.input) {
                                setMessageText(btn.input)
                              } else if (btn.callback) {
                                eventMutation.mutate({
                                  eventKind: "button_callback",
                                  callbackData: btn.callback,
                                })
                              }
                            }}
                            className="px-2.5 py-1 rounded-md bg-indigo-500/15 hover:bg-indigo-500/25 text-indigo-700 dark:text-indigo-200 border border-indigo-400/30 text-xs font-medium cursor-pointer"
                          >
                            {btn.label}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )
            })
          )}
          <div ref={timelineEndRef} />
        </div>

        <div className="p-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2 bg-white dark:bg-zinc-900">
          {replyTarget && (
            <div className="flex items-center justify-between gap-2 rounded-lg bg-indigo-500/10 border border-indigo-500/30 px-2.5 py-1 text-xs text-indigo-700 dark:text-indigo-300">
              <span className="truncate">
                引用回复 #{replyTarget.id.slice(-6)}: {replyTarget.summary}
              </span>
              <button
                type="button"
                onClick={() => setReplyTarget(null)}
                className="text-zinc-400 hover:text-rose-500 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {attachments.length > 0 && (
            <div className="flex flex-wrap gap-2 pb-1">
              {attachments.map((att, idx) => (
                <div
                  key={`${att.name}-${idx}`}
                  className="flex items-center gap-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800 px-2.5 py-1 text-xs"
                >
                  {att.previewUrl && (
                    <img
                      src={att.previewUrl}
                      alt={att.name}
                      className="w-5 h-5 rounded object-cover"
                    />
                  )}
                  <span className="truncate max-w-[140px]">{att.name}</span>
                  <button
                    type="button"
                    onClick={() => setAttachments(prev => prev.filter((_, i) => i !== idx))}
                    className="text-zinc-400 hover:text-rose-500 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={e => {
                handleSelectLocalFiles(e.target.files)
                e.target.value = ""
              }}
            />
            <Button
              size="xs"
              variant={mentionBot ? "primary" : "outline"}
              onClick={() => setMentionBot(v => !v)}
            >
              <AtSign className="w-3 h-3" />
              @机器人
            </Button>
            <Button size="xs" variant="outline" onClick={() => fileInputRef.current?.click()}>
              <Paperclip className="w-3 h-3" />
              上传本地图片/文件
            </Button>
            <Button
              size="xs"
              variant={showImageInput ? "primary" : "outline"}
              onClick={() => setShowImageInput(v => !v)}
            >
              <ImagePlus className="w-3 h-3" />
              远程图片 URL
            </Button>
          </div>

          {showImageInput && (
            <Input
              placeholder="输入模拟发送的图片 URL (如 https://example.com/pic.png)"
              value={imageUrl}
              onChange={e => setImageUrl(e.target.value)}
            />
          )}

          <div className="flex gap-2">
            <Input
              placeholder={
                canDispatch
                  ? "输入消息或机器人触发指令（回车立即投递事件）..."
                  : "请先在左侧连接处于运行中的目标配置..."
              }
              value={messageText}
              disabled={!canDispatch}
              onChange={e => setMessageText(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault()
                  if (
                    canDispatch &&
                    (messageText.trim() || attachments.length > 0 || imageUrl.trim())
                  ) {
                    sendMutation.mutate()
                  }
                }
              }}
            />
            <Button
              variant="primary"
              disabled={!canDispatch}
              loading={sendMutation.isPending}
              onClick={() => sendMutation.mutate()}
            >
              <Send className="w-4 h-4" />
              发送
            </Button>
          </div>
        </div>
      </Card>
    </div>
  )
}
