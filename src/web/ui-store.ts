import { create } from "zustand"
import type {
  AuthRole,
  NoticeDto,
  ProjectKind,
  ProjectSummaryDto,
  TtyStateDto,
} from "../shared/types.js"

export type NavTab = "overview" | "config" | "topology" | "logs" | "tty" | "plugins" | "ai"

export interface SelectedProjectRef {
  kind: ProjectKind
  instanceName: string
}

export interface ToastItem {
  id: string
  tone: "info" | "success" | "error"
  title: string
  detail?: string
}

interface UiState {
  authenticated: boolean | null
  role: AuthRole | null
  theme: "dark" | "light"
  activeTab: NavTab
  selectedProject: SelectedProjectRef | null
  snifferProjectKey: string | null
  wsConnected: boolean
  bootId: string
  projects: ProjectSummaryDto[]
  notices: NoticeDto[]
  tty: TtyStateDto | null
  noticeDrawerOpen: boolean
  activeUrgentNoticeId: string | null
  dismissedUrgentIds: Record<string, number>
  createModalOpen: boolean
  createModalDefaultKind: ProjectKind
  createModalDefaultType: string | null
  commandPaletteOpen: boolean
  mobileSidebarOpen: boolean
  toasts: ToastItem[]

  setAuthenticated: (auth: boolean, role?: AuthRole | null) => void
  setTheme: (theme: "dark" | "light") => void
  toggleTheme: () => void
  setActiveTab: (tab: NavTab) => void
  selectProject: (ref: SelectedProjectRef | null, switchTab?: NavTab) => void
  setSnifferProjectKey: (projectKey: string | null) => void
  setWsStatus: (connected: boolean, bootId?: string) => void
  setProjects: (projects: ProjectSummaryDto[]) => void
  setNotices: (notices: NoticeDto[]) => void
  setTty: (tty: TtyStateDto) => void
  setNoticeDrawerOpen: (open: boolean) => void
  openUrgentNotice: (id: string | null) => void
  dismissUrgentNotice: (id: string, revision?: number) => void
  openCreateModal: (kind?: ProjectKind, typeName?: string | null) => void
  closeCreateModal: () => void
  setCommandPaletteOpen: (open: boolean) => void
  setMobileSidebarOpen: (open: boolean) => void
  pushToast: (toast: Omit<ToastItem, "id">) => void
  dismissToast: (id: string) => void
}

function getInitialTheme(): "dark" | "light" {
  if (typeof window === "undefined") return "dark"
  const saved = window.localStorage.getItem("philia_webui_theme")
  if (saved === "light" || saved === "dark") return saved
  return "dark"
}

export function applyDocumentTheme(theme: "dark" | "light") {
  if (typeof document === "undefined") return
  document.documentElement.classList.toggle("dark", theme === "dark")
}

const initialTheme = getInitialTheme()
applyDocumentTheme(initialTheme)

