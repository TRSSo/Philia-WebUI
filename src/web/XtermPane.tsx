import "@xterm/xterm/css/xterm.css"
import { Terminal } from "@xterm/xterm"
import { useEffect, useRef } from "react"
import type { LoggerEventDto } from "../shared/types.js"
import { projectLogStore } from "./log-buffer.js"

const LEVEL_LABELS = ["TRACE", "DEBUG", "INFO ", "WARN ", "ERROR", "FATAL"]

function formatRawAnsiLine(ev: LoggerEventDto): string {
  const ts = new Date(ev.time).toLocaleTimeString("zh-CN", { hour12: false })
  const lvl = LEVEL_LABELS[ev.level] ?? "INFO "
  return `\x1b[90m[${ts}]\x1b[0m \x1b[36m[${lvl}]\x1b[0m \x1b[35m[${ev.name}]\x1b[0m ${ev.data.join(" ")}`
}

export default function XtermPane({
  projectKey,
  staticText,
}: {
  projectKey: string
  staticText?: string | null
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const termRef = useRef<Terminal | null>(null)

  useEffect(() => {
    if (!containerRef.current) return
    const term = new Terminal({
      convertEol: true,
      disableStdin: true,
      fontSize: 12,
      fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
      theme: {
        background: "#09090b",
        foreground: "#e4e4e7",
        cursor: "#6366f1",
      },
      scrollback: 6000,
    })
    term.open(containerRef.current)
    termRef.current = term

    return () => {
      term.dispose()
      termRef.current = null
    }
  }, [])

  useEffect(() => {
    const term = termRef.current
    if (!term) return
    term.clear()
    if (typeof staticText === "string") {
      for (const line of staticText.split(/\r?\n/)) {
        term.writeln(line)
      }
      return
    }
    const existing = projectLogStore.getSnapshot(projectKey)
    for (const ev of existing) {
      term.writeln(formatRawAnsiLine(ev))
    }
    return projectLogStore.onRawBatch(projectKey, batch => {
      for (const ev of batch) {
        term.writeln(formatRawAnsiLine(ev))
      }
    })
  }, [projectKey, staticText])

  return (
    <div
      ref={containerRef}
      className="h-[520px] w-full rounded-xl border border-zinc-800 bg-[#09090b] p-2 overflow-hidden"
    />
  )
}
