import { Eye, EyeOff, Lock, Plus, X } from "lucide-react"
import { useMemo, useState } from "react"
import {
  type ActiveFieldLock,
  collectActiveLocks,
  deleteBySegments,
  formatSocketCustomItem,
  getBySegments,
  joinPointer,
  normalizeConfigWithSchema,
  type PhiliaJsonSchema,
  type PhiliaOptionItem,
  resolveEffectiveFieldSchema,
  SECRET_MASK,
  setBySegments,
} from "../shared/schema.js"
import { Badge, Button, Input, SwitchToggle } from "./ui.js"

export interface SchemaFormProps {
  schema: PhiliaJsonSchema
  value: Record<string, any>
  sources?: Record<string, PhiliaOptionItem[]>
  errors?: Array<{ path: string; message: string }>
  isCreate?: boolean
  onChange: (nextConfig: Record<string, any>) => void
}

function inferOptions(
  node: PhiliaJsonSchema,
  sources: Record<string, PhiliaOptionItem[]>,
): PhiliaOptionItem[] {
  const ext = node["x-philia"]
  const map = new Map<string, PhiliaOptionItem>()

  if (ext?.source && sources[ext.source]) {
    for (const item of sources[ext.source]) {
      map.set(String(item.value), item)
    }
  }
  if (ext?.options) {
    for (const item of ext.options) {
      map.set(String(item.value), item)
    }
  }
  if (!map.size && Array.isArray(node.enum)) {
    for (const v of node.enum) {
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        map.set(String(v), { label: String(v), value: v })
      }
    }
  }
  if (!map.size && Array.isArray(node.anyOf)) {
    for (const branch of node.anyOf) {
      if (
        branch.const !== undefined &&
        (typeof branch.const === "string" ||
          typeof branch.const === "number" ||
          typeof branch.const === "boolean")
      ) {
        map.set(String(branch.const), {
          label: branch.title ?? String(branch.const),
          value: branch.const,
        })
      }
    }
  }
  return [...map.values()]
}

function inferWidget(node: PhiliaJsonSchema, options: PhiliaOptionItem[]): string {
  const ext = node["x-philia"]
  if (ext?.widget) return ext.widget
  if (ext?.secret || node.format === "password") return "password"
  if (node.type === "boolean") return "checkbox"
  if (node.type === "integer" || node.type === "number") return "number"
  if (node.type === "array") return options.length || ext?.source ? "multiselect" : "tags"
  if (node.type === "object" || node.properties) return "object"
  if (options.length > 0) return "select"
  return "text"
}

