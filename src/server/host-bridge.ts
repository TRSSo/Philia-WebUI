import fss from "node:fs"
import net from "node:net"
import Path from "node:path"
import { pathToFileURL } from "node:url"
import zlib from "node:zlib"
import { ulid } from "ulid"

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

// Standalone Philia Socket v1 (uint32BE length + uint32BE CRC32 + JSON) RPC client
// Wire-compatible with both TRSSo/Philia and TRSSo/philia-rs Manager sockets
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
    if (this.buf.length < 4 + bodyLen) return null
    const out = this.buf.subarray(4, 4 + bodyLen)
    this.buf = this.buf.subarray(4 + bodyLen)
    return out
  }
}

function resolvePlatformIpcEndpoint(socketFilePath: string): string {
  const abs = Path.resolve(socketFilePath)
  if (process.platform === "win32") {
    return abs.startsWith("\\\\") ? abs : `\\\\?\\pipe\\${abs}`
  }
  if (process.platform === "linux") {
    return `\0${abs}`
  }
  return abs
}

export async function connectManagerRpc(
  projectDir: string,
  hostMods: HostPhiliaModules | null,
): Promise<ManagerRpcConnection> {
  const managerTarget = Path.join(Path.resolve(projectDir), "Manager")

  if (hostMods?.SocketMod && hostMods?.LoggerMod && hostMods?.ProtocolCommonMod) {
    const logger = hostMods.LoggerMod.getLogger("WEBUI-RPC")
    const client = new hostMods.SocketMod.Client(logger, {}, { reconnect: false })
    try {
      await client.connect(managerTarget, 0)
    } catch (err) {
      client.forceClose?.()
      throw err
    }
    const closeListeners: Array<() => void> = []
    client.closed_fn = () => {
      for (const fn of closeListeners) fn()
    }
    return {
      get open() {
        return Boolean(client.open)
      },
      call<T = any>(method: string, params?: unknown): Promise<T> {
        return client.request(method, params)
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
  }

  // Standalone fallback (connects to Linux abstract UDS, Unix filesystem UDS, or Windows Named Pipe)
  const tryConnect = (endpoint: string) =>
    new Promise<net.Socket>((resolve, reject) => {
      const sock = net.createConnection(endpoint)
      const onErr = (err: Error) => {
        sock.destroy()
        reject(err)
      }
      sock.once("error", onErr)
      sock.once("connect", () => {
        sock.off("error", onErr)
        resolve(sock)
      })
    })

  let sock: net.Socket
  try {
    sock = await tryConnect(resolvePlatformIpcEndpoint(managerTarget))
  } catch (err) {
    if (process.platform === "linux" && fss.existsSync(managerTarget)) {
      sock = await tryConnect(Path.resolve(managerTarget))
    } else {
      throw err
    }
  }

  const decoder = new StandaloneFrameDecoder()
  const pushHandlers = new Map<string, (payload: any) => void>()
  const closeListeners: Array<() => void> = []
  const pending = new Map<
    string,
    { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >()
  let isOpen = true

  const sendJsonCrc32Frame = (obj: unknown) => {
    sock.write(encodeJsonCrc32Frame(obj))
  }

  const handshakeDone = new Promise<void>((resolve, reject) => {
    const meta = {
      version: 1,
      id: ulid(),
      name: "Philia-WebUI",
      encode: ["JSON"],
      verify: ["CRC32"],
    }
    sendJsonCrc32Frame(meta)

    let gotPeerMeta = false
    sock.on("data", (chunk: Buffer) => {
      decoder.push(chunk)
      let frame: Buffer | null
      while ((frame = decoder.nextFrame()) !== null) {
        if (frame.length < 4) continue
        const expectedCrc = frame.readUInt32BE(0)
        const body = frame.subarray(4)
        if (zlib.crc32(body) >>> 0 !== expectedCrc) continue
        if (!gotPeerMeta) {
          gotPeerMeta = true
          resolve()
          continue
        }
        let msg: any
        try {
          msg = JSON.parse(body.toString("utf8"))
        } catch {
          continue
        }
        // Philia EStatus: 0 = Request, 1 = Response, 2 = Async ACK, 3 = Error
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
          // Async ACK: extend timeout while remote handler awaits
          const p = pending.get(msg.id)!
          clearTimeout(p.timer)
          p.timer = setTimeout(() => {
            pending.delete(msg.id)
            p.reject(Error("RPC async timeout"))
          }, 30000)
        } else if (msg.code === 3 && pending.has(msg.id)) {
          const p = pending.get(msg.id)!
          clearTimeout(p.timer)
          pending.delete(msg.id)
          p.reject(Error(msg.data?.message ?? "RPC Error"))
        }
      }
    })
    sock.once("error", reject)
    sock.once("close", () => {
      isOpen = false
      for (const [, p] of pending) {
        clearTimeout(p.timer)
        p.reject(Error("Manager socket closed"))
      }
      pending.clear()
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
        const timer = setTimeout(() => {
          pending.delete(id)
          reject(Error(`RPC timeout: ${method}`))
        }, 8000)
        pending.set(id, { resolve, reject, timer })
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
      if (sock.destroyed) return
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => {
          sock.destroy()
          resolve()
        }, 500)
        sock.once("close", () => {
          clearTimeout(timer)
          resolve()
        })
        sock.end()
      })
    },
  }
}
