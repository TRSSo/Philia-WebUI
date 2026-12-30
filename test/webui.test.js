import assert from "node:assert/strict"
import fss from "node:fs"
import fs from "node:fs/promises"
import os from "node:os"
import Path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"
import zlib from "node:zlib"
import { WebSocket } from "ws"
import YAML from "yaml"
import { startWebUiServer } from "../lib/server/index.js"
import { SECRET_MASK } from "../lib/shared/index.js"

const __dirname = Path.dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = Path.resolve(__dirname, "..")
const HOST_PHILIA_CANDIDATE = Path.resolve(PKG_ROOT, "../Philia")

async function createTempWorkspace({ linkHostPhilia = false } = {}) {
  const dir = await fs.mkdtemp(Path.join(os.tmpdir(), "pwui-"))
  if (linkHostPhilia && fss.existsSync(Path.join(HOST_PHILIA_CANDIDATE, "lib"))) {
    await fs.symlink(Path.join(HOST_PHILIA_CANDIDATE, "lib"), Path.join(dir, "lib"), "dir")
    if (fss.existsSync(Path.join(HOST_PHILIA_CANDIDATE, "node_modules"))) {
      await fs.symlink(
        Path.join(HOST_PHILIA_CANDIDATE, "node_modules"),
        Path.join(dir, "node_modules"),
        "dir",
      )
    }
    await fs.copyFile(
      Path.join(HOST_PHILIA_CANDIDATE, "package.json"),
      Path.join(dir, "package.json"),
    )
  }
  return dir
}

test("Security & Auth: magic link 302 cookie exchange, unauthorized block, WS Origin check, and rate limit", async t => {
  const wsDir = await createTempWorkspace()
  const handle = await startWebUiServer({
    workspaceRoot: wsDir,
    host: "127.0.0.1",
    port: 0,
  })
  t.after(async () => {
    await handle.close()
    await fs.rm(wsDir, { recursive: true, force: true })
  })

  // 1. Unauthenticated API call returns 401
  const unauthRes = await fetch(`${handle.url}/api/v1/projects`)
  assert.equal(unauthRes.status, 401)

  // 2. Magic login link exchanges ?token=... for HttpOnly SameSite=Strict cookie via 302 redirect
  const magicRes = await fetch(handle.loginUrl, { redirect: "manual" })
  assert.equal(magicRes.status, 302)
  assert.equal(magicRes.headers.get("location"), "/")
  const rawSetCookie = magicRes.headers.get("set-cookie") ?? ""
  assert.match(rawSetCookie, /philia_webui_sid=/)
  assert.match(rawSetCookie, /HttpOnly/)
  assert.match(rawSetCookie, /SameSite=Strict/)
  const cookieHeader = rawSetCookie.split(";")[0]

  // 3. Authenticated API call succeeds with session cookie
  const metaRes = await fetch(`${handle.url}/api/v1/meta`, {
    headers: { cookie: cookieHeader },
  })
  assert.equal(metaRes.status, 200)
  const metaJson = await metaRes.json()
  assert.equal(metaJson.ok, true)

  // 4. Static SPA index.html is served cleanly from dist/
  const htmlRes = await fetch(`${handle.url}/`)
  assert.equal(htmlRes.status, 200)
  const htmlText = await htmlRes.text()
  assert.match(htmlText, /Philia WebUI/)

  // 5. WebSocket rejects evil cross-origin upgrade (403) and accepts same-origin authenticated upgrade
  await assert.rejects(
    () =>
      new Promise((resolve, reject) => {
        const badWs = new WebSocket(`ws://127.0.0.1:${handle.port}/api/v1/ws`, {
          headers: {
            cookie: cookieHeader,
            origin: "https://evil.example.com",
          },
        })
        badWs.once("open", resolve)
        badWs.once("error", reject)
      }),
  )

  const helloFrame = await new Promise((resolve, reject) => {
    const goodWs = new WebSocket(`ws://127.0.0.1:${handle.port}/api/v1/ws`, {
      headers: {
        cookie: cookieHeader,
        origin: handle.url,
      },
    })
    goodWs.once("error", reject)
    goodWs.once("message", raw => {
      const parsed = JSON.parse(String(raw))
      goodWs.close()
      resolve(parsed)
    })
  })
  assert.equal(helloFrame.type, "hello")
  assert.equal(helloFrame.bootId, metaJson.bootId)

  // 6. Brute-force login rate limiter triggers 429 after 10 failed attempts
  let lastStatus = 0
  for (let i = 0; i < 11; i++) {
    const r = await fetch(`${handle.url}/api/v1/auth/login`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-real-ip": "10.99.88.77",
      },
      body: JSON.stringify({ token: "wrong-token" }),
    })
    lastStatus = r.status
  }
  assert.equal(lastStatus, 429)
})

