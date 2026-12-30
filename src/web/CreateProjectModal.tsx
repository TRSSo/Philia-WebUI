import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { PlusCircle, X } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { normalizeConfigWithSchema, validateConfigSchema } from "../shared/schema.js"
import type { ProjectKind } from "../shared/types.js"
import { api } from "./api.js"
import { SchemaForm } from "./SchemaForm.js"
import { Button, Dialog, Input, SwitchToggle } from "./ui.js"
import { useUiStore } from "./ui-store.js"

export function CreateProjectModal() {
  const queryClient = useQueryClient()
  const open = useUiStore(s => s.createModalOpen)
  const defaultKind = useUiStore(s => s.createModalDefaultKind)
  const defaultType = useUiStore(s => s.createModalDefaultType)
  const close = useUiStore(s => s.closeCreateModal)
  const selectProject = useUiStore(s => s.selectProject)
  const pushToast = useUiStore(s => s.pushToast)

  const [kind, setKind] = useState<ProjectKind>(defaultKind)
  const [typeName, setTypeName] = useState<string>("")
  const [instanceName, setInstanceName] = useState<string>("")
  const [autoStart, setAutoStart] = useState(false)
  const [draftConfig, setDraftConfig] = useState<Record<string, any>>({})

  useEffect(() => {
    if (open) {
      setKind(defaultKind)
      if (defaultType) {
        setTypeName(defaultType)
        setInstanceName(defaultType)
      }
    }
  }, [open, defaultKind, defaultType])

  const templatesQuery = useQuery({
    queryKey: ["templates"],
    queryFn: () => api.getTemplates(),
    enabled: open,
  })

  const filteredTemplates = useMemo(
    () => (templatesQuery.data ?? []).filter(t => t.kind === kind),
    [templatesQuery.data, kind],
  )

  useEffect(() => {
    if (!filteredTemplates.length) return
    if (!typeName || !filteredTemplates.some(t => t.typeName === typeName)) {
      const nextType =
        defaultType && filteredTemplates.some(t => t.typeName === defaultType)
          ? defaultType
          : filteredTemplates[0].typeName
      setTypeName(nextType)
      setInstanceName(nextType)
    }
  }, [filteredTemplates, defaultType, typeName])

  const schemaQuery = useQuery({
    queryKey: ["schema-bundle", kind, typeName],
    queryFn: () => api.getSchema(kind, typeName),
    enabled: Boolean(open && typeName),
  })

  useEffect(() => {
    if (!schemaQuery.data) return
    const seeded = normalizeConfigWithSchema(
      schemaQuery.data.schema,
      { name: typeName },
      { isCreate: true, applyDefaults: true },
    )
    setDraftConfig(seeded)
  }, [schemaQuery.data, typeName])

  const validation = useMemo(() => {
    if (!schemaQuery.data) return { valid: true, errors: [] }
    return validateConfigSchema(schemaQuery.data.schema, draftConfig)
  }, [schemaQuery.data, draftConfig])

  const createMutation = useMutation({
    mutationFn: () =>
      api.createProject({
        kind,
        typeName,
        instanceName: instanceName.trim(),
        config: draftConfig,
        autoStart,
      }),
    onSuccess: created => {
      queryClient.invalidateQueries({ queryKey: ["projects"] })
      queryClient.invalidateQueries({ queryKey: ["topology"] })
      selectProject({ kind: created.kind, instanceName: created.instanceName }, "config")
      close()
      pushToast({
        tone: "success",
        title: `已创建项目 ${created.kind === "impl" ? "Impl" : "App"}/${created.instanceName}`,
      })
    },
    onError: err => {
      pushToast({
        tone: "error",
        title: "创建项目失败",
        detail: (err as Error).message,
      })
    },
  })

  return (
    <Dialog.Root open={open} onOpenChange={v => !v && close()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/60 backdrop-blur-xs" />
        <Dialog.Popup className="fixed left-1/2 top-1/2 z-50 w-[94vw] max-w-2xl max-h-[88dvh] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-950 shadow-2xl flex flex-col overflow-hidden">
          <div className="px-5 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
            <Dialog.Title className="text-base font-semibold flex items-center gap-2">
              <PlusCircle className="w-4 h-4 text-indigo-500" />
              新建 Philia 项目实例
            </Dialog.Title>
            <Dialog.Close className="text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer">
              <X className="w-4 h-4" />
            </Dialog.Close>
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setKind("impl")}
                className={`h-10 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                  kind === "impl"
                    ? "bg-indigo-600 text-white border-indigo-500"
                    : "border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300"
                }`}
              >
                Impl 实现端（对接聊天平台协议）
              </button>
              <button
                type="button"
                onClick={() => setKind("app")}
                className={`h-10 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                  kind === "app"
                    ? "bg-indigo-600 text-white border-indigo-500"
                    : "border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300"
                }`}
              >
                App 应用端（业务功能插件与桥接）
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs font-medium">协议类型 / 插件模板</label>
                <select
                  value={typeName}
                  onChange={e => {
                    setTypeName(e.target.value)
                    setInstanceName(e.target.value)
                  }}
                  className="h-9 w-full rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-sm"
                >
                  {filteredTemplates.map(t => (
                    <option key={t.typeName} value={t.typeName}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label className="text-xs font-medium">
                  实例目录名 (Project/{kind === "impl" ? "Impl" : "App"}/&lt;名称&gt;)
                </label>
                <Input
                  placeholder="如 qq-main 或 echo-bot"
                  value={instanceName}
                  onChange={e => setInstanceName(e.target.value)}
                />
              </div>
            </div>

            {schemaQuery.data && (
              <SchemaForm
                schema={schemaQuery.data.schema}
                value={draftConfig}
                sources={schemaQuery.data.sources}
                errors={validation.errors}
                isCreate
                onChange={setDraftConfig}
              />
            )}

            <div className="flex items-center justify-between rounded-xl border border-zinc-200 dark:border-zinc-800 px-3.5 py-2.5">
              <div>
                <div className="text-xs font-medium">创建完成后立即启动守护进程</div>
                <div className="text-[11px] text-zinc-500">
                  自动拉起后台运行实例并接入 Manager RPC 实时监控
                </div>
              </div>
              <SwitchToggle checked={autoStart} onCheckedChange={setAutoStart} />
            </div>
          </div>

          <div className="px-5 py-3.5 border-t border-zinc-200 dark:border-zinc-800 flex items-center justify-end gap-2 bg-zinc-50/70 dark:bg-zinc-900/50">
            <Button variant="outline" onClick={close}>
              取消
            </Button>
            <Button
              variant="primary"
              loading={createMutation.isPending}
              disabled={!instanceName.trim() || !validation.valid}
              onClick={() => createMutation.mutate()}
            >
              创建并写入 config.yml
            </Button>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
