import { Dialog, Switch, Tabs, Tooltip } from "@base-ui/react"
import { AlertTriangle, CheckCircle2, Info, Loader2, X } from "lucide-react"
import type React from "react"
import type { ProjectRuntimeState } from "../shared/types.js"
import { useUiStore } from "./ui-store.js"

export { Dialog, Switch, Tabs, Tooltip }

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ")
}

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "outline" | "ghost" | "danger" | "warning"
  size?: "xs" | "sm" | "md"
  loading?: boolean
}

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonProps) {
  const variants: Record<NonNullable<ButtonProps["variant"]>, string> = {
    primary:
      "bg-indigo-600 text-white hover:bg-indigo-500 shadow-sm shadow-indigo-600/20 border border-indigo-500/40",
    secondary:
      "bg-zinc-200/80 text-zinc-900 hover:bg-zinc-300/80 dark:bg-zinc-800 dark:text-zinc-100 dark:hover:bg-zinc-700 border border-zinc-300/70 dark:border-zinc-700/80",
    outline:
      "bg-transparent text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800/70 border border-zinc-300 dark:border-zinc-700",
    ghost:
      "bg-transparent text-zinc-600 hover:text-zinc-900 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:text-zinc-100 dark:hover:bg-zinc-800/60 border border-transparent",
    danger:
      "bg-rose-600/15 text-rose-700 hover:bg-rose-600/25 dark:text-rose-300 border border-rose-500/30",
    warning:
      "bg-amber-500/15 text-amber-800 hover:bg-amber-500/25 dark:text-amber-300 border border-amber-500/30",
  }
  const sizes: Record<NonNullable<ButtonProps["size"]>, string> = {
    xs: "h-7 px-2.5 text-xs gap-1.5 rounded-md",
    sm: "h-8 px-3 text-xs gap-1.5 rounded-lg",
    md: "h-9 px-3.5 text-sm gap-2 rounded-lg",
  }
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={cx(
        "inline-flex items-center justify-center font-medium transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed select-none",
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {loading && <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />}
      {children}
    </button>
  )
}

export function Input({ className, ...props }: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cx(
        "h-9 w-full rounded-lg border border-zinc-300 dark:border-zinc-700/90 bg-white dark:bg-zinc-900/90 px-3 text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-400 dark:placeholder:text-zinc-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 focus:border-indigo-500 disabled:opacity-60 transition",
        className,
      )}
      {...props}
    />
  )
}

export function Card({ className, children, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cx(
        "rounded-xl border border-zinc-200/90 dark:border-zinc-800/90 bg-white/95 dark:bg-zinc-900/70 shadow-xs",
        className,
      )}
      {...rest}
    >
      {children}
    </div>
  )
}

export function Badge({
  tone = "neutral",
  children,
  className,
}: {
  tone?: "neutral" | "indigo" | "emerald" | "amber" | "rose" | "sky"
  children: React.ReactNode
  className?: string
}) {
  const tones: Record<string, string> = {
    neutral:
      "bg-zinc-100 text-zinc-700 border-zinc-300/80 dark:bg-zinc-800/90 dark:text-zinc-300 dark:border-zinc-700",
    indigo: "bg-indigo-500/10 text-indigo-700 border-indigo-500/30 dark:text-indigo-300",
    emerald: "bg-emerald-500/10 text-emerald-700 border-emerald-500/30 dark:text-emerald-300",
    amber: "bg-amber-500/15 text-amber-800 border-amber-500/30 dark:text-amber-300",
    rose: "bg-rose-500/15 text-rose-700 border-rose-500/30 dark:text-rose-300",
    sky: "bg-sky-500/10 text-sky-700 border-sky-500/30 dark:text-sky-300",
  }
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium",
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  )
}

export function StateBadge({ state }: { state: ProjectRuntimeState }) {
  switch (state) {
    case "RUNNING_CLEAN":
      return (
        <Badge tone="emerald">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
          运行中
        </Badge>
      )
    case "RUNNING_DIRTY":
      return (
        <Badge tone="amber">
          <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse" />
          运行中 · 待重启生效
        </Badge>
      )
    case "STARTING":
      return (
        <Badge tone="sky">
          <Loader2 className="w-3 h-3 animate-spin" />
          启动中
        </Badge>
      )
    case "RESTARTING":
      return (
        <Badge tone="sky">
          <Loader2 className="w-3 h-3 animate-spin" />
          热重启中
        </Badge>
      )
    case "STOPPING":
      return (
        <Badge tone="amber">
          <Loader2 className="w-3 h-3 animate-spin" />
          停止中
        </Badge>
      )
    case "CRASH_LOOP":
      return (
        <Badge tone="rose">
          <AlertTriangle className="w-3 h-3" />
          熔断保护
        </Badge>
      )
    case "ERROR":
      return (
        <Badge tone="rose">
          <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
          启动异常
        </Badge>
      )
    default:
      return (
        <Badge tone="neutral">
          <span className="w-1.5 h-1.5 rounded-full bg-zinc-400 dark:bg-zinc-500" />
          已停止
        </Badge>
      )
  }
}

export function RuntimeBadge({ runtime }: { runtime: "builtin" | "typescript" | "rust" }) {
  if (runtime === "rust") return <Badge tone="amber">Rust 插件</Badge>
  if (runtime === "typescript") return <Badge tone="sky">TS 插件</Badge>
  return <Badge tone="indigo">内置协议</Badge>
}

export function SwitchToggle({
  checked,
  onCheckedChange,
  disabled,
}: {
  checked: boolean
  onCheckedChange: (next: boolean) => void
  disabled?: boolean
}) {
  return (
    <Switch.Root
      checked={checked}
      disabled={disabled}
      onCheckedChange={val => onCheckedChange(Boolean(val))}
      className={cx(
        "relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border border-transparent transition-colors duration-150 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 disabled:opacity-50",
        checked ? "bg-indigo-600" : "bg-zinc-300 dark:bg-zinc-700",
      )}
    >
      <Switch.Thumb
        className={cx(
          "pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform duration-150 mt-0.25",
          checked ? "translate-x-4" : "translate-x-0.5",
        )}
      />
    </Switch.Root>
  )
}

export function ToastViewport() {
  const toasts = useUiStore(s => s.toasts)
  const dismissToast = useUiStore(s => s.dismissToast)
  if (!toasts.length) return null

  return (
    <div className="fixed bottom-18 lg:bottom-4 inset-x-3 sm:inset-x-auto sm:right-4 z-50 flex flex-col gap-2 sm:max-w-sm sm:w-full pointer-events-none">
      {toasts.map(item => (
        <div
          key={item.id}
          className={cx(
            "pointer-events-auto flex items-start gap-2.5 rounded-xl border p-3.5 shadow-lg backdrop-blur-md transition-all",
            item.tone === "error"
              ? "bg-rose-950/90 border-rose-500/40 text-rose-100"
              : item.tone === "success"
                ? "bg-zinc-900/95 border-emerald-500/40 text-zinc-100"
                : "bg-zinc-900/95 border-zinc-700 text-zinc-100",
          )}
        >
          {item.tone === "error" ? (
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
          ) : item.tone === "success" ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <Info className="w-4 h-4 text-indigo-400 shrink-0 mt-0.5" />
          )}
          <div className="flex-1 min-w-0">
            <div className="text-xs font-semibold">{item.title}</div>
            {item.detail && (
              <div className="text-xs text-zinc-300/90 mt-0.5 break-words">{item.detail}</div>
            )}
          </div>
          <button
            type="button"
            onClick={() => dismissToast(item.id)}
            className="text-zinc-400 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  )
}