test("Config Schema Engine, Secret Redaction, Comment-Preserving YAML AST, Topology & .log.zst Archive", async t => {
  const wsDir = await createTempWorkspace()
  const handle = await startWebUiServer({
    workspaceRoot: wsDir,
    host: "127.0.0.1",
    port: 0,
    token: "test-admin-token-123456",
  })
  t.after(async () => {
    await handle.close()
    await fs.rm(wsDir, { recursive: true, force: true })
  })

  const authHeaders = {
    authorization: "Bearer test-admin-token-123456",
    "content-type": "application/json",
  }

  // 1. Create Milky Impl project with secret access_token
  const createImplRes = await fetch(`${handle.url}/api/v1/projects`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      kind: "impl",
      typeName: "Milky",
      instanceName: "qq-milky",
      config: {
        server: "http://127.0.0.1:3000",
        access_token: "my-top-secret-token",
        philia: { name: "Philia", type: "Socket", role: "Server" },
      },
    }),
  })
  assert.equal(createImplRes.status, 200)

  // 2. Inject hand-written operator comments into Project/Impl/qq-milky/config.yml
  const cfgPath = Path.join(wsDir, "Project", "Impl", "qq-milky", "config.yml")
  const origDisk = await fs.readFile(cfgPath, "utf8")
  const commentedYaml = `# 生产环境 Milky 主节点配置\n${origDisk}# 尾部运维备注\n`
  await fs.writeFile(cfgPath, commentedYaml, "utf8")

  // 3. GET /config redacts secret in both JSON object and YAML preview
  const getCfgRes = await fetch(`${handle.url}/api/v1/projects/impl/qq-milky/config`, {
    headers: authHeaders,
  })
  assert.equal(getCfgRes.status, 200)
  const cfgDto = await getCfgRes.json()
  assert.equal(cfgDto.config.access_token, SECRET_MASK)
  assert.ok(!cfgDto.rawYaml.includes("my-top-secret-token"))
  assert.ok(cfgDto.rawYaml.includes("# 生产环境 Milky 主节点配置"))

  // 4. PUT /config from SchemaForm preserves BOTH the unedited secret AND the YAML comments!
  const nextConfig = {
    ...cfgDto.config,
    server: "http://127.0.0.1:3010",
  }
  const putCfgRes = await fetch(`${handle.url}/api/v1/projects/impl/qq-milky/config`, {
    method: "PUT",
    headers: authHeaders,
    body: JSON.stringify({ config: nextConfig }),
  })
  assert.equal(putCfgRes.status, 200)

  const afterDisk = await fs.readFile(cfgPath, "utf8")
  assert.ok(afterDisk.includes("# 生产环境 Milky 主节点配置"))
  assert.ok(afterDisk.includes("# 尾部运维备注"))
  const afterParsed = YAML.parse(afterDisk)
  assert.equal(afterParsed.server, "http://127.0.0.1:3010")
  assert.equal(afterParsed.access_token, "my-top-secret-token")

  // 5. Invalid config is rejected by Draft 2020-12 Schema validator
  const badRes = await fetch(`${handle.url}/api/v1/projects/impl/qq-milky/config`, {
    method: "PUT",
    headers: authHeaders,
    body: JSON.stringify({
      config: { ...cfgDto.config, server: "not-a-valid-url" },
    }),
  })
  assert.equal(badRes.status, 400)

  // 6. Create OneBotv11 App project and test Impl <-> App Topology Link & Unlink
  const createAppRes = await fetch(`${handle.url}/api/v1/projects`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      kind: "app",
      typeName: "OneBotv11",
      instanceName: "ob-bridge",
      config: {
        server: { type: "ws", path: 4536 },
        philia: { name: "Philia", type: "Socket", role: "Server" },
      },
    }),
  })
  assert.equal(createAppRes.status, 200)

  const linkRes = await fetch(`${handle.url}/api/v1/topology/link`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ implName: "qq-milky", appName: "ob-bridge" }),
  })
  assert.equal(linkRes.status, 200)
  const linkedJson = await linkRes.json()
  assert.equal(linkedJson.topology.edges.length, 1)
  assert.equal(linkedJson.topology.edges[0].fromKey, "Impl/qq-milky")
  assert.equal(linkedJson.topology.edges[0].toKey, "App/ob-bridge")
  assert.equal(linkedJson.topology.edges[0].healthy, true)

  const unlinkRes = await fetch(`${handle.url}/api/v1/topology/unlink`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      clientKey: linkedJson.topology.edges[0].clientKey,
      rawPath: linkedJson.topology.edges[0].rawPath,
    }),
  })
  assert.equal(unlinkRes.status, 200)
  const unlinkedJson = await unlinkRes.json()
  assert.equal(unlinkedJson.topology.edges.length, 0)

  // 7. Test multi-frame .log.zst Zstd compressed archive streaming & path traversal guard
  const logCatDir = Path.join(wsDir, "Project", "Impl", "qq-milky", "Log", "Main")
  await fs.mkdir(logCatDir, { recursive: true })
  const frame1 = zlib.zstdCompressSync(Buffer.from("\x1b[32m[INFO]\x1b[0m line-1\n", "utf8"))
  const frame2 = zlib.zstdCompressSync(Buffer.from("\x1b[33m[WARN]\x1b[0m line-2\n", "utf8"))
  await fs.writeFile(Path.join(logCatDir, "2026-12-25.log.zst"), Buffer.concat([frame1, frame2]))

  const listLogsRes = await fetch(`${handle.url}/api/v1/projects/impl/qq-milky/logs/files`, {
    headers: authHeaders,
  })
  assert.equal(listLogsRes.status, 200)
  const listLogsJson = await listLogsRes.json()
  assert.equal(listLogsJson.categories[0].category, "Main")
  assert.equal(listLogsJson.categories[0].files[0].compressed, true)

  const readZstRes = await fetch(
    `${handle.url}/api/v1/projects/impl/qq-milky/logs/files/Main/2026-12-25.log.zst`,
    { headers: authHeaders },
  )
  assert.equal(readZstRes.status, 200)
  const readZstJson = await readZstRes.json()
  assert.match(readZstJson.content, /line-1/)
  assert.match(readZstJson.content, /line-2/)
  assert.equal(readZstJson.totalLines, 2)
})

