import assert from "node:assert/strict"
import fss from "node:fs"
import fs from "node:fs/promises"
import net from "node:net"
import os from "node:os"
import Path from "node:path"
import test from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import YAML from "yaml"
import { Project as WebUiPluginProject } from "../lib/app.js"
import { computeOverlongUdsCandidates } from "../lib/server/host-bridge.js"
import { startWebUiServer } from "../lib/server/index.js"

const __dirname = Path.dirname(fileURLToPath(import.meta.url))
const PKG_ROOT = Path.resolve(__dirname, "..")
const HOST_PHILIA_CANDIDATE = Path.resolve(PKG_ROOT, "../Philia")
const HAS_HOST_PHILIA = fss.existsSync(Path.join(HOST_PHILIA_CANDIDATE, "lib"))

async function createLinkedWorkspace(prefix = "philia-webui-v3-") {
  const wsDir = await fs.mkdtemp(Path.join(os.tmpdir(), prefix))
  if (HAS_HOST_PHILIA) {
    for (const item of ["lib", "node_modules", "package.json"]) {
      const src = Path.join(HOST_PHILIA_CANDIDATE, item)
      if (fss.existsSync(src)) {
        await fs.symlink(src, Path.join(wsDir, item), item === "package.json" ? "file" : "dir")
      }
    }
  }
  await fs.mkdir(Path.join(wsDir, "plugin"), { recursive: true })
  await fs.symlink(PKG_ROOT, Path.join(wsDir, "plugin", "Philia-WebUI"), "dir")
  return wsDir
}

