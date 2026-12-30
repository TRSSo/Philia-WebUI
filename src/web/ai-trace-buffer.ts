import { useSyncExternalStore } from "react"
import type { AiTraceEventDto } from "../shared/types.js"

const MAX_TRACES_PER_PROJECT = 400
const EMPTY: AiTraceEventDto[] = []

class ProjectAiTraceStore {
  private buffers = new Map<string, AiTraceEventDto[]>()
  private paused = new Set<string>()
  private listeners = new Map<string, Set<() => void>>()

  private notify(projectKey: string) {
    const set = this.listeners.get(projectKey)
    if (!set) return
    for (const fn of set) fn()
  }

  seedInitial(projectKey: string, traces: AiTraceEventDto[]) {
    if (!traces.length) return
    const existing = this.buffers.get(projectKey) ?? []
    const seen = new Set(existing.map(t => t.id))
    const ordered = [...traces].reverse().filter(t => !seen.has(t.id))
    const merged = [...ordered, ...existing].slice(-MAX_TRACES_PER_PROJECT)
    this.buffers.set(projectKey, merged)
    this.notify(projectKey)
  }

  appendBatch(projectKey: string, traces: AiTraceEventDto[]) {
    if (this.paused.has(projectKey) || !traces.length) return
    const prev = this.buffers.get(projectKey) ?? []
    const seen = new Set(prev.map(t => t.id))
    const fresh = traces.filter(t => !seen.has(t.id))
    if (!fresh.length) return
    const merged = [...prev, ...fresh]
    const trimmed =
      merged.length > MAX_TRACES_PER_PROJECT
        ? merged.slice(merged.length - MAX_TRACES_PER_PROJECT)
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

  getTraces(projectKey: string): AiTraceEventDto[] {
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

export const projectAiTraceStore = new ProjectAiTraceStore()

export function useProjectAiTraces(projectKey: string | null): AiTraceEventDto[] {
  return useSyncExternalStore(
    cb => (projectKey ? projectAiTraceStore.subscribe(projectKey, cb) : () => {}),
    () => (projectKey ? projectAiTraceStore.getTraces(projectKey) : EMPTY),
    () => EMPTY,
  )
}
