import { useSyncExternalStore } from "react"
import type { RpcPacketEventDto } from "../shared/types.js"

const MAX_PACKETS_PER_PROJECT = 500
const EMPTY: RpcPacketEventDto[] = []

class ProjectPacketStore {
  private buffers = new Map<string, RpcPacketEventDto[]>()
  private paused = new Set<string>()
  private listeners = new Map<string, Set<() => void>>()

  private notify(projectKey: string) {
    const set = this.listeners.get(projectKey)
    if (!set) return
    for (const fn of set) fn()
  }

  appendBatch(projectKey: string, packets: RpcPacketEventDto[]) {
    if (this.paused.has(projectKey) || !packets.length) return
    const prev = this.buffers.get(projectKey) ?? []
    const merged = [...prev, ...packets]
    const trimmed =
      merged.length > MAX_PACKETS_PER_PROJECT
        ? merged.slice(merged.length - MAX_PACKETS_PER_PROJECT)
        : merged
    this.buffers.set(projectKey, trimmed)
    this.notify(projectKey)
  }

  clear(projectKey: string) {
    this.buffers.set(projectKey, [])
    this.notify(projectKey)
  }

  isPaused(projectKey: string): boolean {
    return this.paused.has(projectKey)
  }

  setPaused(projectKey: string, pause: boolean) {
    if (pause) this.paused.add(projectKey)
    else this.paused.delete(projectKey)
    this.notify(projectKey)
  }

  getPackets(projectKey: string): RpcPacketEventDto[] {
    return this.buffers.get(projectKey) ?? EMPTY
  }

  subscribe(projectKey: string, cb: () => void): () => void {
    let set = this.listeners.get(projectKey)
    if (!set) {
      set = new Set()
      this.listeners.set(projectKey, set)
    }
    set.add(cb)
    return () => {
      set!.delete(cb)
    }
  }
}

export const projectPacketStore = new ProjectPacketStore()

export function useProjectPackets(projectKey: string | null): RpcPacketEventDto[] {
  return useSyncExternalStore(
    cb => (projectKey ? projectPacketStore.subscribe(projectKey, cb) : () => {}),
    () => (projectKey ? projectPacketStore.getPackets(projectKey) : EMPTY),
    () => EMPTY,
  )
}