async function loginClient(handle) {
  const loginRes = await fetch(`${handle.url}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: handle.token }),
  })
  assert.equal(loginRes.status, 200)
  const setCookie = loginRes.headers.get("set-cookie")
  assert.ok(setCookie)
  const cookie = setCookie.split(";")[0]
  const reqJson = async (path, init = {}) => {
    const res = await fetch(`${handle.url}${path}`, {
      ...init,
      headers: {
        Cookie: cookie,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    })
    const data = await res.json()
    return { status: res.status, data }
  }
  return { cookie, reqJson }
}

test("Philia-WebUI app.ts Project supports TUI createConfig(), instance config.yml persistence, and self-stop guard", async () => {
  const wsDir = await createLinkedWorkspace("philia-webui-tui-proj-")
  const instDir = Path.join(wsDir, "Project", "App", "webui-service")
  await fs.mkdir(instDir, { recursive: true })

  // 1. Verify TUI non-interactive createConfig() produces clean schema config without broken philia stub
  const generatedCfg = await WebUiPluginProject.createConfig("Philia-WebUI", {
    nonInteractive: true,
  })
  assert.equal(generatedCfg.name, "Philia-WebUI")
  assert.equal(generatedCfg.plugin, "Philia-WebUI")
  assert.equal(generatedCfg.host, "127.0.0.1")
  assert.equal(generatedCfg.port, 2530)
  assert.equal(generatedCfg.philia, undefined)

  // Bind ephemeral port 0 and write instance config.yml
  const diskInit = { ...generatedCfg, port: 0 }
  await fs.writeFile(Path.join(instDir, "config.yml"), YAML.stringify(diskInit))

  const prevCwd = process.cwd()
  const proj = new WebUiPluginProject(diskInit)
  try {
    process.chdir(instDir)
    await proj.start()
    assert.ok(proj.handle, "managed Project.start() should start WebUI server")
    assert.ok(proj.handle.port > 0)

    // Verify AuthController persisted generated access_token directly into instance config.yml (preserving id/name/plugin)
    const savedCfg = YAML.parse(await fs.readFile(Path.join(instDir, "config.yml"), "utf8"))
    assert.equal(savedCfg.id, generatedCfg.id)
    assert.equal(savedCfg.plugin, "Philia-WebUI")
    assert.equal(savedCfg.access_token, proj.handle.token)
    assert.equal(
      fss.existsSync(Path.join(wsDir, "Project", "WebUI", "config.yml")),
      false,
      "managed project mode must not split-brain into Project/WebUI/config.yml",
    )

    const { reqJson } = await loginClient(proj.handle)

    // Verify self-hosted project is marked isSelf=true, excluded from Topology warnings, and blocks self-stop
    const { data: listData } = await reqJson("/api/v1/projects")
    const selfSummary = listData.projects.find(p => p.instanceName === "webui-service")
    assert.ok(selfSummary)
    assert.equal(selfSummary.isSelf, true)

    const { status: stopStatus, data: stopData } = await reqJson(
      "/api/v1/projects/app/webui-service/stop",
      { method: "POST" },
    )
    assert.equal(stopStatus, 400)
    assert.match(stopData.error, /承载本次 WebUI/)

    // Creating another Philia-WebUI config via REST API also omits dummy philia stub
    const { status: createSt, data: createData } = await reqJson("/api/v1/projects", {
      method: "POST",
      body: JSON.stringify({
        kind: "app",
        typeName: "Philia-WebUI",
        instanceName: "webui-second",
        config: { host: "127.0.0.1", port: 2539 },
      }),
    })
    assert.equal(createSt, 200, JSON.stringify(createData))
    const secondRaw = YAML.parse(
      await fs.readFile(Path.join(wsDir, "Project", "App", "webui-second", "config.yml"), "utf8"),
    )
    assert.equal(secondRaw.philia, undefined)
    assert.equal(secondRaw.port, 2539)

    const { data: topoData } = await reqJson("/api/v1/topology")
    assert.equal(
      topoData.topology.appNodes.some(n => n.instanceName === "webui-service"),
      false,
      "non-RPC service plugin Philia-WebUI should not pollute RPC topology nodes",
    )
    assert.deepEqual(topoData.topology.warnings, [])
  } finally {
    process.chdir(prevCwd)
    await proj.stop()
    await fs.rm(wsDir, { recursive: true, force: true })
  }
})

test("WebTTY Client Mode connects directly to existing Socket & WebSocket Server configs and renders live in Topology Graph", {
  skip: !HAS_HOST_PHILIA ? "Host Philia lib not found at ../Philia" : false,
}, async () => {
  const wsDir = await createLinkedWorkspace("philia-webui-tty-client-")
  const handle = await startWebUiServer({
    workspaceRoot: wsDir,
    host: "127.0.0.1",
    port: 0,
    token: "tty-client-test-token-12345",
  })

  // Dynamically import host Philia Socket/WebSocket/Protocol modules to spin up a real App Server
  const PhiliaMod = await import(
    pathToFileURL(Path.join(HOST_PHILIA_CANDIDATE, "lib/project/project/philia.js")).href
  )
  const ProtocolMod = await import(
    pathToFileURL(Path.join(HOST_PHILIA_CANDIDATE, "lib/protocol/common/index.js")).href
  )

  let appServerPhilia = null
  let wsServerPhilia = null

  try {
    const { reqJson } = await loginClient(handle)

    // 1. Create an existing App Server config (`Project/App/echo-srv/config.yml`) with custom philia.name!
    const appSrvDir = Path.join(wsDir, "Project", "App", "echo-srv")
    await fs.mkdir(appSrvDir, { recursive: true })
    const appSrvCfg = {
      id: "01J00000000000000000000101",
      name: "OneBotv11",
      server: { type: "ws", path: 39120 },
      philia: {
        name: "CustomBotRpc",
        type: "Socket",
        role: "Server",
      },
    }
    await fs.writeFile(Path.join(appSrvDir, "config.yml"), YAML.stringify(appSrvCfg))
    await reqJson("/api/v1/projects")

    // 2. Verify `/api/v1/tty/targets` discovers `App/echo-srv` and recommends `Client` role!
    const { status: tgtSt, data: tgtData } = await reqJson("/api/v1/tty/targets")
    assert.equal(tgtSt, 200)
    const echoTarget = tgtData.targets.find(t => t.key === "App/echo-srv")
    assert.ok(echoTarget, "listTtyTargets should include App/echo-srv")
    assert.equal(echoTarget.rpcRole, "Server")
    assert.equal(echoTarget.suggestedTtyRole, "Client")
    assert.ok(echoTarget.endpoint.endsWith("/Project/App/echo-srv/CustomBotRpc"))

    // 3. Before starting `App/echo-srv`, connect WebTTY as Client -> connectedClients MUST be 0 (not 1!)
    const { data: preStartTty } = await reqJson("/api/v1/tty/start", {
      method: "POST",
      body: JSON.stringify({ targetKey: "App/echo-srv" }),
    })
    assert.equal(preStartTty.tty.running, true)
    assert.equal(preStartTty.tty.role, "Client")
    assert.equal(preStartTty.tty.targetKey, "App/echo-srv")
    assert.equal(
      preStartTty.tty.connectedClients,
      0,
      "stopped target must report 0 open clients, not Set size 1",
    )
    assert.equal(preStartTty.tty.connectionStatus, "connecting")

    // Sending while target is stopped returns a clear 400 error instead of spawning a standalone Server
    const { status: sendWhileStoppedSt, data: sendWhileStoppedData } = await reqJson(
      "/api/v1/tty/send",
      {
        method: "POST",
        body: JSON.stringify({
          scene: "group",
          segments: [{ type: "text", text: "/ping" }],
        }),
      },
    )
    assert.equal(sendWhileStoppedSt, 400)
    assert.match(sendWhileStoppedData.error, /尚未连上目标服务端/)

    // 4. Start a real Philia Socket Server at `Project/App/echo-srv/CustomBotRpc` that subscribes via receiveEvent & echoes back!
    const receivedEvents = []
    let activeImplClient = null
    const appHandles = {
      event: async ev => {
        receivedEvents.push(ev)
        if (activeImplClient && ev.summary?.includes("/echo")) {
          const api = ProtocolMod.createAPI(activeImplClient)
          await api.sendMsg({
            scene: ev.scene,
            id: ev.group?.id ?? ev.user.id,
            data: [{ type: "text", data: `EchoReply:${ev.summary.trim()}` }],
          })
        }
      },
    }
    appServerPhilia = new PhiliaMod.Project(
      {
        name: "CustomBotRpc",
        type: "Socket",
        role: "Server",
        path: Path.join(appSrvDir, "CustomBotRpc"),
        opts: {
          meta: { id: "echo-srv-peer", name: "EchoAppServer" },
          connected_fn: async client => {
            activeImplClient = client
            const api = ProtocolMod.createAPI(client)
            await api.receiveEvent({ event: [{ type: "message", handle: "event" }] })
          },
        },
      },
      appHandles,
    )
    await appServerPhilia.start()

    // Re-trigger startTty with targetKey to connect immediately without waiting 5s backoff
    const { data: liveTty } = await reqJson("/api/v1/tty/start", {
      method: "POST",
      body: JSON.stringify({ targetKey: "App/echo-srv" }),
    })
    // Wait briefly for async handshake + receiveEvent registration
    for (let i = 0; i < 25; i++) {
      if (receivedEvents.length > 0 || activeImplClient) break
      await new Promise(r => setTimeout(r, 40))
    }
    await new Promise(r => setTimeout(r, 60))

    const { data: stateAfterConn } = await reqJson("/api/v1/tty/state")
    assert.equal(stateAfterConn.tty.connectedClients, 1)
    assert.equal(stateAfterConn.tty.connectionStatus, "connected")
    assert.equal(stateAfterConn.tty.peers[0].open, true)
    assert.ok(stateAfterConn.tty.peers[0].name.length > 0)
    assert.ok(liveTty.tty.running)

    // 5. Verify Topology Graph shows `TTY/WebTTY` connected to `App/echo-srv` with ZERO warnings!
    const { data: topo1 } = await reqJson("/api/v1/topology")
    assert.deepEqual(topo1.topology.warnings, [])
    const ttyNode = topo1.topology.implNodes.find(n => n.key === "TTY/WebTTY")
    assert.ok(ttyNode, "Topology implNodes must include virtual TTY/WebTTY node")
    const ttyEdge = topo1.topology.edges.find(
      e => e.clientKey === "TTY/WebTTY" && e.toKey === "App/echo-srv",
    )
    assert.ok(ttyEdge, "Topology edges must include TTY/WebTTY -> App/echo-srv")
    assert.equal(ttyEdge.healthy, true)

    // 6. Send a message from WebTTY Client -> EchoAppServer receives event & calls back sendMsg!
    const { status: sendOkSt, data: afterSend } = await reqJson("/api/v1/tty/send", {
      method: "POST",
      body: JSON.stringify({
        scene: "group",
        groupId: "90001",
        groupName: "直连联调群",
        segments: [{ type: "text", text: "/echo hello-client-mode" }],
      }),
    })
    assert.equal(sendOkSt, 200)
    for (let i = 0; i < 20; i++) {
      const cur = (await reqJson("/api/v1/tty/state")).data.tty
      if (cur.messages.some(m => m.direction === "outbound")) break
      await new Promise(r => setTimeout(r, 40))
    }
    const finalTty = (await reqJson("/api/v1/tty/state")).data.tty
    assert.ok(
      finalTty.messages.some(
        m => m.direction === "outbound" && m.summary.includes("EchoReply:/echo hello-client-mode"),
      ),
      `Expected outbound EchoReply bubble, got: ${JSON.stringify(finalTty.messages)}`,
    )
    assert.ok(afterSend.tty.messages.length >= 1)

    // 7. Test clear messages endpoint
    const { data: cleared } = await reqJson("/api/v1/tty/clear", { method: "POST" })
    assert.equal(cleared.tty.messages.length, 0)

    // 8. Switch WebTTY Client to a live WebSocket Server!
    const wsBoundPort = await new Promise((resolve, reject) => {
      const probe = net.createServer()
      probe.once("error", reject)
      probe.listen(0, "127.0.0.1", () => {
        const addr = probe.address()
        const port = typeof addr === "object" && addr ? addr.port : 39588
        probe.close(() => resolve(port))
      })
    })
    wsServerPhilia = new PhiliaMod.Project(
      {
        name: "WsBotRpc",
        type: "WebSocket",
        role: "Server",
        path: wsBoundPort,
        opts: { meta: { id: "ws-srv-peer", name: "WsAppServer" } },
      },
      {},
    )
    await wsServerPhilia.start()
    assert.ok(wsBoundPort > 0)

    const { status: wsSwitchSt } = await reqJson("/api/v1/tty/start", {
      method: "POST",
      body: JSON.stringify({
        role: "Client",
        type: "WebSocket",
        path: `ws://localhost:${wsBoundPort}/?token=demo`,
      }),
    })
    assert.equal(wsSwitchSt, 200)
    for (let i = 0; i < 20; i++) {
      const cur = (await reqJson("/api/v1/tty/state")).data.tty
      if (cur.connectedClients === 1) break
      await new Promise(r => setTimeout(r, 40))
    }
    const wsTty = (await reqJson("/api/v1/tty/state")).data.tty
    assert.equal(wsTty.transport, "WebSocket")
    assert.equal(wsTty.role, "Client")
    assert.equal(wsTty.connectedClients, 1)
    assert.equal(wsTty.peers[0].open, true)
    assert.ok(wsTty.peers[0].name.length > 0)
  } finally {
    await wsServerPhilia?.stop?.().catch(() => {})
    await appServerPhilia?.stop?.().catch(() => {})
    await handle.close()
    await fs.rm(wsDir, { recursive: true, force: true })
  }
})

