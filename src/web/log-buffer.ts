import { useSyncExternalStore } from "react"
import type { LoggerEventDto } from "../shared/types.js"

const MAX_BUFFER_EVENTS = 6000
const EMPTY_EVENTS: LoggerEventDto[] = []

class ProjectLogStore {
  private buffers = new Map<string, LoggerEventDto[]>()
  private listeners = new Map<string, Set<() => void>>()
  private dirtyKeys = new Set<string>()
  private rafScheduled = false
  private rawTerminalHooks = new Map<string, Set<(events: LoggerEventDto[]) => void>>()

  getSnapshot(projectKey: string): LoggerEventDto[] {
    return this.buffers.get(projectKey) ?? EMPTY_EVENTS
  }

  subscribe(projectKey: string, listener: () => void): () => void {
    let set = this.listeners.get(projectKey)
    if (!set) {
      set = new Set()
      this.listeners.set(projectKey, set)
    }
    set.add(listener)
    return () => {
      set?.delete(listener)
    }
  }

  onRawBatch(projectKey: string, cb: (events: LoggerEventDto[]) => void): () => void {
    let set = this.rawTerminalHooks.get(projectKey)
    if (!set) {
      set = new Set()
      this.rawTerminalHooks.set(projectKey, set)
    }
    set.add(cb)
    return () => {
      set?.delete(cb)
    }
  }

  replaceAll(projectKey: string, events: LoggerEventDto[]) {
    const sliced = events.slice(-MAX_BUFFER_EVENTS)
    this.buffers.set(projectKey, sliced)
    this.scheduleFlush(projectKey)
  }

  appendBatch(projectKey: string, incoming: LoggerEventDto[]) {
    if (!incoming.length) return
    const prev = this.buffers.get(projectKey) ?? []
    const merged = [...prev, ...incoming]
    const next =
      merged.length > MAX_BUFFER_EVENTS ? merged.slice(merged.length - MAX_BUFFER_EVENTS) : merged
    this.buffers.set(projectKey, next)

    const hooks = this.rawTerminalHooks.get(projectKey)
    if (hooks) {
      for (const fn of hooks) fn(incoming)
    }
    this.scheduleFlush(projectKey)
  }

  clear(projectKey: string) {
    this.buffers.set(projectKey, [])
    this.scheduleFlush(projectKey)
  }

  private scheduleFlush(projectKey: string) {
    this.dirtyKeys.add(projectKey)
    if (this.rafScheduled) return
    this.rafScheduled = true
    const flush = () => {
      this.rafScheduled = false
      const keys = [...this.dirtyKeys]
      this.dirtyKeys.clear()
      for (const key of keys) {
        const set = this.listeners.get(key)
        if (set) {
          for (const listener of set) listener()
        }
      }
    }
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(flush)
    } else {
      setTimeout(flush, 16)
    }
  }
}

export const projectLogStore = new ProjectLogStore()

export function useProjectLogs(projectKey: string): LoggerEventDto[] {
  return useSyncExternalStore(
    cb => projectLogStore.subscribe(projectKey, cb),
    () => projectLogStore.getSnapshot(projectKey),
    () => EMPTY_EVENTS,
  )
}

export interface MergedLoggerEvent {
  projectKey: string
  event: LoggerEventDto
  index: number
}

export function mergeProjectLogs(projectKeys: string[]): MergedLoggerEvent[] {
  const merged: MergedLoggerEvent[] = []
  for (const key of projectKeys) {
    const list = projectLogStore.getSnapshot(key)
    for (let i = 0; i < list.length; i++) {
      merged.push({ projectKey: key, event: list[i], index: i })
    }
  }
  merged.sort((a, b) => {
    if (a.event.time !== b.event.time) return a.event.time - b.event.time
    if (a.projectKey !== b.projectKey) return a.projectKey.localeCompare(b.projectKey)
    if (a.event.name !== b.event.name) return a.event.name.localeCompare(b.event.name)
    return a.index - b.index
  })
  return merged
}

export function useMultiProjectVersion(projectKeys: string[]): number {
  const keySig = projectKeys.join("\0")
  return useSyncExternalStore(
    cb => {
      const keys = keySig ? keySig.split("\0") : []
      const unsubs = keys.map(k => projectLogStore.subscribe(k, cb))
      return () => {
        for (const u of unsubs) u()
      }
    },
    () => {
      const keys = keySig ? keySig.split("\0") : []
      let version = 0
      for (const k of keys) {
        const list = projectLogStore.getSnapshot(k)
        const last = list.length > 0 ? list[list.length - 1].time : 0
        version = (version * 31 + list.length + (last & 0xffff)) | 0
      }
      return version
    },
    () => 0,
  )
}