export function SchemaForm({
  schema,
  value,
  sources = {},
  errors = [],
  isCreate = false,
  onChange,
}: SchemaFormProps) {
  const locks = useMemo(() => collectActiveLocks(schema, value), [schema, value])
  const errorMap = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const e of errors) {
      const list = map.get(e.path) ?? []
      list.push(e.message)
      map.set(e.path, list)
    }
    return map
  }, [errors])

  const updateField = (segs: string[], nextVal: unknown) => {
    const clone = structuredClone(value ?? {})
    if (nextVal === undefined) {
      deleteBySegments(clone, segs)
    } else {
      setBySegments(clone, segs, nextVal)
    }
    const normalized = normalizeConfigWithSchema(schema, clone, {
      isCreate,
      applyDefaults: isCreate,
    })
    onChange(normalized)
  }

  const groupedRootEntries = useMemo(() => {
    const props = schema.properties ?? {}
    const reqSet = new Set(schema.required ?? [])
    const groups = new Map<
      string,
      Array<{ key: string; eff: PhiliaJsonSchema; required: boolean; order: number }>
    >()

    for (const [key, rawChild] of Object.entries(props)) {
      const eff = resolveEffectiveFieldSchema(rawChild, value, [])
      if (!eff) continue
      const ext = eff["x-philia"]
      if (ext?.widget === "hidden") continue
      if (isCreate && ext?.skipInWizard) continue
      const groupName = ext?.group ?? "基础配置"
      const order = ext?.order ?? 100
      const list = groups.get(groupName) ?? []
      list.push({ key, eff, required: reqSet.has(key), order })
      groups.set(groupName, list)
    }

    return [...groups.entries()]
      .map(([group, fields]) => ({
        group,
        minOrder: Math.min(...fields.map(f => f.order)),
        fields: fields.sort((a, b) => a.order - b.order),
      }))
      .sort((a, b) => a.minOrder - b.minOrder)
  }, [schema, value, isCreate])

  return (
    <div className="space-y-5">
      {groupedRootEntries.map(({ group, fields }) => (
        <section
          key={group}
          className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-900/40 p-4 space-y-4"
        >
          <div className="flex items-center justify-between border-b border-zinc-200/80 dark:border-zinc-800 pb-2.5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-600 dark:text-zinc-300">
              {group}
            </h3>
            <span className="text-[11px] text-zinc-400">{fields.length} 项配置</span>
          </div>

          <div className="space-y-4">
            {fields.map(field => (
              <SchemaFieldNode
                key={field.key}
                fieldKey={field.key}
                segments={[field.key]}
                node={field.eff}
                rootData={value}
                required={field.required}
                isCreate={isCreate}
                sources={sources}
                locks={locks}
                errorMap={errorMap}
                onUpdate={updateField}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

function SchemaFieldNode({
  fieldKey,
  segments,
  node,
  rootData,
  required,
  isCreate,
  sources,
  locks,
  errorMap,
  onUpdate,
}: {
  fieldKey: string
  segments: string[]
  node: PhiliaJsonSchema
  rootData: Record<string, any>
  required: boolean
  isCreate: boolean
  sources: Record<string, PhiliaOptionItem[]>
  locks: Map<string, ActiveFieldLock>
  errorMap: Map<string, string[]>
  onUpdate: (segs: string[], val: unknown) => void
}) {
  const [showSecret, setShowSecret] = useState(false)
  const [tagDraft, setTagDraft] = useState("")

  const ext = node["x-philia"]
  const pointer = joinPointer(segments)
  const activeLock = locks.get(pointer)
  const isReadonly = Boolean(ext?.readonly || activeLock)
  const currentVal = getBySegments(rootData, segments)
  const options = useMemo(() => inferOptions(node, sources), [node, sources])
  const widget = inferWidget(node, options)
  const label = ext?.title ?? node.title ?? fieldKey
  const description = ext?.description ?? node.description
  const fieldErrors = errorMap.get(pointer) ?? []

  if (widget === "object" && node.properties) {
    const reqSet = new Set(node.required ?? [])
    const children = Object.entries(node.properties)
      .map(([k, child]) => ({
        key: k,
        eff: resolveEffectiveFieldSchema(child, rootData, segments),
        required: reqSet.has(k),
        order: child["x-philia"]?.order ?? 100,
      }))
      .filter(
        (item): item is { key: string; eff: PhiliaJsonSchema; required: boolean; order: number } =>
          Boolean(item.eff && item.eff["x-philia"]?.widget !== "hidden"),
      )
      .sort((a, b) => a.order - b.order)

    if (!children.length) return null

    return (
      <div className="rounded-lg border border-zinc-200/90 dark:border-zinc-800/90 bg-white/80 dark:bg-zinc-950/40 p-3.5 space-y-3.5">
        <div className="flex items-center justify-between">
          <div>
            <div className="text-sm font-medium text-zinc-800 dark:text-zinc-200">{label}</div>
            {description && (
              <div className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">{description}</div>
            )}
          </div>
          <span className="font-mono text-[11px] text-zinc-400">{pointer}</span>
        </div>
        <div className="space-y-3.5 pl-2 border-l-2 border-indigo-500/25">
          {children.map(child => (
            <SchemaFieldNode
              key={child.key}
              fieldKey={child.key}
              segments={[...segments, child.key]}
              node={child.eff}
              rootData={rootData}
              required={child.required}
              isCreate={isCreate}
              sources={sources}
              locks={locks}
              errorMap={errorMap}
              onUpdate={onUpdate}
            />
          ))}
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label className="text-xs font-medium text-zinc-800 dark:text-zinc-200 flex items-center gap-1.5">
          <span>{label}</span>
          {required && !ext?.omitIfEmpty && <span className="text-rose-500">*</span>}
          <span className="font-mono text-[11px] text-zinc-400 font-normal">{fieldKey}</span>
        </label>
        {activeLock && (
          <Badge tone="amber" className="text-[11px]">
            <Lock className="w-3 h-3" />
            {activeLock.reason ?? `已锁定为 ${String(activeLock.value)}`}
          </Badge>
        )}
      </div>

      {description && <p className="text-xs text-zinc-500 dark:text-zinc-400">{description}</p>}

      {widget === "checkbox" ? (
        <div className="flex items-center gap-2.5 pt-0.5">
          <SwitchToggle
            checked={Boolean(currentVal ?? node.default ?? false)}
            disabled={isReadonly}
            onCheckedChange={checked => onUpdate(segments, checked)}
          />
          <span className="text-xs text-zinc-600 dark:text-zinc-300">
            {(currentVal ?? node.default ?? false) ? "已启用" : "已关闭"}
          </span>
        </div>
      ) : widget === "select" ? (
        <select
          disabled={isReadonly}
          value={String(currentVal ?? node.default ?? options[0]?.value ?? "")}
          onChange={e => {
            const raw = e.target.value
            const matched = options.find(o => String(o.value) === raw)
            onUpdate(segments, matched ? matched.value : raw)
          }}
          className="h-9 w-full rounded-lg border border-zinc-300 dark:border-zinc-700/90 bg-white dark:bg-zinc-900 px-3 text-sm text-zinc-900 dark:text-zinc-100 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 disabled:opacity-60"
        >
          {options.map(opt => (
            <option key={String(opt.value)} value={String(opt.value)}>
              {opt.label}
            </option>
          ))}
        </select>
      ) : widget === "number" || widget === "port" ? (
        <Input
          type="number"
          disabled={isReadonly}
          min={node.minimum ?? (widget === "port" ? 1 : undefined)}
          max={node.maximum ?? (widget === "port" ? 65535 : undefined)}
          placeholder={ext?.placeholder ?? (node.default !== undefined ? String(node.default) : "")}
          value={currentVal === undefined || currentVal === null ? "" : String(currentVal)}
          onChange={e => {
            const raw = e.target.value.trim()
            if (!raw) {
              onUpdate(segments, undefined)
              return
            }
            const num = Number(raw)
            onUpdate(segments, Number.isNaN(num) ? raw : num)
          }}
        />
      ) : widget === "password" ? (
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Input
              type={showSecret ? "text" : "password"}
              disabled={isReadonly}
              placeholder={
                currentVal === SECRET_MASK
                  ? "已保存密钥（保持不变则不覆盖原密钥）"
                  : (ext?.placeholder ?? "留空则不启用鉴权密钥")
              }
              value={typeof currentVal === "string" ? currentVal : ""}
              onChange={e => onUpdate(segments, e.target.value)}
              className="pr-9"
            />
            <button
              type="button"
              onClick={() => setShowSecret(s => !s)}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
            >
              {showSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </button>
          </div>
          {Boolean(currentVal) && !isReadonly && (
            <Button size="sm" variant="outline" onClick={() => onUpdate(segments, "")}>
              清空
            </Button>
          )}
        </div>
      ) : widget === "multiselect" || widget === "tags" ? (
        <div className="space-y-2 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-white/70 dark:bg-zinc-900/60 p-2.5">
          {options.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {options.map(opt => {
                const arr = Array.isArray(currentVal) ? currentVal.map(String) : []
                const active = arr.includes(String(opt.value))
                return (
                  <button
                    key={String(opt.value)}
                    type="button"
                    disabled={isReadonly}
                    onClick={() => {
                      const next = active
                        ? arr.filter(item => item !== String(opt.value))
                        : [...arr, String(opt.value)]
                      onUpdate(segments, next)
                    }}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium border transition cursor-pointer ${
                      active
                        ? "bg-indigo-600 text-white border-indigo-500"
                        : "bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 border-zinc-300 dark:border-zinc-700 hover:border-indigo-400"
                    }`}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
          )}

          {/* Selected tags pills */}
          <div className="flex flex-wrap gap-1.5">
            {(Array.isArray(currentVal) ? currentVal : []).map((item, idx) => (
              <span
                key={`${String(item)}-${idx}`}
                className="inline-flex items-center gap-1 rounded-md bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/30 px-2 py-0.5 text-xs font-mono"
              >
                {String(item)}
                {!isReadonly && (
                  <button
                    type="button"
                    onClick={() => {
                      const arr = Array.isArray(currentVal) ? [...currentVal] : []
                      arr.splice(idx, 1)
                      onUpdate(segments, arr)
                    }}
                    className="hover:text-rose-500 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </span>
            ))}
            {(!Array.isArray(currentVal) || currentVal.length === 0) && (
              <span className="text-xs text-zinc-400">尚未添加条目</span>
            )}
          </div>

          {(widget === "tags" || ext?.allowCustom !== false) && !isReadonly && (
            <div className="flex items-center gap-2 pt-1">
              <Input
                value={tagDraft}
                placeholder={
                  ext?.placeholder ??
                  (ext?.customTransform === "socket-uri"
                    ? "输入自定义地址（如 Impl/Milky 或 tcp://127.0.0.1:2536），回车添加"
                    : "输入条目后按回车或点击添加")
                }
                onChange={e => setTagDraft(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter") {
                    e.preventDefault()
                    const sep = ext?.customSeparator ?? ","
                    const parts = tagDraft
                      .split(sep)
                      .map(s =>
                        ext?.customTransform === "socket-uri"
                          ? formatSocketCustomItem(s)
                          : s.trim(),
                      )
                      .filter(Boolean)
                    if (!parts.length) return
                    const prev = Array.isArray(currentVal) ? currentVal.map(String) : []
                    onUpdate(segments, [...new Set([...prev, ...parts])])
                    setTagDraft("")
                  }
                }}
              />
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  const sep = ext?.customSeparator ?? ","
                  const parts = tagDraft
                    .split(sep)
                    .map(s =>
                      ext?.customTransform === "socket-uri" ? formatSocketCustomItem(s) : s.trim(),
                    )
                    .filter(Boolean)
                  if (!parts.length) return
                  const prev = Array.isArray(currentVal) ? currentVal.map(String) : []
                  onUpdate(segments, [...new Set([...prev, ...parts])])
                  setTagDraft("")
                }}
              >
                <Plus className="w-3.5 h-3.5" />
                添加
              </Button>
            </div>
          )}
        </div>
      ) : (
        <Input
          type={widget === "url" ? "url" : "text"}
          disabled={isReadonly}
          placeholder={ext?.placeholder ?? (node.default !== undefined ? String(node.default) : "")}
          value={currentVal === undefined || currentVal === null ? "" : String(currentVal)}
          onChange={e => onUpdate(segments, e.target.value)}
        />
      )}

      {fieldErrors.map((msg, i) => (
        <p key={i} className="text-xs text-rose-500 font-medium">
          {msg}
        </p>
      ))}
    </div>
  )
}
