import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  Columns2,
  FileSliders,
  RotateCcw,
  Save,
  Zap,
} from "lucide-react"
import React, { Suspense, useEffect, useMemo, useState } from "react"
import YAML from "yaml"
import { validateConfigSchema } from "../shared/schema.js"
import { api } from "./api.js"
import { SchemaForm } from "./SchemaForm.js"
import { Badge, Button, Card, StateBadge } from "./ui.js"
import { useUiStore } from "./ui-store.js"

const LazyYamlEditor = React.lazy(() => import("./YamlEditor.js"))

type EditorMode = "form" | "split" | "yaml"

function syncObjectIntoYamlPreview(baseYaml: string, nextObj: Record<string, any>): string {
  try {
    if (!baseYaml.trim()) return YAML.stringify(nextObj)
    const doc = YAML.parseDocument(baseYaml)
    if (doc.errors.length > 0) return YAML.stringify(nextObj)

    const applyMap = (oldVal: any, newVal: any, path: string[]) => {
      if (
        newVal &&
        typeof newVal === "object" &&
        !Array.isArray(newVal) &&
        oldVal &&
        typeof oldVal === "object" &&
        !Array.isArray(oldVal)
      ) {
        for (const k of Object.keys(oldVal)) {
          if (!(k in newVal)) doc.deleteIn([...path, k])
        }
        for (const [k, v] of Object.entries(newVal)) {
          applyMap(oldVal[k], v, [...path, k])
        }
        return
      }
      if (JSON.stringify(oldVal) !== JSON.stringify(newVal)) {
        if (newVal === undefined) doc.deleteIn(path)
        else doc.setIn(path, newVal)
      }
    }

    const currentJs = (doc.toJS({ maxAliasCount: 50 }) ?? {}) as Record<string, any>
    for (const k of Object.keys(currentJs)) {
      if (!(k in nextObj)) doc.deleteIn([k])
    }
    for (const [k, v] of Object.entries(nextObj)) {
      applyMap(currentJs[k], v, [k])
    }
    return doc.toString()
  } catch {
    return YAML.stringify(nextObj)
  }
}

