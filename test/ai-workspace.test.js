import assert from "node:assert/strict"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import zlib from "node:zlib"
import { ulid } from "ulid"
import { WebSocket } from "ws"
import YAML from "yaml"
import { startWebUiServer } from "../lib/server/index.js"

function encodeFrame(obj) {
  const jsonBuf = Buffer.from(JSON.stringify(obj), "utf8")
  const crc = Buffer.allocUnsafe(4)
  crc.writeUInt32BE(zlib.crc32(jsonBuf) >>> 0, 0)
  const payload = Buffer.concat([crc, jsonBuf])
  const header = Buffer.allocUnsafe(4)
  header.writeUInt32BE(payload.length, 0)
  return Buffer.concat([header, payload])
}

function startMockAiManagerSocket(socketFilePath) {
  const providers = new Map()
  const artifacts = new Map()
  const reminders = new Map([
    [
      "rmd_01",
      {
        id: "rmd_01",
        scope: "group:9001",
        scene: "group",
        targetId: "9001",
        creatorId: "u_101",
        message: "深渊结算提醒",
        fireAt: Date.now() + 3600_000,
        status: "pending",
        createdAt: Date.now(),
      },
    ],
  ])
  const installedPresets = new Set()
  let builtinCfg = {
    tools: {
      webSearch: true,
      webFetch: true,
      timeAndCalc: true,
      scheduleReminder: true,
      sendSticker: true,
      generateImage: false,
    },
    webSearch: {
      provider: "auto",
      maxResults: 5,
      hasApiKey: false,
    },
  }
  const traceFollowers = new Map()

  const endpoint =
    process.platform === "win32"
      ? `\\\\?\\pipe\\${path.resolve(socketFilePath)}`
      : path.resolve(socketFilePath)

  const server = net.createServer(sock => {
    let buf = Buffer.alloc(0)
    let handshaked = false

    sock.on("data", chunk => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
      while (buf.length >= 4) {
        const bodyLen = buf.readUInt32BE(0)
        if (buf.length < 4 + bodyLen) break
        const frame = buf.subarray(4, 4 + bodyLen)
        buf = buf.subarray(4 + bodyLen)
        if (frame.length < 4) continue
        const body = frame.subarray(4)
        if (!handshaked) {
          handshaked = true
          sock.write(
            encodeFrame({
              version: 1,
              id: ulid(),
              name: "Philia-App-AI-Manager",
              encode: ["JSON"],
              verify: ["CRC32"],
            }),
          )
          continue
        }
        const msg = JSON.parse(body.toString("utf8"))
        if (msg.code !== 0) continue

        // EStatus.Async = 2 立即确认，随后返回 EStatus.Success = 1
        sock.write(encodeFrame({ id: msg.id, code: 2 }))
        let data = {}
        if (msg.name === "countNotice") {
          data = 0
        } else if (msg.name === "getMetrics") {
          data = {
            pid: process.pid,
            startedAt: Date.now() - 1000,
            uptimeMs: 1000,
            rxFrames: 2,
            txFrames: 2,
            inboundEvents: 0,
            apiCalls: 1,
          }
        } else if (msg.name === "ai.getOverview") {
          data = {
            providersCount: providers.size,
            enabledProvidersCount: providers.size,
            cooldownProvidersCount: 0,
            interactiveActive: 0,
            backgroundActive: 0,
            personasCount: 1,
            groupPoliciesCount: 0,
            delegatesCount: installedPresets.size,
            mcpServersCount: 0,
            skillsCount: 0,
            knowledgeDocsCount: 0,
            activeMemoriesCount: 0,
            stickersCount: 0,
            artifactsCount: artifacts.size,
            pendingApprovalsCount: 0,
            pendingRemindersCount: reminders.size,
            enabledBuiltinsCount: 5,
            routing: {
              defaultProviderId: "prv_openai",
              defaultModel: "gpt-4.1-mini",
              fallbackChain: [],
              tiers: {},
              maxInteractiveConcurrency: 8,
              maxBackgroundConcurrency: 3,
              cooldownMs: 60000,
            },
          }
        } else if (msg.name === "ai.getBuiltinConfig") {
          data = { config: builtinCfg }
        } else if (msg.name === "ai.saveBuiltinConfig") {
          const d = msg.data || {}
          const hasKey = Boolean(d.webSearch?.apiKey) || builtinCfg.webSearch.hasApiKey
          builtinCfg = {
            tools: { ...builtinCfg.tools, ...(d.tools || {}) },
            webSearch: {
              provider: d.webSearch?.provider || builtinCfg.webSearch.provider,
              maxResults: d.webSearch?.maxResults ?? builtinCfg.webSearch.maxResults,
              hasApiKey: hasKey,
              ...(hasKey ? { apiKeyPreview: "tvly••••999" } : {}),
            },
            ...(d.imageRoute ? { imageRoute: d.imageRoute } : {}),
            ...(d.ttsRoute ? { ttsRoute: d.ttsRoute } : {}),
          }
          data = { config: builtinCfg }
        } else if (msg.name === "ai.listPresets") {
          data = {
            presets: [
              {
                id: "preset.delegate.yunzai_panel",
                kind: "delegate",
                name: "Philia-App-Yunzai 游戏面板委派",
                description: "零改造沙箱捕获角色面板并多模态识图",
                installed: installedPresets.has("preset.delegate.yunzai_panel"),
              },
            ],
          }
        } else if (msg.name === "ai.applyPreset") {
          const pid = String(msg.data?.id || "")
          installedPresets.add(pid)
          data = { ok: true, presetId: pid, kind: "delegate", targetId: "dlg_yunzai_panel" }
        } else if (msg.name === "ai.listReminders") {
          data = { reminders: [...reminders.values()] }
        } else if (msg.name === "ai.deleteReminder") {
          const deleted = reminders.delete(String(msg.data?.id || ""))
          data = { deleted }
        } else if (msg.name === "ai.upsertProvider") {
          const d = msg.data || {}
          const id = d.id || `prv_${providers.size + 1}`
          const masked = {
            id,
            name: d.name,
            protocol: d.protocol || "openai",
            baseUrl: d.baseUrl,
            defaultModel: d.defaultModel,
            enabled: d.enabled !== false,
            hasApiKey: Boolean(d.apiKey),
            apiKeyPreview: d.apiKey ? `${String(d.apiKey).slice(0, 4)}••••999` : undefined,
          }
          providers.set(id, masked)
          data = { provider: masked }
        } else if (msg.name === "ai.listProviders") {
          data = { providers: [...providers.values()] }
        } else if (msg.name === "ai.getArtifactContent") {
          const found = artifacts.get(msg.data?.id)
          if (!found) {
            sock.write(
              encodeFrame({ id: msg.id, code: 3, data: { message: "ARTIFACT_NOT_FOUND" } }),
            )
            continue
          }
          data = found
        } else if (msg.name === "ai.followTrace") {
          traceFollowers.set(sock, msg.data?.handle || "receiveAiTrace")
          data = { subscribed: true }
        } else if (msg.name === "ai.unfollowTrace") {
          traceFollowers.delete(sock)
          data = { subscribed: false }
        }
        sock.write(encodeFrame({ id: msg.id, code: 1, data }))
      }
    })

    sock.on("close", () => {
      traceFollowers.delete(sock)
    })
  })

  return new Promise((resolve, reject) => {
    server.once("error", reject)
    server.listen(endpoint, () => {
      resolve({
        storeArtifact(id, meta, content) {
          artifacts.set(id, { meta, content })
        },
        emitTrace(evt) {
          for (const [sock, handle] of traceFollowers.entries()) {
            sock.write(encodeFrame({ id: ulid(), code: 0, name: handle, data: evt }))
          }
        },
        close: () =>
          new Promise(res => {
            server.close(() => res())
          }),
      })
    })
  })
}