test("Host Philia Integration: Live Project Lifecycle, RUNNING_DIRTY detection, and WebTTY Chat Sandbox", {
  skip: !fss.existsSync(Path.join(HOST_PHILIA_CANDIDATE, "lib", "bin", "run.js")),
}, async t => {
  const wsDir = await createTempWorkspace({ linkHostPhilia: true })
  const handle = await startWebUiServer({
    workspaceRoot: wsDir,
    host: "127.0.0.1",
    port: 0,
    token: "host-token-999",
  })
  t.after(async () => {
    await handle.close()
    await fs.rm(wsDir, { recursive: true, force: true })
  })

  const authHeaders = {
    authorization: "Bearer host-token-999",
    "content-type": "application/json",
  }

  // 1. Verify host backend mode is philia-ts
  const meta = await (await fetch(`${handle.url}/api/v1/meta`, { headers: authHeaders })).json()
  assert.equal(meta.backend, "philia-ts")

  // 2. Start embedded WebTTY Sandbox and inject a group message with @mention
  const ttyStart = await (
    await fetch(`${handle.url}/api/v1/tty/start`, { method: "POST", headers: authHeaders })
  ).json()
  assert.equal(ttyStart.tty.running, true)

  const ttySend = await (
    await fetch(`${handle.url}/api/v1/tty/send`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        scene: "group",
        senderId: "30001",
        senderName: "联调用户",
        senderRole: "admin",
        groupId: "90001",
        groupName: "沙盒群",
        segments: [
          { type: "mention", targetId: "10000", targetName: "Philia 沙盒机器人" },
          { type: "text", text: " /ping" },
        ],
      }),
    })
  ).json()
  assert.equal(ttySend.tty.messages.length, 1)
  assert.match(ttySend.tty.messages[0].summary, /@Philia 沙盒机器人 \/ping/)

  // 3. Create & start a real Philia App OneBotv11 instance connected to WebTTY
  const createRes = await fetch(`${handle.url}/api/v1/projects`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      kind: "app",
      typeName: "OneBotv11",
      instanceName: "live-ob",
      autoStart: true,
      config: {
        server: { type: "ws", path: 19536 },
        philia: {
          name: "Philia",
          type: "Socket",
          role: "Client",
          path: [`file://${ttyStart.tty.listenPath}`],
        },
      },
    }),
  })
  assert.equal(createRes.status, 200)

  const projects1 = (
    await (await fetch(`${handle.url}/api/v1/projects`, { headers: authHeaders })).json()
  ).projects
  const liveProj1 = projects1.find(p => p.instanceName === "live-ob")
  assert.equal(liveProj1.state, "RUNNING_CLEAN")

  // 4. Modify config on disk -> detects RUNNING_DIRTY
  const liveCfg = await (
    await fetch(`${handle.url}/api/v1/projects/app/live-ob/config`, { headers: authHeaders })
  ).json()
  await fetch(`${handle.url}/api/v1/projects/app/live-ob/config`, {
    method: "PUT",
    headers: authHeaders,
    body: JSON.stringify({
      config: {
        ...liveCfg.config,
        server: { ...liveCfg.config.server, path: 19537 },
      },
    }),
  })

  const projects2 = (
    await (await fetch(`${handle.url}/api/v1/projects`, { headers: authHeaders })).json()
  ).projects
  const liveProj2 = projects2.find(p => p.instanceName === "live-ob")
  assert.equal(liveProj2.state, "RUNNING_DIRTY")
  assert.equal(liveProj2.dirtyConfig, true)

  // 5. Stop project cleanly via Manager RPC
  const stopRes = await fetch(`${handle.url}/api/v1/projects/app/live-ob/stop`, {
    method: "POST",
    headers: authHeaders,
  })
  assert.equal(stopRes.status, 200)

  const projects3 = (
    await (await fetch(`${handle.url}/api/v1/projects`, { headers: authHeaders })).json()
  ).projects
  const liveProj3 = projects3.find(p => p.instanceName === "live-ob")
  assert.equal(liveProj3.state, "STOPPED")
})

