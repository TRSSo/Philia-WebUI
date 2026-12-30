import { useMutation } from "@tanstack/react-query"
import { AlertTriangle, Bell, Copy, ExternalLink, QrCode, ShieldAlert, X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { renderSVG } from "uqr"
import type { NoticeDto } from "../shared/types.js"
import { api } from "./api.js"
import { SchemaForm } from "./SchemaForm.js"
import { Badge, Button, Card, Dialog, Input } from "./ui.js"
import { useUiStore } from "./ui-store.js"

function NoticeInteractionCard({
  notice,
  onHandled,
}: {
  notice: NoticeDto
  onHandled?: () => void
}) {
  const pushToast = useUiStore(s => s.pushToast)
  const [textInput, setTextInput] = useState("")
  const [selectVal, setSelectVal] = useState(
    notice.payload?.kind === "select"
      ? (notice.payload.defaultValue ?? notice.payload.options[0]?.value ?? "")
      : "",
  )
  const [formVal, setFormVal] = useState<Record<string, any>>(
    notice.payload?.kind === "form"
      ? structuredClone((notice.payload.initialValues as Record<string, any>) ?? {})
      : {},
  )

  const [nowMs, setNowMs] = useState(() => Date.now())

  const noticeIdentity = `${notice.id}:${notice.revision ?? 0}`
  useEffect(() => {
    if (!noticeIdentity) return
    setTextInput("")
    if (notice.payload?.kind === "select") {
      setSelectVal(notice.payload.defaultValue ?? notice.payload.options[0]?.value ?? "")
    } else if (notice.payload?.kind === "form") {
      setFormVal(structuredClone((notice.payload.initialValues as Record<string, any>) ?? {}))
    } else {
      setFormVal({})
    }
  }, [noticeIdentity, notice.payload])

  useEffect(() => {
    if (!notice.expiresAt) return
    const timer = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [notice.expiresAt])

  const remainSec =
    typeof notice.expiresAt === "number"
      ? Math.max(0, Math.ceil((notice.expiresAt - nowMs) / 1000))
      : null

  const qrSvg = useMemo(() => {
    if (notice.payload?.kind !== "qr" || !notice.payload.content) return null
    try {
      return renderSVG(notice.payload.content, { border: 2 })
    } catch {
      return null
    }
  }, [notice.payload])

  const handleMutation = useMutation({
    mutationFn: (opts: { data?: string; action?: "submit" | "cancel" }) =>
      api.handleNotice(notice.projectKind, notice.instanceName, notice.id, {
        data: opts.data,
        revision: notice.revision,
        action: opts.action ?? "submit",
      }),
    onSuccess: res => {
      pushToast({
        tone: "success",
        title: `已处理通知: ${notice.name}`,
        detail: res.result || undefined,
      })
      onHandled?.()
    },
    onError: err => {
      pushToast({
        tone: "error",
        title: "通知提交未通过，请重试",
        detail: (err as Error).message,
      })
    },
  })

  const payload = notice.payload

  return (
    <Card className="p-4 space-y-3 border-indigo-500/30">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <Badge tone={notice.priority === "urgent" ? "rose" : "indigo"}>
              {notice.projectKey}
            </Badge>
            <span className="text-sm font-semibold">{notice.name}</span>
          </div>
          {notice.desc && (
            <p className="text-xs text-zinc-600 dark:text-zinc-300 mt-1.5 whitespace-pre-wrap">
              {notice.desc}
            </p>
          )}
        </div>
        {notice.attempt !== undefined && notice.maxAttempts !== undefined && (
          <Badge tone="amber">
            尝试 {notice.attempt}/{notice.maxAttempts}
          </Badge>
        )}
      </div>

      {notice.lastError && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{notice.lastError}</span>
        </div>
      )}

      {/* QR Code Notice */}
      {payload?.kind === "qr" && (
        <div className="flex flex-col items-center gap-3 py-2">
          {payload.imageDataUrl ? (
            <img
              src={payload.imageDataUrl}
              alt="登录二维码"
              className="w-52 h-52 rounded-xl bg-white p-2 border border-zinc-200"
            />
          ) : qrSvg ? (
            <div
              className="w-52 h-52 rounded-xl bg-white p-3 border border-zinc-200 [&>svg]:w-full [&>svg]:h-full"
              // biome-ignore lint/security/noDangerouslySetInnerHtml: trusted local uqr SVG output
              dangerouslySetInnerHTML={{ __html: qrSvg }}
            />
          ) : null}
          <div className="text-xs text-zinc-500 text-center space-y-1">
            <div>{payload.statusText ?? "请使用对应客户端扫描二维码完成授权登录"}</div>
            {remainSec !== null && (
              <div className={remainSec <= 15 ? "text-rose-500 font-medium" : "text-zinc-400"}>
                {remainSec > 0 ? `二维码有效剩余 ${remainSec} 秒` : "二维码已过期，请刷新"}
              </div>
            )}
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <Button
              size="sm"
              variant="primary"
              loading={handleMutation.isPending}
              onClick={() => handleMutation.mutate({ data: "confirmed", action: "submit" })}
            >
              <QrCode className="w-3.5 h-3.5" />
              我已完成扫码
            </Button>
            {payload.content && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  navigator.clipboard?.writeText(payload.content).then(
                    () => pushToast({ tone: "success", title: "已复制二维码原始链接内容" }),
                    () => pushToast({ tone: "error", title: "复制失败，请手动复制" }),
                  )
                }}
              >
                <Copy className="w-3.5 h-3.5" />
                复制内容
              </Button>
            )}
            {payload.refreshable && (
              <Button
                size="sm"
                variant="outline"
                loading={handleMutation.isPending}
                onClick={() => handleMutation.mutate({ data: "refresh", action: "submit" })}
              >
                刷新二维码
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Slider / Captcha Ticket Notice */}
      {payload?.kind === "captcha" && (
        <div className="space-y-3">
          <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950/60 p-3 space-y-2">
            <div className="text-xs text-zinc-600 dark:text-zinc-300">
              {payload.instructions ??
                "请点击下方按钮在新标签页完成滑块验证，并将获取到的 ticket 粘贴到输入框提交："}
            </div>
            {/^https?:\/\//i.test(payload.url) ? (
              <a
                href={payload.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-500 hover:text-indigo-400 break-all"
              >
                <ExternalLink className="w-3.5 h-3.5 shrink-0" />
                打开验证页面 ({payload.url})
              </a>
            ) : (
              <div className="text-xs text-rose-500 break-all">
                已拦截非 HTTP(S) 验证链接: {payload.url}
              </div>
            )}
          </div>
          <Input
            placeholder={payload.ticketLabel ?? "在此粘贴验证 Ticket / 回调码..."}
            value={textInput}
            onChange={e => setTextInput(e.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button
              size="sm"
              variant="primary"
              loading={handleMutation.isPending}
              disabled={!textInput.trim()}
              onClick={() => handleMutation.mutate({ data: textInput.trim() })}
            >
              {payload.submitLabel ?? "提交验证票据"}
            </Button>
          </div>
        </div>
      )}

      {/* Select Notice */}
      {payload?.kind === "select" && (
        <div className="space-y-2.5">
          <select
            value={selectVal}
            onChange={e => setSelectVal(e.target.value)}
            className="h-9 w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-sm"
          >
            {payload.options.map(opt => (
              <option key={opt.value} value={opt.value}>
                {opt.label} {opt.desc ? `(${opt.desc})` : ""}
              </option>
            ))}
          </select>
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="primary"
              loading={handleMutation.isPending}
              onClick={() => handleMutation.mutate({ data: selectVal })}
            >
              确认选择
            </Button>
          </div>
        </div>
      )}

      {/* Confirm Notice */}
      {payload?.kind === "confirm" && (
        <div className="flex justify-end gap-2">
          <Button
            size="sm"
            variant="outline"
            loading={handleMutation.isPending}
            onClick={() => handleMutation.mutate({ data: "false", action: "cancel" })}
          >
            {payload.cancelLabel ?? "取消"}
          </Button>
          <Button
            size="sm"
            variant="primary"
            loading={handleMutation.isPending}
            onClick={() => handleMutation.mutate({ data: "true", action: "submit" })}
          >
            {payload.confirmLabel ?? "确认"}
          </Button>
        </div>
      )}

      {/* Schema Form Notice */}
      {payload?.kind === "form" && (
        <div className="space-y-3">
          <SchemaForm schema={payload.schema} value={formVal} onChange={setFormVal} />
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="primary"
              loading={handleMutation.isPending}
              onClick={() => handleMutation.mutate({ data: JSON.stringify(formVal) })}
            >
              提交表单
            </Button>
          </div>
        </div>
      )}

      {/* Plain Text Input or Info Dismissal */}
      {(!payload || payload.kind === "text" || payload.kind === "info") && (
        <div className="space-y-2.5">
          {notice.input && payload?.kind !== "info" && (
            <Input
              type={
                payload?.kind === "text" && payload.inputMode === "password" ? "password" : "text"
              }
              placeholder={
                payload?.kind === "text" && payload.placeholder
                  ? payload.placeholder
                  : "请输入响应内容（如短信验证码 / 设备锁确认码）..."
              }
              value={textInput}
              onChange={e => setTextInput(e.target.value)}
            />
          )}
          <div className="flex justify-end gap-2">
            {notice.dismissible && (
              <Button
                size="sm"
                variant="ghost"
                loading={handleMutation.isPending}
                onClick={() => handleMutation.mutate({ action: "cancel" })}
              >
                稍后处理
              </Button>
            )}
            <Button
              size="sm"
              variant="primary"
              loading={handleMutation.isPending}
              onClick={() => handleMutation.mutate({ data: notice.input ? textInput : "" })}
            >
              {notice.input ? "提交响应" : "已知晓并关闭"}
            </Button>
          </div>
        </div>
      )}
    </Card>
  )
}

export function NoticeCenterOverlay() {
  const notices = useUiStore(s => s.notices)
  const drawerOpen = useUiStore(s => s.noticeDrawerOpen)
  const setDrawerOpen = useUiStore(s => s.setNoticeDrawerOpen)
  const urgentId = useUiStore(s => s.activeUrgentNoticeId)
  const dismissUrgent = useUiStore(s => s.dismissUrgentNotice)

  const urgentNotice = useMemo(
    () => notices.find(n => `${n.projectKey}:${n.id}` === urgentId) ?? null,
    [notices, urgentId],
  )

  return (
    <>
      {/* Auto-popup urgent login/QR/captcha modal */}
      <Dialog.Root
        open={Boolean(urgentNotice)}
        onOpenChange={open => {
          if (!open && urgentNotice) {
            dismissUrgent(`${urgentNotice.projectKey}:${urgentNotice.id}`, urgentNotice.revision)
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/60 backdrop-blur-xs" />
          <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[92vw] max-w-lg max-h-[90dvh] overflow-y-auto -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-5 shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <Dialog.Title className="text-base font-semibold flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-indigo-500" />
                协议端交互认证请求
              </Dialog.Title>
              <Dialog.Close className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer">
                <X className="w-4 h-4" />
              </Dialog.Close>
            </div>
            {urgentNotice && (
              <NoticeInteractionCard
                notice={urgentNotice}
                onHandled={() =>
                  dismissUrgent(
                    `${urgentNotice.projectKey}:${urgentNotice.id}`,
                    urgentNotice.revision,
                  )
                }
              />
            )}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>

      {/* Slide-over Notice Center Drawer */}
      <Dialog.Root open={drawerOpen} onOpenChange={setDrawerOpen}>
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/50 backdrop-blur-xs" />
          <Dialog.Popup className="fixed right-0 top-0 bottom-0 z-50 w-full max-w-md border-l border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 p-5 shadow-2xl flex flex-col">
            <div className="flex items-center justify-between pb-4 border-b border-zinc-200 dark:border-zinc-800">
              <Dialog.Title className="text-base font-semibold flex items-center gap-2">
                <Bell className="w-4 h-4 text-indigo-500" />
                全局交互通知中心 ({notices.length})
              </Dialog.Title>
              <Dialog.Close className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer">
                <X className="w-4 h-4" />
              </Dialog.Close>
            </div>

            <div className="flex-1 overflow-y-auto py-4 space-y-3">
              {notices.length === 0 ? (
                <div className="text-center text-xs text-zinc-400 py-16">
                  当前没有待处理的扫码登录、滑块验证或运行告警通知
                </div>
              ) : (
                notices.map(n => (
                  <NoticeInteractionCard key={`${n.projectKey}:${n.id}`} notice={n} />
                ))
              )}
            </div>
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  )
}
