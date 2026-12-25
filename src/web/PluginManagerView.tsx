import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Hammer, PackagePlus, Plus, Puzzle } from "lucide-react"
import { useState } from "react"
import { api } from "./api.js"
import { Badge, Button, Card, Input, RuntimeBadge } from "./ui.js"
import { useUiStore } from "./ui-store.js"

export function PluginManagerView() {
  const queryClient = useQueryClient()
  const openCreateModal = useUiStore(s => s.openCreateModal)
  const pushToast = useUiStore(s => s.pushToast)

  const [newName, setNewName] = useState("")
  const [newRuntime, setNewRuntime] = useState<"typescript" | "rust">("typescript")

  const pluginsQuery = useQuery({
    queryKey: ["plugins"],
    queryFn: () => api.getPlugins(),
  })

  const scaffoldMutation = useMutation({
    mutationFn: () => api.scaffoldPlugin(newName.trim(), newRuntime),
    onSuccess: list => {
      queryClient.setQueryData(["plugins"], list)
      queryClient.invalidateQueries({ queryKey: ["templates"] })
      setNewName("")
      pushToast({
        tone: "success",
        title: "已生成插件工程脚手架",
        detail: `目录 plugin/${newName.trim()} 已就绪`,
      })
    },
    onError: err => {
      pushToast({
        tone: "error",
        title: "生成插件脚手架失败",
        detail: (err as Error).message,
      })
    },
  })

  const buildMutation = useMutation({
    mutationFn: (name: string) => api.buildPlugin(name),
    onSuccess: list => {
      queryClient.setQueryData(["plugins"], list)
      queryClient.invalidateQueries({ queryKey: ["templates"] })
      pushToast({ tone: "success", title: "插件编译构建完成" })
    },
    onError: err => {
      pushToast({ tone: "error", title: "插件构建失败", detail: (err as Error).message })
    },
  })

  const plugins = pluginsQuery.data ?? []

  return (
    <div className="space-y-4">
      <Card className="p-4 flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <PackagePlus className="w-4 h-4 text-indigo-500" />
            生成新插件脚手架 (TypeScript / Rust)
          </h2>
          <p className="text-xs text-zinc-500 dark:text-zinc-400">
            在 <code className="font-mono">plugin/&lt;名称&gt;</code> 下初始化带完整{" "}
            <code className="font-mono">philia.yml</code> 与 Draft 2020-12 配置 Schema 的插件模板。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="w-52">
            <Input
              placeholder="插件目录名称 (如 Echo-App)"
              value={newName}
              onChange={e => setNewName(e.target.value)}
            />
          </div>
          <select
            value={newRuntime}
            onChange={e => setNewRuntime(e.target.value as "typescript" | "rust")}
            className="h-9 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 px-3 text-xs font-medium"
          >
            <option value="typescript">TypeScript (Philia-App-Template)</option>
            <option value="rust">Rust (philia-rs-app-template)</option>
          </select>
          <Button
            size="md"
            variant="primary"
            disabled={!newName.trim()}
            loading={scaffoldMutation.isPending}
            onClick={() => scaffoldMutation.mutate()}
          >
            <Plus className="w-4 h-4" />
            创建脚手架
          </Button>
        </div>
      </Card>

      {plugins.length === 0 ? (
        <Card className="p-10 text-center space-y-2">
          <Puzzle className="w-8 h-8 text-zinc-400 mx-auto" />
          <div className="text-sm font-medium">plugin/ 目录下暂未发现外部插件仓库</div>
          <p className="text-xs text-zinc-500">
            可通过上方脚手架快速新建，或将现有插件克隆到工作区{" "}
            <code className="font-mono">plugin/</code> 目录。
          </p>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {plugins.map(plugin => (
            <Card key={plugin.name} className="p-4 flex flex-col justify-between gap-4">
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold">{plugin.name}</div>
                    <div className="text-[11px] font-mono text-zinc-400">
                      {plugin.sourceDir}/{plugin.name}
                    </div>
                  </div>
                  <RuntimeBadge runtime={plugin.runtime} />
                </div>

                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  {plugin.description || "Philia 模块化插件包"}
                </p>

                <div className="flex flex-wrap gap-1.5">
                  {plugin.kinds.map(k => (
                    <Badge key={k} tone="indigo">
                      支持 {k === "impl" ? "Impl 实现端" : "App 应用端"}
                    </Badge>
                  ))}
                  {plugin.built ? (
                    <Badge tone="emerald">构建产物就绪</Badge>
                  ) : (
                    <Badge tone="amber">尚未编译</Badge>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                <Button
                  size="sm"
                  variant="outline"
                  loading={buildMutation.isPending}
                  onClick={() => buildMutation.mutate(plugin.name)}
                >
                  <Hammer className="w-3.5 h-3.5" />
                  编译构建
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => openCreateModal(plugin.kinds[0] ?? "app", plugin.name)}
                >
                  <Plus className="w-3.5 h-3.5" />
                  新建实例
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}