test("Philia-WebUI AI control-plane RPC proxy, builtins/presets/reminders, RBAC, SSRF guard, CSP artifact sandbox & live WS ai_trace_batch", async () => {
  const wsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "philia-webui-ai-"))
  const appDir = path.join(wsRoot, "Project", "App", "ai-main")
  const pluginDir = path.join(wsRoot, "plugin", "Philia-App-AI")
  fs.mkdirSync(appDir, { recursive: true })
  fs.mkdirSync(pluginDir, { recursive: true })

  fs.writeFileSync(
    path.join(pluginDir, "philia.yml"),
    YAML.stringify({
      name: "Philia-App-AI",
      type: "app",
      role: "app",
      runtime: "typescript",
      entry: "./lib/app.js",
      capabilities: ["ai"],
    }),
    "utf8",
  )

  const mgrSockPath = path.join(appDir, "Manager")
  const dummyImplSock = `unix://${path.join(wsRoot, "dummy-impl.sock")}`
  fs.writeFileSync(
    path.join(appDir, "config.yml"),
    YAML.stringify({
      id: "01JWEBUI000000000000000001",
      name: "Philia-App-AI",
      plugin: "Philia-App-AI",
      command: { prefix: "/", split: " " },
      philia: {
        name: "Philia-App-AI",
        type: "Socket",
        role: "Client",
        path: [dummyImplSock],
      },
    }),
    "utf8",
  )

  const mockMgr = await startMockAiManagerSocket(mgrSockPath)
  const srv = await startWebUiServer({
    workspaceRoot: wsRoot,
    host: "127.0.0.1",
    port: 0,
    token: "admin-secret-token-123456",
    viewerToken: "viewer-readonly-token-654321",
  })

  const adminHeaders = {
    Authorization: "Bearer admin-secret-token-123456",
    "Content-Type": "application/json",
  }
  const viewerHeaders = {
    Authorization: "Bearer viewer-readonly-token-654321",
    "Content-Type": "application/json",
  }

  try {
    // 1. 插件市场包含官方 Philia-App-AI 并支持 kind=app / kind=impl 过滤
    const mktRes = await fetch(`${srv.url}/api/v1/plugins/market?kind=app`, {
      headers: adminHeaders,
    })
    const mktJson = await mktRes.json()
    assert.equal(mktJson.ok, true)
    assert.ok(mktJson.catalog.some(item => item.name === "Philia-App-AI" && item.official))
    assert.ok(mktJson.catalog.every(item => item.kinds.includes("app")))

    // 2. 项目总览自动标记 capabilities: ["ai"] 并成功连接运行中 Manager Socket
    const projRes = await fetch(`${srv.url}/api/v1/projects`, { headers: adminHeaders })
    const projJson = await projRes.json()
    const aiProj = projJson.projects.find(p => p.instanceName === "ai-main")
    assert.ok(aiProj)
    assert.deepEqual(aiProj.capabilities, ["ai"])
    assert.equal(aiProj.state, "RUNNING_CLEAN")

    // 3. 模型提供商增删改查、密钥脱敏与 SSRF 云元数据探测拦截
    const createPrv = await fetch(`${srv.url}/api/v1/ai/ai-main/providers`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        id: "prv_openai",
        name: "OpenAI 主网关",
        protocol: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-super-secret-value-999",
        defaultModel: "gpt-4.1-mini",
        enabled: true,
      }),
    })
    const createdPrvJson = await createPrv.json()
    assert.equal(createdPrvJson.ok, true)
    assert.equal(createdPrvJson.provider.hasApiKey, true)
    assert.equal("apiKey" in createdPrvJson.provider, false)

    const ssrfProbe = await fetch(`${srv.url}/api/v1/ai/ai-main/providers/probe`, {
      method: "POST",
      headers: adminHeaders,
      body: JSON.stringify({
        provider: {
          protocol: "openai",
          baseUrl: "http://169.254.169.254/latest/meta-data",
        },
      }),
    })
    assert.equal(ssrfProbe.status, 400)

    // 3b. 内置能力路由配置脱敏、一键预设启用与定时提醒管理
    const putBuiltins = await fetch(`${srv.url}/api/v1/ai/ai-main/builtins`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({
        tools: { generateImage: true },
        webSearch: { provider: "tavily", apiKey: "tvly-secret-999", maxResults: 5 },
      }),
    })
    const putBuiltinsJson = await putBuiltins.json()
    assert.equal(putBuiltinsJson.ok, true)
    assert.equal(putBuiltinsJson.config.tools.generateImage, true)
    assert.equal(putBuiltinsJson.config.webSearch.hasApiKey, true)
    assert.equal("apiKey" in putBuiltinsJson.config.webSearch, false)

    const viewerPresetAttempt = await fetch(
      `${srv.url}/api/v1/ai/ai-main/presets/preset.delegate.yunzai_panel/apply`,
      { method: "POST", headers: viewerHeaders },
    )
    assert.equal(viewerPresetAttempt.status, 403)

    const applyPresetRes = await fetch(
      `${srv.url}/api/v1/ai/ai-main/presets/preset.delegate.yunzai_panel/apply`,
      { method: "POST", headers: adminHeaders },
    )
    const applyPresetJson = await applyPresetRes.json()
    assert.equal(applyPresetJson.ok, true)
    assert.equal(applyPresetJson.targetId, "dlg_yunzai_panel")

    const remindersRes = await fetch(`${srv.url}/api/v1/ai/ai-main/reminders`, {
      headers: viewerHeaders,
    })
    const remindersJson = await remindersRes.json()
    assert.equal(remindersJson.reminders.length, 1)

    const delReminderRes = await fetch(`${srv.url}/api/v1/ai/ai-main/reminders/rmd_01`, {
      method: "DELETE",
      headers: adminHeaders,
    })
    assert.equal((await delReminderRes.json()).deleted, true)

    // 4. Viewer 只读访客权限校验：允许读取 overview，禁止修改配置，禁止下载落盘原始产物内容
    const viewerOv = await fetch(`${srv.url}/api/v1/ai/ai-main/overview`, {
      headers: viewerHeaders,
    })
    assert.equal(viewerOv.status, 200)

    const viewerMut = await fetch(`${srv.url}/api/v1/ai/ai-main/providers`, {
      method: "POST",
      headers: viewerHeaders,
      body: JSON.stringify({
        name: "Unauthorized",
        protocol: "openai",
        baseUrl: "https://api.openai.com/v1",
        defaultModel: "gpt-4.1-mini",
      }),
    })
    assert.equal(viewerMut.status, 403)

    // 5. 产物 CSP 沙箱响应头校验（HTML 伪装产物强制转为 application/octet-stream + attachment + CSP sandbox）
    mockMgr.storeArtifact(
      "art_test_html_01",
      {
        filename: "untrusted.html",
        mimeType: "text/html",
        encoding: "utf8",
      },
      "<script>alert(document.cookie)</script>",
    )

    const viewerArtAttempt = await fetch(
      `${srv.url}/api/v1/ai/ai-main/artifacts/art_test_html_01/content`,
      { headers: viewerHeaders },
    )
    assert.equal(viewerArtAttempt.status, 403)

    const adminArtRes = await fetch(
      `${srv.url}/api/v1/ai/ai-main/artifacts/art_test_html_01/content`,
      { headers: adminHeaders },
    )
    assert.equal(adminArtRes.status, 200)
    assert.equal(adminArtRes.headers.get("content-security-policy"), "sandbox; default-src 'none'")
    assert.equal(adminArtRes.headers.get("x-content-type-options"), "nosniff")
    assert.equal(adminArtRes.headers.get("content-type"), "application/octet-stream")
    assert.ok(adminArtRes.headers.get("content-disposition")?.startsWith("attachment;"))

    // 6. WebSocket /api/v1/ws 实时订阅 subscribe_ai_trace -> 接收 ai_trace_batch 推送帧
    const wsUrl = `${srv.url.replace(/^http:/, "ws:")}/api/v1/ws`
    const ws = new WebSocket(wsUrl, {
      headers: {
        Authorization: "Bearer admin-secret-token-123456",
        Origin: srv.url,
      },
    })

    const traceBatchPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("WS ai_trace_batch timeout")), 4000)
      ws.on("message", raw => {
        const frame = JSON.parse(String(raw))
        if (frame.type === "hello") {
          ws.send(JSON.stringify({ op: "subscribe_ai_trace", projectKey: "App/ai-main" }))
          setTimeout(() => {
            mockMgr.emitTrace({
              id: "trc_live_1",
              ts: Date.now(),
              sessionId: "group:9001",
              scene: "group:9001",
              stage: "llm",
              summary: "实时链路帧端到端推送验证",
              durationMs: 128,
            })
          }, 80)
        } else if (frame.type === "ai_trace_batch" && frame.projectKey === "App/ai-main") {
          clearTimeout(timer)
          resolve(frame)
        }
      })
    })

    const batchFrame = await traceBatchPromise
    assert.equal(batchFrame.traces.length, 1)
    assert.equal(batchFrame.traces[0].summary, "实时链路帧端到端推送验证")
    ws.close()
  } finally {
    await srv.close()
    await mockMgr.close()
    fs.rmSync(wsRoot, { recursive: true, force: true })
  }
})
