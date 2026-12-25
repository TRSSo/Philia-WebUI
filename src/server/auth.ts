import crypto from "node:crypto"
import fss from "node:fs"
import fs from "node:fs/promises"
import type { IncomingMessage } from "node:http"
import Path from "node:path"
import YAML from "yaml"
import { writeYamlAtomicPreservingComments } from "./yaml-store.js"

export const SESSION_COOKIE_NAME = "philia_webui_sid"

export interface WebUiServerConfig {
  host: string
  port: number
  access_token: string
  allowed_origins: string[]
  session_ttl_hours: number
}

interface SessionRecord {
  createdAt: number
  expiresAt: number
  ip: string
}

export class AuthController {
  config!: WebUiServerConfig
  configPath: string
  private sessions = new Map<string, SessionRecord>()
  private failedAttempts = new Map<string, { count: number; resetAt: number }>()

  constructor(
    public workspaceRoot: string,
    private overrides: { host?: string; port?: number; token?: string; configPath?: string } = {},
  ) {
    this.configPath = overrides.configPath
      ? Path.resolve(overrides.configPath)
      : Path.join(workspaceRoot, "Project", "WebUI", "config.yml")
  }

  async init(): Promise<WebUiServerConfig> {
    let diskCfg: Partial<WebUiServerConfig> = {}
    if (fss.existsSync(this.configPath)) {
      try {
        const parsed = YAML.parse(await fs.readFile(this.configPath, "utf8"))
        if (parsed && typeof parsed === "object") diskCfg = parsed
      } catch {}
    }

    const generatedToken = crypto.randomBytes(32).toString("base64url")
    const token =
      this.overrides.token?.trim() ||
      (typeof diskCfg.access_token === "string" && diskCfg.access_token.trim().length >= 16
        ? diskCfg.access_token.trim()
        : generatedToken)

    this.config = {
      host: this.overrides.host?.trim() || diskCfg.host || "127.0.0.1",
      port:
        typeof this.overrides.port === "number" &&
        Number.isInteger(this.overrides.port) &&
        this.overrides.port >= 0 &&
        this.overrides.port <= 65535
          ? this.overrides.port
          : typeof diskCfg.port === "number" && diskCfg.port >= 1 && diskCfg.port <= 65535
            ? diskCfg.port
            : 2530,
      access_token: token,
      allowed_origins: Array.isArray(diskCfg.allowed_origins)
        ? diskCfg.allowed_origins.filter(x => typeof x === "string")
        : [],
      session_ttl_hours:
        typeof diskCfg.session_ttl_hours === "number" && diskCfg.session_ttl_hours > 0
          ? diskCfg.session_ttl_hours
          : 168,
    }

    const mergedToSave: Record<string, unknown> = {
      ...(diskCfg as Record<string, unknown>),
      ...this.config,
    }
    await writeYamlAtomicPreservingComments(this.configPath, mergedToSave)
    return this.config
  }

  verifyToken(candidate: string | undefined | null): boolean {
    if (!candidate || typeof candidate !== "string") return false
    const a = crypto.createHash("sha256").update(candidate).digest()
    const b = crypto.createHash("sha256").update(this.config.access_token).digest()
    return crypto.timingSafeEqual(a, b)
  }

  checkRateLimit(ip: string): boolean {
    const now = Date.now()
    const rec = this.failedAttempts.get(ip)
    if (!rec || now >= rec.resetAt) return true
    return rec.count < 10
  }

  recordFailure(ip: string) {
    const now = Date.now()
    const rec = this.failedAttempts.get(ip)
    if (!rec || now >= rec.resetAt) {
      this.failedAttempts.set(ip, { count: 1, resetAt: now + 60_000 })
    } else {
      rec.count++
    }
  }

  clearFailures(ip: string) {
    this.failedAttempts.delete(ip)
  }

  createSession(ip: string): { sid: string; maxAgeSec: number } {
    const sid = crypto.randomBytes(32).toString("base64url")
    const maxAgeSec = Math.floor(this.config.session_ttl_hours * 3600)
    const now = Date.now()
    this.sessions.set(sid, {
      createdAt: now,
      expiresAt: now + maxAgeSec * 1000,
      ip,
    })
    return { sid, maxAgeSec }
  }

  revokeSession(sid: string | undefined) {
    if (sid) this.sessions.delete(sid)
  }

  verifySessionId(sid: string | undefined): boolean {
    if (!sid) return false
    const rec = this.sessions.get(sid)
    if (!rec) return false
    if (Date.now() >= rec.expiresAt) {
      this.sessions.delete(sid)
      return false
    }
    return true
  }

  parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
    const out: Record<string, string> = {}
    if (!cookieHeader) return out
    for (const part of cookieHeader.split(";")) {
      const idx = part.indexOf("=")
      if (idx <= 0) continue
      const k = part.slice(0, idx).trim()
      const v = part.slice(idx + 1).trim()
      out[k] = decodeURIComponent(v)
    }
    return out
  }

  isAuthenticatedRequest(headers: { cookie?: string; authorization?: string }): boolean {
    const cookies = this.parseCookieHeader(headers.cookie)
    if (this.verifySessionId(cookies[SESSION_COOKIE_NAME])) return true
    const auth = headers.authorization
    if (auth?.startsWith("Bearer ")) {
      return this.verifyToken(auth.slice(7).trim())
    }
    return false
  }

  buildSetCookieHeader(sid: string, maxAgeSec: number, isHttps = false): string {
    const parts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(sid)}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Strict",
      `Max-Age=${maxAgeSec}`,
    ]
    if (isHttps) parts.push("Secure")
    return parts.join("; ")
  }

  buildClearCookieHeader(): string {
    return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`
  }

  verifyWebSocketUpgrade(req: IncomingMessage, boundPort: number): boolean {
    if (
      !this.isAuthenticatedRequest({
        cookie: req.headers.cookie,
        authorization: req.headers.authorization,
      })
    ) {
      return false
    }

    const origin = req.headers.origin
    if (!origin) return true // Non-browser CLI/test clients without Origin still require session/Bearer auth above
    let originUrl: URL
    try {
      originUrl = new URL(origin)
    } catch {
      return false
    }

    if (this.config.allowed_origins.includes(origin)) return true
    const hostHeader = req.headers.host
    if (hostHeader && originUrl.host === hostHeader) return true

    const allowedHosts = new Set([
      `127.0.0.1:${boundPort}`,
      `localhost:${boundPort}`,
      `[::1]:${boundPort}`,
      `${this.config.host}:${boundPort}`,
    ])
    return allowedHosts.has(originUrl.host)
  }
}