export const useUiStore = create<UiState>((set, get) => ({
  authenticated: null,
  role: null,
  theme: initialTheme,
  activeTab: "overview",
  selectedProject: null,
  snifferProjectKey: null,
  wsConnected: false,
  bootId: "",
  projects: [],
  notices: [],
  tty: null,
  noticeDrawerOpen: false,
  activeUrgentNoticeId: null,
  dismissedUrgentIds: {},
  createModalOpen: false,
  createModalDefaultKind: "impl",
  createModalDefaultType: null,
  commandPaletteOpen: false,
  mobileSidebarOpen: false,
  toasts: [],

  setAuthenticated: (authenticated, role) =>
    set({ authenticated, role: authenticated ? (role ?? "admin") : null }),

  setTheme: theme => {
    if (typeof window !== "undefined") {
      window.localStorage.setItem("philia_webui_theme", theme)
    }
    applyDocumentTheme(theme)
    set({ theme })
  },

  toggleTheme: () => {
    const next = get().theme === "dark" ? "light" : "dark"
    get().setTheme(next)
  },

  setActiveTab: activeTab => set({ activeTab, mobileSidebarOpen: false }),

  selectProject: (selectedProject, switchTab) =>
    set(state => ({
      selectedProject,
      activeTab: switchTab ?? state.activeTab,
      mobileSidebarOpen: false,
    })),

  setSnifferProjectKey: snifferProjectKey => set({ snifferProjectKey }),

  setWsStatus: (wsConnected, bootId) =>
    set(state => ({
      wsConnected,
      bootId: bootId ?? state.bootId,
    })),

  setProjects: projects =>
    set(state => {
      let nextSelected = state.selectedProject
      if (
        nextSelected &&
        !projects.some(
          p => p.kind === nextSelected!.kind && p.instanceName === nextSelected!.instanceName,
        )
      ) {
        nextSelected = projects[0]
          ? { kind: projects[0].kind, instanceName: projects[0].instanceName }
          : null
      } else if (!nextSelected && projects[0]) {
        nextSelected = { kind: projects[0].kind, instanceName: projects[0].instanceName }
      }
      return { projects, selectedProject: nextSelected }
    }),

  setNotices: notices =>
    set(state => {
      let urgentId = state.activeUrgentNoticeId
      if (urgentId && !notices.some(n => `${n.projectKey}:${n.id}` === urgentId)) {
        urgentId = null
      }
      if (!urgentId) {
        const candidate = notices.find(n => {
          const composite = `${n.projectKey}:${n.id}`
          const rev = n.revision ?? 1
          const dismissedRev = state.dismissedUrgentIds[composite]
          if (dismissedRev !== undefined && dismissedRev >= rev) return false
          return (
            n.priority === "urgent" ||
            n.kind === "qr" ||
            n.kind === "captcha" ||
            (n.input && n.state === "retryable_error")
          )
        })
        if (candidate) urgentId = `${candidate.projectKey}:${candidate.id}`
      }
      return { notices, activeUrgentNoticeId: urgentId }
    }),

  setTty: tty => set({ tty }),

  setNoticeDrawerOpen: noticeDrawerOpen => set({ noticeDrawerOpen }),

  openUrgentNotice: activeUrgentNoticeId => set({ activeUrgentNoticeId }),

  dismissUrgentNotice: (compositeId, revision = 1) =>
    set(state => ({
      activeUrgentNoticeId:
        state.activeUrgentNoticeId === compositeId ? null : state.activeUrgentNoticeId,
      dismissedUrgentIds: {
        ...state.dismissedUrgentIds,
        [compositeId]: revision,
      },
    })),

  openCreateModal: (kind = "impl", typeName = null) =>
    set({
      createModalOpen: true,
      createModalDefaultKind: kind,
      createModalDefaultType: typeName,
    }),

  closeCreateModal: () => set({ createModalOpen: false, createModalDefaultType: null }),

  setCommandPaletteOpen: commandPaletteOpen => set({ commandPaletteOpen }),

  setMobileSidebarOpen: mobileSidebarOpen => set({ mobileSidebarOpen }),

  pushToast: toast => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    set(state => ({ toasts: [...state.toasts.slice(-4), { ...toast, id }] }))
    setTimeout(() => {
      set(state => ({ toasts: state.toasts.filter(t => t.id !== id) }))
    }, 4200)
  },

  dismissToast: id => set(state => ({ toasts: state.toasts.filter(t => t.id !== id) })),
}))

export function toProjectKey(kind: ProjectKind, instanceName: string): string {
  return `${kind === "impl" ? "Impl" : "App"}/${instanceName}`
}

export function parseProjectKey(key: string): SelectedProjectRef | null {
  if (!key) return null
  const slashIdx = key.indexOf("/")
  if (slashIdx > 0) {
    const rawKind = key.slice(0, slashIdx).toLowerCase()
    const instanceName = key.slice(slashIdx + 1)
    if ((rawKind === "impl" || rawKind === "app") && instanceName) {
      return { kind: rawKind, instanceName }
    }
  }
  const colonIdx = key.indexOf(":")
  if (colonIdx > 0) {
    const rawKind = key.slice(0, colonIdx).toLowerCase()
    const instanceName = key.slice(colonIdx + 1)
    if ((rawKind === "impl" || rawKind === "app") && instanceName) {
      return { kind: rawKind, instanceName }
    }
  }
  return null
}
