import crypto from "node:crypto"
import fss from "node:fs"
import net from "node:net"
import os from "node:os"
import Path from "node:path"
import { pathToFileURL } from "node:url"
import zlib from "node:zlib"
import { ulid } from "ulid"

const MAX_RPC_FRAME_BYTES = 32 * 1024 * 1024
const HANDSHAKE_TIMEOUT_MS = 5_000
const DEFAULT_CALL_TIMEOUT_MS = 8_000
const MAX_ASYNC_DEADLINE_MS = 90_000

export interface ManagerRpcConnection {
  readonly open: boolean
  call<T = any>(method: string, params?: unknown): Promise<T>
  onPush(method: string, handler: (payload: any) => void): void
  offPush(method: string): void
  onClose(cb: () => void): void
  close(): Promise<void>
}

export interface HostPhiliaModules {
  ProjectRegistry: any
  PhiliaProjectMod: any
  SchemaMod: any
  SocketMod: any
  LoggerMod: any
  ProtocolCommonMod: any
  TtyImplClass: any
}

export async function tryLoadHostPhilia(workspaceRoot: string): Promise<HostPhiliaModules | null> {
  const candidates = [workspaceRoot, Path.resolve(workspaceRoot, "../..")]
  for (const root of candidates) {
    const projIdx = Path.join(root, "lib", "project", "project", "index.js")
    if (!fss.existsSync(projIdx)) continue
    try {
      const importRel = (rel: string) => import(pathToFileURL(Path.join(root, "lib", rel)).href)
      const [
        ProjectRegistry,
        PhiliaProjectMod,
        SchemaMod,
        SocketMod,
        LoggerMod,
        ProtocolCommonMod,
        TtyImplMod,
      ] = await Promise.all([
        importRel("project/project/index.js"),
        importRel("project/project/philia.js"),
        importRel("project/schema/index.js").catch(() => null),
        importRel("connect/socket/index.js"),
        importRel("logger/index.js"),
        importRel("protocol/common/index.js"),
        importRel("protocol/tty/impl.js").catch(() => null),
      ])
      return {
        ProjectRegistry,
        PhiliaProjectMod,
        SchemaMod,
        SocketMod,
        LoggerMod,
        ProtocolCommonMod,
        TtyImplClass: TtyImplMod?.default ?? null,
      }
    } catch {
      // Fall back to standalone mode if host lib is partially built
    }
  }
  return null
}

function encodeJsonCrc32Frame(obj: unknown): Buffer {
  const jsonBuf = Buffer.from(JSON.stringify(obj), "utf8")
  const crc = Buffer.allocUnsafe(4)
  crc.writeUInt32BE(zlib.crc32(jsonBuf) >>> 0, 0)
  const payload = Buffer.concat([crc, jsonBuf])
  const header = Buffer.allocUnsafe(4)
  header.writeUInt32BE(payload.length, 0)
  return Buffer.concat([header, payload])
}

class StandaloneFrameDecoder {
  private buf: Buffer<ArrayBufferLike> = Buffer.alloc(0)

  push(chunk: Buffer) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk
  }

  nextFrame(): Buffer | null {
    if (this.buf.length < 4) return null
    const bodyLen = this.buf.readUInt32BE(0)
    if (bodyLen > MAX_RPC_FRAME_BYTES) {
      this.buf = Buffer.alloc(0)
      throw Error(`Manager RPC frame exceeds ${MAX_RPC_FRAME_BYTES} bytes`)
    }
    if (this.buf.length < 4 + bodyLen) return null
    const out = this.buf.subarray(4, 4 + bodyLen)
    this.buf = this.buf.subarray(4 + bodyLen)
    return out
  }
}

export function computeOverlongUdsCandidates(socketFilePath: string): string[] {
  const abs = Path.resolve(socketFilePath)
  if (process.platform === "win32") return []
  const digest24 = crypto.createHash("sha256").update(abs, "utf8").digest("hex").slice(0, 24)
  const fileName = `philia-ipc-${digest24}.sock`
  const dirs = new Set([os.tmpdir(), "/tmp"])
  return [...dirs].map(d => Path.join(d, fileName))
}

