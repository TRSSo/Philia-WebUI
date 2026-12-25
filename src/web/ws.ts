import type { QueryClient } from "@tanstack/react-query"
import type { WsClientFrame, WsServerFrame } from "../shared/types.js"
import { projectLogStore } from "./log-buffer.js"
import { projectPacketStore } from "./packet-buffer.js"
import { useUiStore } from "./ui-store.js"

class RealtimeWsClient {
  private ws: WebSocket | null = null
  private activeLogSubs = new Map<string, number>()
  private activePacketSubs = new Map<string, { count: number; includeHeartbeat: boolean }>()
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private stopped = true
  private retryAttempt = 0
  private queryClient: QueryClient | null = null

  start(queryClient: QueryClient) {
    this.queryClient = queryClient
    if (!this.stopped) return
    this.stopped = false
    this.connect()
  }

  stop() {
    this.stopped = true
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    if (this.pingTimer) clearInterval(this.pingTimer)
    this.reconnectTimer = null
    this.pingTimer = null
    if (this.ws) {
      this.ws.onclose = null
      this.ws.close()
      this.ws = null
    }
    useUiStore.getState().setWsStatus(false)
  }

  subscribeLogs(projectKey: string, level = 0): () => void {
    const prevCount = this.activeLogSubs.get(projectKey) ?? 0
    this.activeLogSubs.set(projectKey, prevCount + 1)
    if (prevCount === 0) {
      this.send({ op: "subscribe_logs", projectKey, level })
    }
    return () => {
      const cur = this.activeLogSubs.get(projectKey) ?? 0
      if (cur <= 1) {
        this.activeLogSubs.delete(projectKey)
        this.send({ op: "unsubscribe_logs", projectKey })
      } else {
        this.activeLogSubs.set(projectKey, cur - 1)
      }
    }
  }

  subscribePackets(projectKey: string, includeHeartbeat = false): () => void {
    const prev = this.activePacketSubs.get(projectKey)
    if (!prev) {
      this.activePacketSubs.set(projectKey, { count: 1, includeHeartbeat })
      this.send({ op: "subscribe_packets", projectKey, includeHeartbeat })
    } else {
      prev.count += 1
      prev.includeHeartbeat = prev.includeHeartbeat || includeHeartbeat
    }
    return () => {
      const cur = this.activePacketSubs.get(projectKey)
      if (!cur || cur.count <= 1) {
        this.activePacketSubs.delete(projectKey)
        this.send({ op: "unsubscribe_packets", projectKey })
      } else {
        cur.count -= 1
      }
    }
  }

  private send(frame: WsClientFrame) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(frame))
    }
  }

  private connect() {
    if (this.stopped || typeof window === "undefined") return
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:"
    const wsUrl = `${proto}//${window.location.host}/api/v1/ws`
    const sock = new WebSocket(wsUrl)
    this.ws = sock

    sock.onopen = () => {
      this.retryAttempt = 0
      useUiStore.getState().setWsStatus(true)
      for (const projectKey of this.activeLogSubs.keys()) {
        this.send({ op: "subscribe_logs", projectKey, level: 0 })
      }
      for (const [projectKey, info] of this.activePacketSubs.entries()) {
        this.send({
          op: "subscribe_packets",
          projectKey,
          includeHeartbeat: info.includeHeartbeat,
        })
      }
      if (this.pingTimer) clearInterval(this.pingTimer)
      this.pingTimer = setInterval(() => {
        this.send({ op: "ping" })
      }, 20000)
    }

    sock.onmessage = ev => {
      let frame: WsServerFrame
      try {
        frame = JSON.parse(String(ev.data))
      } catch {
        return
      }
      const store = useUiStore.getState()
      if (frame.type === "hello") {
        const prevBoot = store.bootId
        store.setWsStatus(true, frame.bootId)
        store.setProjects(frame.projects)
        store.setNotices(frame.notices)
        store.setTty(frame.tty)
        if (prevBoot && prevBoot !== frame.bootId) {
          this.queryClient?.invalidateQueries()
        }
      } else if (frame.type === "projects_updated") {
        store.setProjects(frame.projects)
        this.queryClient?.invalidateQueries({ queryKey: ["topology"] })
      } else if (frame.type === "notices_updated") {
        store.setNotices(frame.notices)
      } else if (frame.type === "tty_updated") {
        store.setTty(frame.tty)
      } else if (frame.type === "log_batch") {
        projectLogStore.appendBatch(frame.projectKey, frame.events)
      } else if (frame.type === "packet_batch") {
        projectPacketStore.appendBatch(frame.projectKey, frame.packets)
      }
    }

    sock.onclose = () => {
      useUiStore.getState().setWsStatus(false)
      if (this.pingTimer) {
        clearInterval(this.pingTimer)
        this.pingTimer = null
      }
      if (this.stopped) return
      const backoff = Math.min(1000 * 1.6 ** this.retryAttempt++, 8000)
      this.reconnectTimer = setTimeout(() => this.connect(), backoff)
    }
  }
}

export const realtimeWs = new RealtimeWsClient()
