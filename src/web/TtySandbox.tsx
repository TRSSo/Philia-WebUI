import { useMutation, useQuery } from "@tanstack/react-query"
import { AtSign, ImagePlus, MessageSquareCode, Play, Send, Square } from "lucide-react"
import { useEffect, useState } from "react"
import { api } from "./api.js"
import { Badge, Button, Card, Input } from "./ui.js"
import { useUiStore } from "./ui-store.js"

export function TtySandbox() {
  const storeTty = useUiStore(s => s.tty)
  const setTty = useUiStore(s => s.setTty)
  const pushToast = useUiStore(s => s.pushToast)

  const [scene, setScene] = useState<"group" | "user">("group")
  const [senderId, setSenderId] = useState("20001")
  const [senderName, setSenderName] = useState("测试开发者")
  const [senderRole, setSenderRole] = useState<"owner" | "admin" | "member">("admin")
  const [groupId, setGroupId] = useState("80001")
  const [groupName, setGroupName] = useState("Philia 插件测试群")
  const [mentionBot, setMentionBot] = useState(false)
  const [imageUrl, setImageUrl] = useState("")
  const [showImageInput, setShowImageInput] = useState(false)
  const [messageText, setMessageText] = useState("/help")

  const ttyQuery = useQuery({
    queryKey: ["tty-state"],
    queryFn: () => api.getTtyState(),
  })

  useEffect(() => {
    if (ttyQuery.data) setTty(ttyQuery.data)
  }, [ttyQuery.data, setTty])

  const tty = storeTty ?? ttyQuery.data

  const toggleMutation = useMutation({
    mutationFn: (start: boolean) => (start ? api.startTty() : api.stopTty()),
    onSuccess: next => {
      setTty(next)
      pushToast({
        tone: "success",
        title: next.running ? "WebTTY 协议沙盒已启动" : "WebTTY 协议沙盒已停止",
      })
    },
    onError: err => {
      pushToast({
        tone: "error",
        title: "切换 WebTTY 沙盒失败",
        detail: (err as Error).message,
      })
    },
  })

  const sendMutation = useMutation({
    mutationFn: async () => {
      const segments = []
      if (mentionBot) {
        segments.push({
          type: "mention" as const,
          targetId: tty?.botSelf.id ?? "10000",
          targetName: tty?.botSelf.name ?? "Philia 沙盒机器人",
        })
      }
      if (messageText.trim()) {
        segments.push({
          type: "text" as const,
          text: mentionBot ? ` ${messageText}` : messageText,
        })
      }
      if (showImageInput && imageUrl.trim()) {
        segments.push({
          type: "image" as const,
          url: imageUrl.trim(),
        })
      }
      if (!segments.length) throw Error("消息内容不能为空")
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
    },
    onError: err => {
      pushToast({
        tone: "error",
        title: "发送沙盒消息失败",
        detail: (err as Error).message,
      })
    },
  })

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[320px_1fr] gap-4 items-start">
      {/* Left control panel */}
      <Card className="p-4 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <MessageSquareCode className="w-4 h-4 text-indigo-500" />
            <h2 className="text-sm font-semibold">WebTTY 聊天调试沙盒</h2>
          </div>
          {tty?.running ? (
            <Badge tone="emerald">监听中</Badge>
          ) : (
            <Badge tone="neutral">未启动</Badge>
          )}
        </div>

        <p className="text-xs text-zinc-500 dark:text-zinc-400">
          内置虚拟实现端服务器（复用 <code className="font-mono">TTY.Impl</code>
          ），无需登录真实聊天软件即可直接联调任意 TypeScript / Rust 应用端插件。
        </p>

        <div className="flex gap-2">
          {tty?.running ? (
            <Button
              size="sm"
              variant="danger"
              className="w-full"
              loading={toggleMutation.isPending}
              onClick={() => toggleMutation.mutate(false)}
            >
              <Square className="w-3.5 h-3.5" />
              停止沙盒服务
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              className="w-full"
              loading={toggleMutation.isPending}
              onClick={() => toggleMutation.mutate(true)}
            >
              <Play className="w-3.5 h-3.5" />
              一键启动沙盒
            </Button>
          )}
        </div>

        {tty?.running && (
          <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/60 p-2.5 space-y-1 text-xs">
            <div className="text-zinc-500">Socket 接入地址（已在配置下拉框自动注入）：</div>
            <div className="font-mono text-[11px] break-all text-indigo-500">
              file://{tty.listenPath}
            </div>
            <div className="text-zinc-500 pt-1">
              已接入应用端客户端数：<strong>{tty.connectedClients}</strong>
            </div>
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
      </Card>

      {/* Right IM Chat Viewport */}
      <Card className="flex flex-col h-[580px] overflow-hidden">
        <div className="px-4 py-3 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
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
          <Badge tone="indigo">{tty?.messages.length ?? 0} 条消息记录</Badge>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3 bg-zinc-50/50 dark:bg-zinc-950/50">
          {!tty?.messages.length ? (
            <div className="h-full flex items-center justify-center text-xs text-zinc-400 text-center px-6">
              启动沙盒并在下方发送指令（如 /help），所有连接至 WebTTY
              的应用端插件响应都会实时渲染为聊天气泡。
            </div>
          ) : (
            tty.messages.map(m => {
              const isInbound = m.direction === "inbound"
              return (
                <div
                  key={m.id}
                  className={`flex flex-col ${isInbound ? "items-end" : "items-start"}`}
                >
                  <div className="text-[11px] text-zinc-400 mb-1 px-1">
                    {m.senderName} ({m.senderId}){" "}
                    {new Date(m.timestamp).toLocaleTimeString("zh-CN", { hour12: false })}
                  </div>
                  <div
                    className={`max-w-[78%] rounded-2xl px-3.5 py-2 text-sm shadow-2xs break-words whitespace-pre-wrap ${
                      isInbound
                        ? "bg-indigo-600 text-white rounded-br-sm"
                        : "bg-white dark:bg-zinc-800 text-zinc-900 dark:text-zinc-100 border border-zinc-200 dark:border-zinc-700 rounded-bl-sm"
                    }`}
                  >
                    {m.summary}
                  </div>
                </div>
              )
            })
          )}
        </div>

        <div className="p-3 border-t border-zinc-200 dark:border-zinc-800 space-y-2 bg-white dark:bg-zinc-900">
          <div className="flex items-center gap-2">
            <Button
              size="xs"
              variant={mentionBot ? "primary" : "outline"}
              onClick={() => setMentionBot(v => !v)}
            >
              <AtSign className="w-3 h-3" />
              @机器人
            </Button>
            <Button
              size="xs"
              variant={showImageInput ? "primary" : "outline"}
              onClick={() => setShowImageInput(v => !v)}
            >
              <ImagePlus className="w-3 h-3" />
              附带图片消息段
            </Button>
          </div>

          {showImageInput && (
            <Input
              placeholder="输入模拟图片 URL（如 https://example.com/test.png）..."
              value={imageUrl}
              onChange={e => setImageUrl(e.target.value)}
            />
          )}

          <div className="flex items-center gap-2">
            <Input
              placeholder="输入测试消息或插件指令（按 Enter 立即注入事件）..."
              value={messageText}
              onChange={e => setMessageText(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault()
                  sendMutation.mutate()
                }
              }}
            />
            <Button
              variant="primary"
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