test("Topology endpoint normalizer resolves custom philia.name, relative ../ paths, abstract \0, overlong /tmp/philia-ipc-*.sock, TCP, WS host:port, and WebTTY Server without false warnings", async () => {
  const wsDir = await createLinkedWorkspace("philia-webui-topo-norm-")
  const handle = await startWebUiServer({
    workspaceRoot: wsDir,
    host: "127.0.0.1",
    port: 0,
    token: "topo-norm-test-token-12345",
  })

  try {
    const { reqJson } = await loginClient(handle)

    // 1. Impl/custom-sock: Socket Server with custom `philia.name: CustomAdapter` and omitted `path`
    const impl1Dir = Path.join(wsDir, "Project", "Impl", "custom-sock")
    await fs.mkdir(impl1Dir, { recursive: true })
    await fs.writeFile(
      Path.join(impl1Dir, "config.yml"),
      YAML.stringify({
        id: "01J00000000000000000000201",
        name: "Milky",
        server: "http://127.0.0.1:3000",
        philia: { name: "CustomAdapter", type: "Socket", role: "Server" },
      }),
    )

    // 2. Impl/overlong-rs: Socket Server matched via hashed `/tmp/philia-ipc-<sha256_24>.sock`
    const impl2Dir = Path.join(wsDir, "Project", "Impl", "overlong-rs")
    await fs.mkdir(impl2Dir, { recursive: true })
    await fs.writeFile(
      Path.join(impl2Dir, "config.yml"),
      YAML.stringify({
        id: "01J00000000000000000000202",
        name: "Milky",
        server: "http://127.0.0.1:3001",
        philia: { name: "Philia", type: "Socket", role: "Server" },
      }),
    )
    const hashedOverlong = computeOverlongUdsCandidates(Path.join(impl2Dir, "Philia"))[0]

    // 3. Impl/ws-hostport: philia-rs style `"0.0.0.0:2588"` WebSocket Server
    const impl3Dir = Path.join(wsDir, "Project", "Impl", "ws-hostport")
    await fs.mkdir(impl3Dir, { recursive: true })
    await fs.writeFile(
      Path.join(impl3Dir, "config.yml"),
      YAML.stringify({
        id: "01J00000000000000000000203",
        name: "OneBotv11",
        server: { type: "ws-reverse", path: 3002 },
        philia: { name: "Philia", type: "WebSocket", role: "Server", path: "0.0.0.0:2588" },
      }),
    )

    // 4. App/multi-client connecting via:
    //    - relative `../../Impl/custom-sock/CustomAdapter`
    //    - hashed overlong `unix://${hashedOverlong}`
    //    - WebTTY server path `file://${wsDir}/Project/TTY/Philia`
    const app1Dir = Path.join(wsDir, "Project", "App", "multi-client")
    await fs.mkdir(app1Dir, { recursive: true })
    await fs.writeFile(
      Path.join(app1Dir, "config.yml"),
      YAML.stringify({
        id: "01J00000000000000000000204",
        name: "OneBotv11",
        server: { type: "ws", path: 3003 },
        philia: {
          name: "Philia",
          type: "Socket",
          role: "Client",
          path: [
            "../../Impl/custom-sock/CustomAdapter",
            `unix://${hashedOverlong}`,
            `file://${Path.join(wsDir, "Project", "TTY", "Philia")}`,
          ],
        },
      }),
    )

    // 5. App/ws-client connecting via `ws://localhost:2588/?access_token=xyz`
    const app2Dir = Path.join(wsDir, "Project", "App", "ws-client")
    await fs.mkdir(app2Dir, { recursive: true })
    await fs.writeFile(
      Path.join(app2Dir, "config.yml"),
      YAML.stringify({
        id: "01J00000000000000000000205",
        name: "OneBotv11",
        server: { type: "ws", path: 3004 },
        philia: {
          name: "Philia",
          type: "WebSocket",
          role: "Client",
          path: ["ws://localhost:2588/?access_token=xyz"],
        },
      }),
    )

    await reqJson("/api/v1/projects")
    const { status, data } = await reqJson("/api/v1/topology")
    assert.equal(status, 200)
    const topo = data.topology

    // ZERO warnings — all 4 edges (including Project/TTY/Philia!) matched cleanly!
    assert.deepEqual(
      topo.warnings,
      [],
      `Unexpected topology warnings: ${JSON.stringify(topo.warnings)}`,
    )
    assert.equal(topo.edges.length, 4)

    // Check WS Server display endpoint is formatted cleanly (not ws://127.0.0.1:0.0.0.0:2588)
    const wsSrvNode = topo.implNodes.find(n => n.key === "Impl/ws-hostport")
    assert.equal(wsSrvNode.listenEndpoint, "ws://127.0.0.1:2588")

    // Check unlinking App/ws-client allocates an unused WS port (not colliding with 2588 or 2536 if occupied)
    const impl2536Dir = Path.join(wsDir, "Project", "Impl", "ws-2536")
    await fs.mkdir(impl2536Dir, { recursive: true })
    await fs.writeFile(
      Path.join(impl2536Dir, "config.yml"),
      YAML.stringify({
        id: "01J00000000000000000000206",
        name: "OneBotv11",
        server: { type: "ws-reverse", path: 3005 },
        philia: { name: "Philia", type: "WebSocket", role: "Server", path: 2536 },
      }),
    )
    await reqJson("/api/v1/projects")

    await reqJson("/api/v1/topology/unlink", {
      method: "POST",
      body: JSON.stringify({
        clientKey: "App/ws-client",
        rawPath: "ws://localhost:2588/?access_token=xyz",
      }),
    })
    const unlinkedCfg = YAML.parse(await fs.readFile(Path.join(app2Dir, "config.yml"), "utf8"))
    assert.equal(unlinkedCfg.philia.role, "Server")
    assert.notEqual(unlinkedCfg.philia.path, 2536, "unlink must avoid already-occupied port 2536")
  } finally {
    await handle.close()
    await fs.rm(wsDir, { recursive: true, force: true })
  }
})