export function ConfigWorkspace() {
  const projects = useUiStore(s => s.projects)
  const selectedProject = useUiStore(s => s.selectedProject)
  const selectProject = useUiStore(s => s.selectProject)
  const pushToast = useUiStore(s => s.pushToast)
  const openCreateModal = useUiStore(s => s.openCreateModal)
  const queryClient = useQueryClient()

  const [mode, setMode] = useState<EditorMode>("split")
  const [draftObj, setDraftObj] = useState<Record<string, any>>({})
  const [draftYaml, setDraftYaml] = useState("")
  const [yamlParseError, setYamlParseError] = useState<string | null>(null)
  const [lastEditedSide, setLastEditedSide] = useState<"form" | "yaml">("form")
  const [unsaved, setUnsaved] = useState(false)

  const configQuery = useQuery({
    queryKey: ["project-config", selectedProject?.kind, selectedProject?.instanceName],
    queryFn: () => api.getProjectConfig(selectedProject!.kind, selectedProject!.instanceName),
    enabled: Boolean(selectedProject),
  })

  useEffect(() => {
    if (!configQuery.data) return
    setDraftObj(structuredClone(configQuery.data.config))
    setDraftYaml(configQuery.data.rawYaml)
    setYamlParseError(null)
    setLastEditedSide("form")
    setUnsaved(false)
  }, [configQuery.data])

  const liveValidation = useMemo(() => {
    if (!configQuery.data) return { valid: true, errors: [] }
    return validateConfigSchema(configQuery.data.schema, draftObj)
  }, [configQuery.data, draftObj])

  const handleFormChange = (nextConfig: Record<string, any>) => {
    setDraftObj(nextConfig)
    setDraftYaml(prev => syncObjectIntoYamlPreview(prev, nextConfig))
    setYamlParseError(null)
    setLastEditedSide("form")
    setUnsaved(true)
  }

  const handleYamlChange = (nextYaml: string) => {
    setDraftYaml(nextYaml)
    setLastEditedSide("yaml")
    setUnsaved(true)
    try {
      const doc = YAML.parseDocument(nextYaml)
      if (doc.errors.length > 0) {
        setYamlParseError(doc.errors[0].message)
        return
      }
      const parsed = doc.toJS({ maxAliasCount: 50 })
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        setYamlParseError("YAML 根节点必须为键值映射对象")
        return
      }
      setYamlParseError(null)
      setDraftObj(parsed as Record<string, any>)
    } catch (err) {
      setYamlParseError((err as Error)?.message ?? "YAML 解析异常")
    }
  }

  const saveMutation = useMutation({
    mutationFn: async (andRestart: boolean) => {
      if (!selectedProject) throw Error("未选择项目")
      const payload =
        lastEditedSide === "yaml" || mode === "yaml" ? { rawYaml: draftYaml } : { config: draftObj }
      const saved = await api.saveProjectConfig(
        selectedProject.kind,
        selectedProject.instanceName,
        payload,
      )
      if (andRestart) {
        await api.restartProject(selectedProject.kind, selectedProject.instanceName)
      }
      return { saved, andRestart }
    },
    onSuccess: ({ saved, andRestart }) => {
      setDraftObj(structuredClone(saved.config))
      setDraftYaml(saved.rawYaml)
      setUnsaved(false)
      queryClient.invalidateQueries({ queryKey: ["projects"] })
      queryClient.invalidateQueries({
        queryKey: ["project-config", selectedProject?.kind, selectedProject?.instanceName],
      })
      queryClient.invalidateQueries({ queryKey: ["topology"] })
      pushToast({
        tone: "success",
        title: andRestart ? "配置已保存并完成热重启" : "配置已原子写入 config.yml",
        detail: "YAML 注释结构与未改动密钥已完整保留",
      })
    },
    onError: err => {
      pushToast({
        tone: "error",
        title: "保存配置失败",
        detail: (err as Error).message,
      })
    },
  })

  if (!projects.length) {
    return (
      <Card className="p-10 text-center space-y-3">
        <div className="text-base font-semibold">当前工作区暂无已创建的项目实例</div>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          创建任意实现端（Milky / OneBotv11）或应用端项目后，即可在此体验同源 JSON Schema
          可视化表单与保留注释的 YAML 双视图编辑。
        </p>
        <div className="pt-2 flex justify-center gap-2">
          <Button variant="primary" onClick={() => openCreateModal("impl")}>
            新建实现端项目
          </Button>
          <Button variant="secondary" onClick={() => openCreateModal("app")}>
            新建应用端项目
          </Button>
        </div>
      </Card>
    )
  }

  const activeSummary = projects.find(
    p => p.kind === selectedProject?.kind && p.instanceName === selectedProject?.instanceName,
  )

  return (
    <div className="space-y-4">
      {/* Top project switcher + mode switcher */}
      <Card className="p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={selectedProject ? `${selectedProject.kind}:${selectedProject.instanceName}` : ""}
            onChange={e => {
              if (unsaved && !window.confirm("当前有未保存的配置修改，确定丢弃并切换项目吗？")) {
                return
              }
              const [kind, ...rest] = e.target.value.split(":")
              if (kind === "impl" || kind === "app") {
                selectProject({ kind, instanceName: rest.join(":") })
              }
            }}
            className="h-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-sm font-medium"
          >
            {projects.map(p => (
              <option key={`${p.kind}:${p.instanceName}`} value={`${p.kind}:${p.instanceName}`}>
                [{p.kind === "impl" ? "Impl 实现端" : "App 应用端"}] {p.instanceName} ({p.typeName})
              </option>
            ))}
          </select>

          {activeSummary && <StateBadge state={activeSummary.state} />}
          {unsaved && <Badge tone="amber">未保存修改</Badge>}
          {!yamlParseError && liveValidation.valid ? (
            <Badge tone="emerald">
              <CheckCircle2 className="w-3 h-3" />
              Schema 校验通过
            </Badge>
          ) : (
            <Badge tone="rose">
              <AlertTriangle className="w-3 h-3" />
              {yamlParseError ? "YAML 语法错误" : `${liveValidation.errors.length} 项校验待修正`}
            </Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-zinc-300 dark:border-zinc-700 p-0.5 bg-zinc-100 dark:bg-zinc-800/80">
            <button
              type="button"
              onClick={() => setMode("form")}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                mode === "form"
                  ? "bg-white dark:bg-zinc-900 text-indigo-600 dark:text-indigo-300 shadow-2xs"
                  : "text-zinc-600 dark:text-zinc-400"
              }`}
            >
              <FileSliders className="w-3.5 h-3.5" />
              表单视图
            </button>
            <button
              type="button"
              onClick={() => setMode("split")}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                mode === "split"
                  ? "bg-white dark:bg-zinc-900 text-indigo-600 dark:text-indigo-300 shadow-2xs"
                  : "text-zinc-600 dark:text-zinc-400"
              }`}
            >
              <Columns2 className="w-3.5 h-3.5" />
              分栏双视图
            </button>
            <button
              type="button"
              onClick={() => setMode("yaml")}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer ${
                mode === "yaml"
                  ? "bg-white dark:bg-zinc-900 text-indigo-600 dark:text-indigo-300 shadow-2xs"
                  : "text-zinc-600 dark:text-zinc-400"
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              YAML 源码
            </button>
          </div>

          <Button
            size="sm"
            variant="outline"
            disabled={!unsaved || saveMutation.isPending}
            onClick={() => {
              if (!configQuery.data) return
              setDraftObj(structuredClone(configQuery.data.config))
              setDraftYaml(configQuery.data.rawYaml)
              setYamlParseError(null)
              setUnsaved(false)
            }}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            重置
          </Button>

          <Button
            size="sm"
            variant="primary"
            loading={saveMutation.isPending}
            disabled={Boolean(yamlParseError) || !liveValidation.valid}
            onClick={() => saveMutation.mutate(false)}
          >
            <Save className="w-3.5 h-3.5" />
            保存配置
          </Button>

          {activeSummary &&
            (activeSummary.state === "RUNNING_CLEAN" ||
              activeSummary.state === "RUNNING_DIRTY") && (
              <Button
                size="sm"
                variant="warning"
                loading={saveMutation.isPending}
                disabled={Boolean(yamlParseError) || !liveValidation.valid}
                onClick={() => saveMutation.mutate(true)}
              >
                <Zap className="w-3.5 h-3.5" />
                保存并热重启
              </Button>
            )}
        </div>
      </Card>

      {/* Dirty running banner */}
      {activeSummary?.dirtyConfig && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 text-xs text-amber-800 dark:text-amber-200">
            <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
            <span>
              磁盘上的 <code className="font-mono">config.yml</code>{" "}
              已变更，当前运行中的子进程仍在使用旧配置快照。重启实例后新配置将立即生效。
            </span>
          </div>
          <Button
            size="xs"
            variant="warning"
            loading={saveMutation.isPending}
            onClick={() => saveMutation.mutate(true)}
          >
            立即应用并重启
          </Button>
        </div>
      )}

      {configQuery.isLoading ? (
        <Card className="p-8 text-center text-sm text-zinc-500">
          正在加载配置与 Schema 元数据...
        </Card>
      ) : configQuery.data ? (
        <div
          className={
            mode === "split"
              ? "grid grid-cols-1 xl:grid-cols-2 gap-4 items-start"
              : "grid grid-cols-1 gap-4"
          }
        >
          {(mode === "form" || mode === "split") && (
            <Card className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold">
                    {configQuery.data.schema.title ?? `${configQuery.data.typeName} 配置表单`}
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    由 Draft 2020-12 + x-philia 同源 Schema 自动渲染（与 TUI 设置向导 100%
                    共享同一声明）
                  </p>
                </div>
                <Badge tone="indigo">Draft 2020-12</Badge>
              </div>

              <SchemaForm
                schema={configQuery.data.schema}
                value={draftObj}
                sources={configQuery.data.sources}
                errors={liveValidation.errors}
                onChange={handleFormChange}
                onJumpToYaml={() => setMode("yaml")}
                onAction={async (action, targetUrl) => {
                  if (!selectedProject || action.kind !== "probe") return
                  try {
                    const res = await api.probeConfigEndpoint(
                      selectedProject.kind,
                      selectedProject.instanceName,
                      targetUrl,
                    )
                    pushToast({
                      tone: res.reachable ? "success" : "error",
                      title: res.reachable
                        ? `${action.label}：连通成功 (${res.latencyMs}ms)`
                        : `${action.label}：连接失败`,
                      detail: res.reachable
                        ? res.status !== undefined
                          ? `HTTP ${res.status}`
                          : "WebSocket 握手成功"
                        : res.error,
                    })
                  } catch (err) {
                    pushToast({
                      tone: "error",
                      title: `${action.label}：探测失败`,
                      detail: (err as Error).message,
                    })
                  }
                }}
              />
            </Card>
          )}

          {(mode === "yaml" || mode === "split") && (
            <Card className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold">
                    Project/{configQuery.data.kind === "impl" ? "Impl" : "App"}/
                    {configQuery.data.instanceName}/config.yml
                  </h2>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    基于 YAML AST 节点级就地更新，完整保留手写 # 注释；敏感字段自动脱敏保护
                  </p>
                </div>
                {yamlParseError ? (
                  <Badge tone="rose">语法错误</Badge>
                ) : (
                  <Badge tone="neutral">CodeMirror 6</Badge>
                )}
              </div>

              {yamlParseError && (
                <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-600 dark:text-rose-300 font-mono">
                  {yamlParseError}
                </div>
              )}

              <Suspense
                fallback={
                  <div className="h-[560px] rounded-xl border border-zinc-800 flex items-center justify-center text-xs text-zinc-500">
                    正在按需加载 CodeMirror 6 YAML 编辑器...
                  </div>
                }
              >
                <LazyYamlEditor
                  value={draftYaml}
                  onChange={handleYamlChange}
                  className="h-[560px]"
                />
              </Suspense>
            </Card>
          )}
        </div>
      ) : null}
    </div>
  )
}
