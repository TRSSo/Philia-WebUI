# Philia-WebUI

[Philia](https://github.com/TRSSo/Philia) 通用聊天应用框架可视化管理控制台，基于 **同源配置 Schema (`JSON Schema Draft 2020-12 + x-philia`)** 实现一次配置声明在 TUI、WebUI、YAML 编辑器与 TypeScript / Rust 插件间的多端统一复用。

完整协议与框架文档请参阅：<https://p.trss.me>

## 核心特性

- **同源配置 Schema 多端复用**：由 TypeBox 1.x 生成标准 `JSON Schema Draft 2020-12` 与 `x-philia` 扩展元数据（条件显隐 `when`、多态分支 `variants`、字段联动锁 `locks`、敏感密钥脱敏 `secret`、动态数据源 `source`），TypeScript 与 Rust 插件无需编写任何前端代码即可自动渲染完整表单与 TUI 向导。
- **表单 + CodeMirror 6 YAML 双视图无损同步**：基于 `yaml` AST (`YAML.parseDocument()`) 节点级就地更新，表单修改不会丢失手写 `# 注释`，自动识别运行中实例的磁盘配置漂移（`RUNNING_DIRTY`）并提供一键热重启。
- **Impl ↔ App 双列交互式连接拓扑**：自动解析工作区全部 `Socket` / `WebSocket` 端点，支持点击配对连线、协议角色冲突告警、实时外部对端合成与一键抓包。
- **Philia-App-AI 智能体工作台 (AI Studio)**：按需懒加载三层分级模型路由（`auxiliary` / `chat` / `agent` 独立思考强度、输出上限与有序故障转移备用链）、结构化人格工坊（官方人格模板库、分群五层社交触发策略绑定、零副作用系统前缀哈希与记忆召回沙盒试聊 Dry-Run Playground）、内置联网搜索/群聊爬楼总结/周期提醒/生图/语音合成配置、四级隔离记忆生命周期与群梗晋升工作台、滚动用户画像与好感度/社交电量看板、高危审批队列，以及 KV-Cache 前缀命中率、思考 Token 消耗与实时并行工具调用链路遥测面板。
- **双模实时日志与 `.log.zst` 归档阅读器**：提供 `virtua` + `anser` 高帧率 ANSI 彩色虚拟列表与按需加载的 `@xterm/xterm` 原始终端，内置 Node.js 24 原生流式 Zstd 解压查看历史 `.log.zst` 归档。
- **结构化交互通知中心**：原生支持终端与网页双端扫码登录（`uqr` 矢量 SVG 二维码）、滑块验证码票据回填、失败保留上下文重试与乐观修订号防重放。
- **内置 WebTTY 聊天调试沙盒**：直接挂载 `TTY.Impl` 虚拟协议服务端或客户端直连模式，无需登录外部聊天账号即可在网页气泡界面实时联调任意插件指令与戳一戳等通知事件。
- **零信任本地安全基线**：默认绑定 `127.0.0.1`，首次启动自动生成 256-bit CSPRNG 访问密钥与一次性免密登录链接（`302` 兑换 `HttpOnly; SameSite=Strict` 会话 Cookie），支持只读分享密钥（`viewer_token`）、登录限流、出站 SSRF 防护、CSP 沙箱产物隔离与 `realpath` 目录边界隔离。

## 快速开始

### 1. 在 Philia 工作区中作为插件使用（推荐）

在 `Philia` 根目录下克隆预构建 `lib` 分支到 `plugin/Philia-WebUI`：

```bash
git clone -b lib https://github.com/TRSSo/Philia-WebUI plugin/Philia-WebUI
pnpm install
```

启动 WebUI 控制台（也可在 `node .` TUI 主菜单中选择 `🌐 启动 WebUI 控制台`）：

```bash
node . webui
# 指定监听地址、端口或自动唤起默认浏览器：
node . webui --host 127.0.0.1 --port 2530 --open
```

终端将输出免密一次性登录链接，浏览器打开后自动兑换 `HttpOnly` 会话并隐去 URL 中的密钥参数。

### 2. 独立源码开发与构建

环境要求：**Node.js >= 24**、**pnpm**。

```bash
git clone https://github.com/TRSSo/Philia-WebUI
cd Philia-WebUI
pnpm install
pnpm run build
pnpm test
```

独立指定任意 Philia / `philia-rs` 工作区目录启动：

```bash
node lib/bin.js --workspace /path/to/Philia --host 127.0.0.1 --port 2530
```

## 技术栈

| 层级 | 选型 |
| :--- | :--- |
| 前端视图与组件原语 | React 19.3 + `@base-ui/react` (shadcn/ui Base UI 架构) + Tailwind CSS v4 + Vite 8 |
| 状态管理与实时同步 | TanStack Query v5 + Zustand v5 + 单路多路复用 WebSocket (`/api/v1/ws`) |
| 同源配置 Schema 引擎 | TypeBox 1.4 (`JSON Schema Draft 2020-12` + `x-philia` 元数据 IR) + `yaml` AST |
| 代码编辑与日志渲染 | CodeMirror 6 (`@codemirror/lang-yaml`) + `virtua` + `anser` + `@xterm/xterm` + `uqr` |
| 后端协调网关 | Hono 5 + `@hono/node-server` + `ws` + Philia Socket v1 (`JSON+CRC32`) RPC 桥接 |
| 代码规范与测试 | Biome 2 + TypeScript 7 + `node --test` |

## 开源协议

本项目基于 [LGPL-3.0](./LICENSE) 协议开源。