test("Topology Graph synthesizes live external connected peers via ProjectManager listConnections RPC", {
  skip: !HAS_HOST_PHILIA ? "Host Philia lib not found at ../Philia" : false,
}, async () => {
  const wsDir = await createLinkedWorkspace("philia-webui-topo-live-ext-")
  const handle = await startWebUiServer({
    workspaceRoot: wsDir,
    host: "127.0.0.1",
    port: 0,
    token: "topo-live-ext-token-12345",
  })

  const PhiliaMod = await import(
    pathToFileURL(Path.join(HOST_PHILIA_CANDIDATE, "lib/project/project/philia.js")).href
  )
  const { Manager: ProjectManager } = await import(
    pathToFileURL(Path.join(HOST_PHILIA_CANDIDATE, "lib/project/manager/index.js")).href
  )

  let dataPlaneServer = null
  let projectManager = null
  let externalClient = null

  try {
    const { reqJson } = await loginClient(handle)

    const implDir = Path.join(wsDir, "Project", "Impl", "live-icqq")
    await fs.mkdir(implDir, { recursive: true })
    const implCfg = {
      id: "01J00000000000000000000301",
      name: "ICQQ",
      philia: { name: "Philia", type: "Socket", role: "Server" },
    }
    await fs.writeFile(Path.join(implDir, "config.yml"), YAML.stringify(implCfg))

    // Start real Philia data-plane Server + ProjectManager control socket inside implDir
    dataPlaneServer = new PhiliaMod.Project(
      {
        name: "Philia",
        type: "Socket",
        role: "Server",
        path: Path.join(implDir, "Philia"),
        opts: { meta: { id: implCfg.id, name: "ICQQ" } },
      },
      {},
    )
    await dataPlaneServer.start()

    const mockManagedProject = {
      config: implCfg,
      philia: dataPlaneServer,
      logger: dataPlaneServer.logger,
      start: async () => {},
      stop: async () => {},
    }
    const prevCwd = process.cwd()
    process.chdir(implDir)
    try {
      projectManager = new ProjectManager(mockManagedProject)
      await projectManager.start()
    } finally {
      process.chdir(prevCwd)
    }

    // Connect an unmanaged external client (e.g. Yunzai-Philia-Plugin or standalone CLI)
    externalClient = new PhiliaMod.Project(
      {
        name: "Philia",
        type: "Socket",
        role: "Client",
        path: [Path.join(implDir, "Philia")],
        opts: { meta: { id: "ext-yunzai-01", name: "Yunzai-Bot" } },
      },
      {},
    )
    await externalClient.start()
    for (let i = 0; i < 25; i++) {
      if (dataPlaneServer.clients?.size >= 1) break
      await new Promise(r => setTimeout(r, 40))
    }

    await reqJson("/api/v1/projects")
    const { status, data } = await reqJson("/api/v1/topology")
    assert.equal(status, 200)

    const extNode = data.topology.appNodes.find(n => n.key === "External/ext-yunzai-01")
    assert.ok(
      extNode,
      `Expected synthesized External/ext-yunzai-01 node, got appNodes=${JSON.stringify(data.topology.appNodes)}`,
    )
    assert.equal(extNode.external, true)
    assert.match(extNode.instanceName, /Yunzai-Bot/)

    const extEdge = data.topology.edges.find(
      e => e.fromKey === "Impl/live-icqq" && e.toKey === "External/ext-yunzai-01",
    )
    assert.ok(extEdge, "Expected live edge between Impl/live-icqq and External/ext-yunzai-01")
    assert.equal(extEdge.healthy, true)
    assert.equal(extEdge.liveStatus, "CONNECTED")
    assert.deepEqual(data.topology.warnings, [])
  } finally {
    await externalClient?.stop?.().catch(() => {})
    await projectManager?.stop?.().catch(() => {})
    await dataPlaneServer?.stop?.().catch(() => {})
    await handle.close()
    await fs.rm(wsDir, { recursive: true, force: true })
  }
})

