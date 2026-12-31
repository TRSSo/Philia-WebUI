#!/usr/bin/env node
import Path from "node:path"
import { pathToFileURL } from "node:url"
import { openBrowser, startWebUiServer } from "./server/index.js"

export interface ParsedWebUiBinArgs {
  host?: string
  port?: number
  token?: string
  configPath?: string
  workspaceRoot: string
  open: boolean
}

export function parseWebUiBinArgs(args: string[], cwd = process.cwd()): ParsedWebUiBinArgs {
  let host: string | undefined
  let port: number | undefined
  let token: string | undefined
  let configPath: string | undefined
  let workspaceRoot = cwd
  let open = false

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if ((arg === "--host" || arg === "-H") && args[i + 1]) host = args[++i]
    else if ((arg === "--port" || arg === "-p") && args[i + 1]) port = Number(args[++i])
    else if (arg === "--token" && args[i + 1]) token = args[++i]
    else if ((arg === "--config" || arg === "-c") && args[i + 1]) {
      configPath = Path.resolve(cwd, args[++i])
    } else if ((arg === "--workspace" || arg === "-w" || arg === "--root") && args[i + 1]) {
      workspaceRoot = Path.resolve(cwd, args[++i])
    } else if (arg === "--open") {
      open = true
    }
  }

  return { host, port, token, configPath, workspaceRoot, open }
}

const isEntrypoint =
  Boolean(process.argv[1]) &&
  (import.meta.url === pathToFileURL(Path.resolve(process.argv[1])).href ||
    process.argv[1].endsWith("bin.js"))

if (isEntrypoint) {
  const parsed = parseWebUiBinArgs(process.argv.slice(2))
  const handle = await startWebUiServer({
    workspaceRoot: parsed.workspaceRoot,
    host: parsed.host,
    port: parsed.port,
    token: parsed.token,
    configPath: parsed.configPath,
  })
  console.log(`[Philia-WebUI] 管理控制台已启动: ${handle.url}`)
  console.log(`[Philia-WebUI] 免密一次性登录链接: ${handle.loginUrl}`)
  if (parsed.open) {
    openBrowser(handle.loginUrl)
  }

  const onSignal = async () => {
    await handle.close()
    process.exit(0)
  }
  process.once("SIGINT", onSignal)
  process.once("SIGTERM", onSignal)
}