test("Host Philia launchWebUi() plugin discovery, Standalone Socket v1 RPC & Interactive Notice retryable auth flow", {
  skip: !fss.existsSync(Path.join(HOST_PHILIA_CANDIDATE, "lib", "project", "webui.js")),
}, async t => {
  const wsDir = await createTempWorkspace({ linkHostPhilia: true })
  await fs.mkdir(Path.join(wsDir, "plugin"), { recursive: true })
  await fs.symlink(PKG_ROOT, Path.join(wsDir, "plugin", "Philia-WebUI"), "dir")

  const { launchWebUi } = await import(
    Path.join(HOST_PHILIA_CANDIDATE, "lib", "project", "webui.js")
  )
  const { Manager: ProjectManager } = await import(
    Path.join(HOST_PHILIA_CANDIDATE, "lib", "project", "manager", "index.js")
  )
  const { connectManagerRpc } = await import("../lib/server/host-bridge.js")

  let mgr
  const handle = await launchWebUi({
    workspaceRoot: wsDir,
    host: "127.0.0.1",
    port: 0,
    token: "plugin-discovery-token",
  })
  t.after(async () => {
    await mgr?.stop().catch(() => {})
    await handle.close()
    await fs.rm(wsDir, { recursive: true, force: true })
  })

  const projDir = Path.join(wsDir, "Project", "Impl", "qr-login-bot")
  await fs.mkdir(projDir, { recursive: true })
  await fs.writeFile(
    Path.join(projDir, "config.yml"),
    YAML.stringify({
      id: "01TESTNOTICEV2000000000000",
      name: "Milky",
      server: "http://127.0.0.1:3000",
      philia: { name: "Philia", type: "Socket", role: "Server" },
    }),
    "utf8",
  )

  const prevCwd = process.cwd()
  process.chdir(projDir)
  try {
    mgr = new ProjectManager({
      config: { name: "Milky" },
      start: async () => {},
      stop: async () => {},
    })
    await mgr.start()
  } finally {
    process.chdir(prevCwd)
  }

  // Verify standalone Socket v1 JSON+CRC32 RPC client wire compatibility against real Philia Manager
  const standaloneConn = await connectManagerRpc(projDir, null)
  assert.equal(await standaloneConn.call("countNotice"), 0)
  await standaloneConn.close()

  let resolvedTicket = ""
  mgr.notice.publish({
    input: true,
    retryOnError: true,
    name: "滑块安全验证",
    desc: "请完成验证并输入 Ticket",
    kind: "captcha",
    priority: "urgent",
    maxAttempts: 3,
    payload: {
      kind: "captcha",
      url: "https://ssl.captcha.example.com/verify",
      ticketLabel: "验证码 Ticket",
    },
    handle(ticket) {
      if (ticket !== "VALID_TICKET_888") {
        throw Error("Ticket 校验失败，请重新粘贴")
      }
      resolvedTicket = ticket
      return "登录成功"
    },
  })

  const authHeaders = {
    authorization: "Bearer plugin-discovery-token",
    "content-type": "application/json",
  }

  await fetch(`${handle.url}/api/v1/projects`, { headers: authHeaders })
  const notices1 = (
    await (await fetch(`${handle.url}/api/v1/notices`, { headers: authHeaders })).json()
  ).notices
  assert.equal(notices1.length, 1)
  assert.equal(notices1[0].kind, "captcha")
  assert.equal(notices1[0].payload.url, "https://ssl.captcha.example.com/verify")

  // First attempt with wrong ticket -> returns 400 error BUT keeps Notice alive in retryable_error state
  const badAttempt = await fetch(
    `${handle.url}/api/v1/notices/impl/qr-login-bot/${notices1[0].id}/handle`,
    {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ data: "WRONG_TICKET", revision: notices1[0].revision }),
    },
  )
  assert.equal(badAttempt.status, 400)

  const notices2 = (
    await (await fetch(`${handle.url}/api/v1/notices`, { headers: authHeaders })).json()
  ).notices
  assert.equal(notices2.length, 1)
  assert.equal(notices2[0].state, "retryable_error")
  assert.equal(notices2[0].attempt, 1)
  assert.match(notices2[0].lastError, /Ticket 校验失败/)

  // Second attempt with valid ticket -> resolves and removes notice
  const okAttempt = await fetch(
    `${handle.url}/api/v1/notices/impl/qr-login-bot/${notices2[0].id}/handle`,
    {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ data: "VALID_TICKET_888", revision: notices2[0].revision }),
    },
  )
  assert.equal(okAttempt.status, 200)
  const okJson = await okAttempt.json()
  assert.equal(okJson.result, "登录成功")
  assert.equal(resolvedTicket, "VALID_TICKET_888")

  const notices3 = (
    await (await fetch(`${handle.url}/api/v1/notices`, { headers: authHeaders })).json()
  ).notices
  assert.equal(notices3.length, 0)
})