test("OneBotv11 Impl vs App schema enforces 11.onebot.dev forward/reverse WS direction", async () => {
  const wsDir = await createLinkedWorkspace("philia-webui-ob11-dir-")
  const handle = await startWebUiServer({
    workspaceRoot: wsDir,
    host: "127.0.0.1",
    port: 0,
    token: "ob11-dir-test-token",
  })

  try {
    const { reqJson } = await loginClient(handle)

    // Impl/OneBotv11: `ws` connects to OneBotv11 server URL; `ws-reverse` listens on port
    const { data: implSchemaData } = await reqJson("/api/v1/schemas/impl/OneBotv11")
    const implVariants =
      implSchemaData.schema.properties.server.properties.path["x-philia"].variants
    const implWsVar = implVariants.find(v => v.when.equals === "ws")
    const implRevVar = implVariants.find(v => v.when.equals === "ws-reverse")
    assert.equal(implWsVar.schema.type, "string")
    assert.equal(implRevVar.schema.type, "integer")

    // App/OneBotv11: `ws` listens on port as OneBotv11 service; `ws-reverse` connects to OneBotv11 app URL
    const { data: appSchemaData } = await reqJson("/api/v1/schemas/app/OneBotv11")
    const appVariants = appSchemaData.schema.properties.server.properties.path["x-philia"].variants
    const appWsVar = appVariants.find(v => v.when.equals === "ws")
    const appRevVar = appVariants.find(v => v.when.equals === "ws-reverse")
    assert.equal(appWsVar.schema.type, "integer")
    assert.equal(appRevVar.schema.type, "string")
  } finally {
    await handle.close()
    await fs.rm(wsDir, { recursive: true, force: true })
  }
})