function resolvePlatformIpcCandidates(socketFilePath: string): string[] {
  const abs = Path.resolve(socketFilePath)
  if (process.platform === "win32") {
    return [abs.startsWith("\\") ? abs : `\\\\?\\pipe\\${abs}`]
  }
  const out: string[] = []
  if (process.platform === "linux") {
    if (Buffer.byteLength(abs, "utf8") <= 107) {
      out.push(`\0${abs}`)
    }
    for (const fb of computeOverlongUdsCandidates(abs)) {
      if (fss.existsSync(fb)) out.push(fb)
    }
    if (fss.existsSync(abs)) out.push(abs)
    for (const fb of computeOverlongUdsCandidates(abs)) {
      if (!out.includes(fb)) out.push(fb)
    }
    return out
  }
  if (Buffer.byteLength(abs, "utf8") <= 103) {
    out.push(abs)
  }
  for (const fb of computeOverlongUdsCandidates(abs)) {
    if (!out.includes(fb)) out.push(fb)
  }
  return out
}

export async function connectManagerRpc(
  projectDir: string,
  hostMods: HostPhiliaModules | null,
): Promise<ManagerRpcConnection> {
  const managerTarget = Path.join(Path.resolve(projectDir), "Manager")

  if (
    hostMods?.SocketMod &&
    hostMods?.LoggerMod &&
    hostMods?.ProtocolCommonMod &&
    Buffer.byteLength(Path.resolve(managerTarget), "utf8") <= 107
  ) {
    const logger = hostMods.LoggerMod.getLogger("WEBUI-RPC")
    const client = new hostMods.SocketMod.Client(logger, {}, { reconnect: false })
    try {
      await client.connect(managerTarget, 0)
      const closeListeners: Array<() => void> = []
      const prevClosedFn = client.closed_fn
      client.closed_fn = () => {
        try {
          prevClosedFn?.()
        } catch {}
        for (const fn of closeListeners) fn()
      }
      return {
        get open() {
          return Boolean(client.open)
        },
        call<T = any>(method: string, params?: unknown): Promise<T> {
          if (!client.open) return Promise.reject(Error("Socket closed"))
          let timer: NodeJS.Timeout | undefined
          return Promise.race<T>([
            client.request(method, params),
            new Promise<T>((_, reject) => {
              timer = setTimeout(() => {
                reject(Error(`RPC timeout: ${method}`))
              }, 15_000)
              timer.unref?.()
            }),
          ]).finally(() => {
            if (timer) clearTimeout(timer)
          })
        },
        onPush(method: string, handler: (payload: any) => void) {
          client.handle.set(method, handler)
        },
        offPush(method: string) {
          client.handle.del(method)
        },
        onClose(cb: () => void) {
          closeListeners.push(cb)
        },
        async close() {
          await client.close().catch(() => {})
        },
      }
    } catch {
      client.forceClose?.()
      // Fall through to standalone candidate probe (handles philia-rs filesystem / overlong UDS)
    }
  }

  const tryConnect = (endpoint: string) =>
    new Promise<net.Socket>((resolve, reject) => {
      const sock = net.createConnection(endpoint)
      const timer = setTimeout(() => {
        sock.destroy()
        reject(Error(`Manager socket connect timeout: ${endpoint}`))
      }, 3_000)
      timer.unref?.()
      const onErr = (err: Error) => {
        clearTimeout(timer)
        sock.destroy()
        reject(err)
      }
      sock.once("error", onErr)
      sock.once("connect", () => {
        clearTimeout(timer)
        sock.off("error", onErr)
        resolve(sock)
      })
    })

  let sock: net.Socket | undefined
  let lastErr: unknown
  for (const endpoint of resolvePlatformIpcCandidates(managerTarget)) {
    try {
      sock = await tryConnect(endpoint)
      break
    } catch (err) {
      lastErr = err
    }
  }
  if (!sock) {
    throw (lastErr as Error) ?? Error("Unable to connect to Manager socket")
  }

  const activeSock = sock
  const decoder = new StandaloneFrameDecoder()
  const pushHandlers = new Map<string, (payload: any) => void>()
  const closeListeners: Array<() => void> = []
  const pending = new Map<
    string,
    {
      resolve: (v: any) => void
      reject: (e: Error) => void
      timer: NodeJS.Timeout
      deadlineMs: number
    }
  >()
  let isOpen = true

  const rejectAllPending = (reason: string) => {
    for (const [, p] of pending) {
      clearTimeout(p.timer)
      p.reject(Error(reason))
    }
    pending.clear()
  }

  const sendJsonCrc32Frame = (obj: unknown) => {
    if (!isOpen || activeSock.destroyed) return
    activeSock.write(encodeJsonCrc32Frame(obj))
  }

  const handshakeDone = new Promise<void>((resolve, reject) => {
    let gotPeerMeta = false
    const hsTimer = setTimeout(() => {
      if (!gotPeerMeta) {
        isOpen = false
        activeSock.destroy()
        reject(Error("Manager socket handshake timeout"))
      }
    }, HANDSHAKE_TIMEOUT_MS)
    hsTimer.unref?.()

    const meta = {
      version: 1,
      id: ulid(),
      name: "Philia-WebUI",
      encode: ["JSON"],
      verify: ["CRC32"],
    }
    sendJsonCrc32Frame(meta)

    activeSock.on("data", (chunk: Buffer) => {
      try {
        decoder.push(chunk)
        let frame: Buffer | null
        while ((frame = decoder.nextFrame()) !== null) {
          if (frame.length < 4) continue
          const expectedCrc = frame.readUInt32BE(0)
          const body = frame.subarray(4)
          if (zlib.crc32(body) >>> 0 !== expectedCrc) continue
          if (!gotPeerMeta) {
            gotPeerMeta = true
            clearTimeout(hsTimer)
            resolve()
            continue
          }
          let msg: any
          try {
            msg = JSON.parse(body.toString("utf8"))
          } catch {
            continue
          }
          if (msg.code === 0 && typeof msg.name === "string") {
            const fn = pushHandlers.get(msg.name)
            try {
              const out = fn?.(msg.data)
              sendJsonCrc32Frame({
                id: msg.id,
                code: 1,
                ...(out !== undefined ? { data: out } : {}),
              })
            } catch (e) {
              sendJsonCrc32Frame({
                id: msg.id,
                code: 3,
                data: { name: "HandleError", message: (e as Error)?.message ?? String(e) },
              })
            }
          } else if (msg.code === 1 && pending.has(msg.id)) {
            const p = pending.get(msg.id)!
            clearTimeout(p.timer)
            pending.delete(msg.id)
            p.resolve(msg.data)
          } else if (msg.code === 2 && pending.has(msg.id)) {
            const p = pending.get(msg.id)!
            clearTimeout(p.timer)
            const remaining = Math.max(1000, Math.min(30_000, p.deadlineMs - Date.now()))
            p.timer = setTimeout(() => {
              pending.delete(msg.id)
              p.reject(Error("RPC async timeout"))
            }, remaining)
            p.timer.unref?.()
          } else if (msg.code === 3 && pending.has(msg.id)) {
            const p = pending.get(msg.id)!
            clearTimeout(p.timer)
            pending.delete(msg.id)
            p.reject(Error(msg.data?.message ?? "RPC Error"))
          }
        }
      } catch (err) {
        isOpen = false
        clearTimeout(hsTimer)
        activeSock.destroy()
        if (!gotPeerMeta) reject(err as Error)
        rejectAllPending((err as Error)?.message ?? "RPC frame decode error")
      }
    })

    // Persistent error listener prevents post-handshake EPIPE/ECONNRESET process crashes
    activeSock.on("error", err => {
      clearTimeout(hsTimer)
      if (!gotPeerMeta) {
        reject(err)
      }
      rejectAllPending(err.message || "Manager socket error")
    })

    activeSock.once("close", () => {
      clearTimeout(hsTimer)
      isOpen = false
      if (!gotPeerMeta) {
        reject(Error("Manager socket closed before handshake completed"))
      }
      rejectAllPending("Manager socket closed")
      for (const fn of closeListeners) fn()
    })
  })

  await handshakeDone

  return {
    get open() {
      return isOpen
    },
    call<T = any>(method: string, params?: unknown): Promise<T> {
      if (!isOpen) return Promise.reject(Error("Socket closed"))
      const id = ulid()
      return new Promise<T>((resolve, reject) => {
        const now = Date.now()
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(Error(`RPC timeout: ${method}`))
        }, DEFAULT_CALL_TIMEOUT_MS)
        timer.unref?.()
        pending.set(id, {
          resolve,
          reject,
          timer,
          deadlineMs: now + MAX_ASYNC_DEADLINE_MS,
        })
        sendJsonCrc32Frame({
          id,
          code: 0,
          name: method,
          ...(params !== undefined ? { data: params } : {}),
        })
      })
    },
    onPush(method: string, handler: (payload: any) => void) {
      pushHandlers.set(method, handler)
    },
    offPush(method: string) {
      pushHandlers.delete(method)
    },
    onClose(cb: () => void) {
      closeListeners.push(cb)
    },
    async close() {
      isOpen = false
      if (activeSock.destroyed) return
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => {
          activeSock.destroy()
          resolve()
        }, 500)
        timer.unref?.()
        activeSock.once("close", () => {
          clearTimeout(timer)
          resolve()
        })
        activeSock.end()
      })
    },
  }
}