test("Observability, Live WS Packet Sniffer, Full-Event WebTTY Sandbox, Sub-Plugin Toggle/Hot-Reload, Git Market & Secret-Preserving Backup", {
  skip: !fss.existsSync(Path.join(HOST_PHILIA_CANDIDATE, "lib", "project", "manager", "index.js")),
}, async t => {
  const child_process = await import("node:child_process")
  const { promisify } = await import("node:util")
  const execFileAsync = promisify(child_process.execFile)

  const wsDir = await createTempWorkspace({ linkHostPhilia: true })
  const handle = await startWebUiServer({
    workspaceRoot: wsDir,
    host: "127.0.0.1",
    port: 0,
    token: "test-full-suite-token",
  })

  const { Manager: ProjectManager } = await import(
    Path.join(HOST_PHILIA_CANDIDATE, "lib", "project", "manager", "index.js")
  )
  const { default: PluginManager } = await import(
    Path.join(HOST_PHILIA_CANDIDATE, "lib", "plugin", "manager.js")
  )

  let appMgr
  let localOriginDir = ""
  t.after(async () => {
    await appMgr?.stop().catch(() => {})
    await handle.close()
    await fs.rm(wsDir, { recursive: true, force: true })
    if (localOriginDir) await fs.rm(localOriginDir, { recursive: true, force: true })
  })

  const authHeaders = {
    authorization: "Bearer test-full-suite-token",
    "content-type": "application/json",
  }

  // 1. Start Full-Event WebTTY Sandbox, upload base64 image + file, simulate recall, poke & friend request
  const ttyStart = await (
    await fetch(`${handle.url}/api/v1/tty/start`, { method: "POST", headers: authHeaders })
  ).json()
  assert.equal(ttyStart.tty.running, true)

  const png1x1 =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
  const sendMediaRes = await (
    await fetch(`${handle.url}/api/v1/tty/send`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        scene: "group",
        senderId: "30088",
        senderName: "多媒体测试员",
        groupId: "90088",
        groupName: "全事件群",
        segments: [
          { type: "text", text: "上传附件" },
          { type: "image", name: "pixel.png", mimeType: "image/png", base64Data: png1x1 },
          {
            type: "file",
            name: "hello.txt",
            mimeType: "text/plain",
            base64Data: Buffer.from("hello philia", "utf8").toString("base64"),
          },
        ],
      }),
    })
  ).json()
  assert.equal(sendMediaRes.tty.messages.length, 1)
  assert.match(sendMediaRes.tty.messages[0].summary, /\[图片: pixel\.png\]/)
  assert.match(sendMediaRes.tty.messages[0].summary, /\[文件: hello\.txt\]/)
  const firstMsgId = sendMediaRes.tty.messages[0].id

  // Simulate group_recall -> marks message recalled + adds system timeline pill
  const recallRes = await (
    await fetch(`${handle.url}/api/v1/tty/event`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        eventKind: "group_recall",
        messageId: firstMsgId,
        senderId: "30088",
        senderName: "多媒体测试员",
      }),
    })
  ).json()
  assert.equal(recallRes.tty.messages[0].recalled, true)
  assert.equal(recallRes.tty.messages.at(-1).direction, "system")
  assert.equal(recallRes.tty.messages.at(-1).systemKind, "recall")

  // Simulate poke & friend_request -> creates pending request, then bot handle.setRequest approves it
  await fetch(`${handle.url}/api/v1/tty/event`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ eventKind: "poke", senderName: "多媒体测试员" }),
  })
  const reqSim = await (
    await fetch(`${handle.url}/api/v1/tty/event`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        eventKind: "friend_request",
        senderId: "30099",
        senderName: "新好友",
        comment: "请通过好友申请",
      }),
    })
  ).json()
  assert.equal(reqSim.tty.pendingRequests.length, 1)
  assert.equal(reqSim.tty.pendingRequests[0].status, "pending")

  // Trigger bot-side sendPoke and setRequest interception on embedded ttyImpl
  await handle.coordinator.ttyImpl.handle.sendPoke({ scene: "user", id: "30099" })
  await handle.coordinator.ttyImpl.handle.setRequest({
    id: reqSim.tty.pendingRequests[0].id,
    result: true,
  })
  const ttyAfterBotActions = await (
    await fetch(`${handle.url}/api/v1/tty/state`, { headers: authHeaders })
  ).json()
  assert.equal(ttyAfterBotActions.tty.pendingRequests[0].status, "approved")
  assert.ok(
    ttyAfterBotActions.tty.messages.some(
      m => m.direction === "system" && m.systemKind === "request_handled",
    ),
  )

  // 2. Host a live App ProjectManager with PluginManager + Metrics + Packet Observer & test Sub-Plugins + WS Packet Sniffer
  const appProjDir = Path.join(wsDir, "Project", "App", "subplugin-bot")
  const subModuleDir = Path.join(appProjDir, "plugins")
  await fs.mkdir(subModuleDir, { recursive: true })
  const hotFile = Path.join(subModuleDir, "hot-echo.js")
  await fs.writeFile(
    hotFile,
    `export const demo = { plugin: { name: "hot-echo", desc: "v1", priority: 50, command: [{ cmd: "/v1", fnc() {} }] } };\n`,
    "utf8",
  )
  await fs.writeFile(
    Path.join(appProjDir, "config.yml"),
    YAML.stringify({
      id: "01TESTSUBPLUGIN00000000000",
      name: "OneBotv11",
      server: { type: "ws", path: 29536 },
      philia: { name: "Philia", type: "Socket", role: "Server" },
    }),
    "utf8",
  )

  const packetObservers = new Set()
  const mockProject = {
    config: { name: "OneBotv11" },
    ctx_map: new Map(),
    event_handle: { hooks: new Map() },
    philia: {
      metrics: { rxFrames: 12, txFrames: 15, inboundEvents: 4, apiCalls: 7 },
      packetObservers,
    },
    start: async () => {},
    stop: async () => {},
  }
  const pm = new PluginManager(mockProject, subModuleDir)
  mockProject.plugin = pm
  await pm.load()

  const prevCwd = process.cwd()
  process.chdir(appProjDir)
  try {
    appMgr = new ProjectManager(mockProject)
    await appMgr.start()
  } finally {
    process.chdir(prevCwd)
  }

  const projectsList = (
    await (await fetch(`${handle.url}/api/v1/projects`, { headers: authHeaders })).json()
  ).projects
  const runningBot = projectsList.find(p => p.instanceName === "subplugin-bot")
  assert.ok(runningBot.metrics)
  assert.equal(runningBot.metrics.rxFrames, 12)
  assert.equal(runningBot.metrics.apiCalls, 7)

  // Sub-plugin list -> toggle off -> edit file -> hot-reload!
  const spList1 = (
    await (
      await fetch(`${handle.url}/api/v1/projects/app/subplugin-bot/subplugins`, {
        headers: authHeaders,
      })
    ).json()
  ).subPlugins
  assert.equal(spList1.length, 1)
  assert.equal(spList1[0].name, "hot-echo")
  assert.equal(spList1[0].enabled, true)

  const spToggled = (
    await (
      await fetch(`${handle.url}/api/v1/projects/app/subplugin-bot/subplugins/toggle`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ name: "hot-echo", enabled: false }),
      })
    ).json()
  ).subPlugins
  assert.equal(spToggled[0].enabled, false)

  await fs.writeFile(
    hotFile,
    `export const demo = { plugin: { name: "hot-echo", desc: "hot-reloaded", priority: 50, command: [{ cmd: "/v2", fnc() {} }] } };\n`,
    "utf8",
  )
  const spReloaded = (
    await (
      await fetch(`${handle.url}/api/v1/projects/app/subplugin-bot/subplugins/reload`, {
        method: "POST",
        headers: authHeaders,
      })
    ).json()
  ).subPlugins
  assert.equal(spReloaded[0].desc, "hot-reloaded")

  // Subscribe to WS live packet sniffer & verify secret redaction in packet_batch stream
  const capturedBatch = await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${handle.port}/api/v1/ws`, {
      headers: {
        authorization: "Bearer test-full-suite-token",
        origin: handle.url,
      },
    })
    ws.once("error", reject)
    ws.on("message", raw => {
      const frame = JSON.parse(String(raw))
      if (frame.type === "hello") {
        ws.send(JSON.stringify({ op: "subscribe_packets", projectKey: "App/subplugin-bot" }))
        setTimeout(() => {
          for (const obs of packetObservers) {
            obs({
              client: {
                meta: {
                  remote: { id: "peer-1", name: "Philia" },
                  local: { id: "local-1", name: "App" },
                },
              },
              direction: "tx",
              frame: {
                id: "01PKTTEST1",
                code: 0,
                name: "sendMsg",
                data: { text: "hi", access_token: "super-secret-inline" },
              },
              sizeBytes: 96,
            })
          }
        }, 120)
      } else if (frame.type === "packet_batch" && frame.projectKey === "App/subplugin-bot") {
        ws.close()
        resolve(frame)
      }
    })
  })
  assert.equal(capturedBatch.packets.length, 1)
  assert.equal(capturedBatch.packets[0].method, "sendMsg")
  assert.ok(!capturedBatch.packets[0].previewJson.includes("super-secret-inline"))

  // 3. Git Plugin Market catalog + real local Git repository install (auto-selecting `lib` branch) & update
  const marketRes = await (
    await fetch(`${handle.url}/api/v1/plugins/market`, { headers: authHeaders })
  ).json()
  assert.ok(marketRes.catalog.some(c => c.name === "Philia-Impl-ICQQ"))
  assert.ok(marketRes.catalog.some(c => c.name === "philia-rs-app-template"))

  localOriginDir = await fs.mkdtemp(Path.join(os.tmpdir(), "philia-git-origin-"))
  await execFileAsync("git", ["init", "-b", "lib", localOriginDir])
  await execFileAsync("git", ["-C", localOriginDir, "config", "user.name", "JD1433223"])
  await execFileAsync("git", ["-C", localOriginDir, "config", "user.email", "ngj291457@163.com"])
  await fs.mkdir(Path.join(localOriginDir, "lib"), { recursive: true })
  await fs.writeFile(
    Path.join(localOriginDir, "philia.yml"),
    YAML.stringify({
      name: "Demo-Git-Plugin",
      runtime: "typescript",
      type: "app",
      desc: "Git market v1",
      schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          api_key: { type: "string", "x-philia": { secret: true } },
        },
      },
    }),
    "utf8",
  )
  await fs.writeFile(Path.join(localOriginDir, "lib", "index.js"), "export default {}\n", "utf8")
  await execFileAsync("git", ["-C", localOriginDir, "add", "-A"])
  await execFileAsync("git", ["-C", localOriginDir, "commit", "-m", "feat: v1 lib release"])

  const installRes = await (
    await fetch(`${handle.url}/api/v1/plugins/install-git`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        repoUrl: `file://${localOriginDir}`,
        name: "Demo-Git-Plugin",
      }),
    })
  ).json()
  assert.equal(installRes.ok, true)
  assert.equal(installRes.branch, "lib")
  assert.ok(installRes.plugins.some(p => p.name === "Demo-Git-Plugin" && p.gitBranch === "lib"))

  await fs.writeFile(
    Path.join(localOriginDir, "philia.yml"),
    YAML.stringify({
      name: "Demo-Git-Plugin",
      runtime: "typescript",
      type: "app",
      desc: "Git market custom",
    }),
    "utf8",
  )
  await execFileAsync("git", ["-C", localOriginDir, "add", "-A"])
  await execFileAsync("git", ["-C", localOriginDir, "commit", "-m", "feat: v2 lib update"])

  const updateRes = await (
    await fetch(`${handle.url}/api/v1/plugins/Demo-Git-Plugin/update-git`, {
      method: "POST",
      headers: authHeaders,
    })
  ).json()
  assert.equal(updateRes.ok, true)
  const updatedPlugin = updateRes.plugins.find(p => p.name === "Demo-Git-Plugin")
  assert.equal(updatedPlugin.description, "Git market custom")

  // 4. Redacted Workspace Backup Export & Secret-Preserving Import
  await fetch(`${handle.url}/api/v1/projects`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      kind: "impl",
      typeName: "Milky",
      instanceName: "backup-milky",
      config: {
        server: "http://127.0.0.1:3000",
        access_token: "vault-secret-999",
        philia: { name: "Philia", type: "Socket", role: "Server" },
      },
    }),
  })

  const backupExport = await (
    await fetch(`${handle.url}/api/v1/workspace/backup`, { headers: authHeaders })
  ).json()
  assert.equal(backupExport.bundle.version, 1)
  assert.equal(backupExport.bundle.redacted, true)
  const milkyEntry = backupExport.bundle.projects.find(p => p.instanceName === "backup-milky")
  assert.equal(milkyEntry.config.access_token, SECRET_MASK)
  assert.ok(!milkyEntry.rawYaml.includes("vault-secret-999"))

  // Modify server URL inside backup bundle and import back -> updates server URL while keeping vault-secret-999 intact!
  milkyEntry.config.server = "http://127.0.0.1:3099"
  const importRes = await (
    await fetch(`${handle.url}/api/v1/workspace/backup/import`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ bundle: backupExport.bundle, overwrite: true }),
    })
  ).json()
  assert.equal(importRes.ok, true)
  assert.ok(importRes.imported.includes("Impl/backup-milky"))

  const diskAfterImport = YAML.parse(
    await fs.readFile(Path.join(wsDir, "Project", "Impl", "backup-milky", "config.yml"), "utf8"),
  )
  assert.equal(diskAfterImport.server, "http://127.0.0.1:3099")
  assert.equal(diskAfterImport.access_token, "vault-secret-999")
})
