import assert from "node:assert/strict"
import fss from "node:fs"
import fs from "node:fs/promises"
import http from "node:http"
import os from "node:os"
import Path from "node:path"
import { test } from "node:test"
import { parseWebUiBinArgs } from "../lib/bin.js"
import {
  formatDisplayHost,
  normalizeBrowserUrl,
  resolveBrowserCommand,
  startWebUiServer,
} from "../lib/server/index.js"

function extractCookie(setCookie) {
  if (!setCookie) return ""
  return String(setCookie).split(";")[0]
}

async function createTempWorkspace() {
  const dir = await fs.mkdtemp(Path.join(os.tmpdir(), "philia-webui-auth-"))
  await fs.mkdir(Path.join(dir, "Project", "Impl"), { recursive: true })
  await fs.mkdir(Path.join(dir, "Project", "App"), { recursive: true })
  await fs.mkdir(Path.join(dir, "Project", "WebUI"), { recursive: true })
  return dir
}

test("disk-persisted hashed sessions survive server restart and expired sessions are pruned", async () => {
  const root = await createTempWorkspace()
  const configPath = Path.join(root, "Project", "WebUI", "config.yml")
  const sessionsPath = Path.join(root, "Project", "WebUI", "sessions.json")

  let srv1 = await startWebUiServer({
    workspaceRoot: root,
    port: 0,
    token: "initial-secret-token-1234",
    configPath,
  })
  try {
    const loginRes = await fetch(`${srv1.url}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: "initial-secret-token-1234" }),
    })
    assert.equal(loginRes.status, 200)
    const setCookie = loginRes.headers.get("set-cookie")
    assert.ok(setCookie, "expected Set-Cookie header")
    const cookie = extractCookie(setCookie)
    const sidValue = cookie.split("=")[1]

    // Ensure raw session token is NOT persisted in plaintext on disk
    assert.ok(fss.existsSync(sessionsPath), "sessions.json should exist on disk")
    const rawSessions = await fs.readFile(sessionsPath, "utf8")
    assert.ok(!rawSessions.includes(sidValue), "plaintext sid must not be stored on disk")

    // Inject an already-expired session record to verify pruning on restart
    const parsed = JSON.parse(rawSessions)
    parsed.sessions["0".repeat(64)] = {
      createdAt: Date.now() - 10_000,
      expiresAt: Date.now() - 1000,
      ip: "127.0.0.1",
    }
    await fs.writeFile(sessionsPath, JSON.stringify(parsed, null, 2), "utf8")

    await srv1.close()
    srv1 = undefined

    const srv2 = await startWebUiServer({
      workspaceRoot: root,
      port: 0,
      configPath,
    })
    try {
      const checkRes = await fetch(`${srv2.url}/api/v1/auth/session`, {
        headers: { Cookie: cookie },
      })
      const checkJson = await checkRes.json()
      assert.equal(checkJson.authenticated, true, "session should survive server restart")

      const afterPrune = JSON.parse(await fs.readFile(sessionsPath, "utf8"))
      assert.equal(
        afterPrune.sessions["0".repeat(64)],
        undefined,
        "expired session should be pruned on load",
      )

      // Rotate token -> old session revoked, caller receives fresh session cookie
      const rotRes = await fetch(`${srv2.url}/api/v1/auth/rotate-token`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ newToken: "custom-rotated-pass-99" }),
      })
      assert.equal(rotRes.status, 200)
      const rotJson = await rotRes.json()
      assert.equal(rotJson.ok, true)
      assert.equal(rotJson.token, "custom-rotated-pass-99")
      assert.equal(rotJson.revokedSessions, 1)

      const newCookie = extractCookie(rotRes.headers.get("set-cookie"))
      const oldCheck = await (
        await fetch(`${srv2.url}/api/v1/auth/session`, { headers: { Cookie: cookie } })
      ).json()
      assert.equal(oldCheck.authenticated, false)

      const newCheck = await (
        await fetch(`${srv2.url}/api/v1/auth/session`, { headers: { Cookie: newCookie } })
      ).json()
      assert.equal(newCheck.authenticated, true)
    } finally {
      await srv2.close()
    }
  } finally {
    if (srv1) await srv1.close()
    await fs.rm(root, { recursive: true, force: true })
  }
})

test("trust_proxy gates Secure cookie flag and public_url allows WebSocket Origin", async () => {
  const root = await createTempWorkspace()
  const configPath = Path.join(root, "Project", "WebUI", "config.yml")

  const srvUntrusted = await startWebUiServer({
    workspaceRoot: root,
    port: 0,
    token: "proxy-test-token-1234",
    configPath,
    trustProxy: false,
    publicUrl: "https://panel.example.com/subpath",
  })
  try {
    const loginRes = await fetch(`${srvUntrusted.url}/api/v1/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-proto": "https",
      },
      body: JSON.stringify({ token: "proxy-test-token-1234" }),
    })
    const sc1 = loginRes.headers.get("set-cookie") ?? ""
    assert.ok(!sc1.includes("Secure"), "x-forwarded-proto must be ignored when trust_proxy=false")

    const wsAllowed = srvUntrusted.auth.verifyWebSocketUpgrade(
      {
        headers: {
          authorization: "Bearer proxy-test-token-1234",
          origin: "https://panel.example.com",
          host: "127.0.0.1:2530",
        },
      },
      srvUntrusted.port,
    )
    assert.equal(wsAllowed, true, "public_url origin should be allowed in WS upgrade check")

    const wsDenied = srvUntrusted.auth.verifyWebSocketUpgrade(
      {
        headers: {
          authorization: "Bearer proxy-test-token-1234",
          origin: "https://evil.example.com",
          host: "127.0.0.1:2530",
        },
      },
      srvUntrusted.port,
    )
    assert.equal(wsDenied, false, "unrelated origin must be rejected")
  } finally {
    await srvUntrusted.close()
  }

  const srvTrusted = await startWebUiServer({
    workspaceRoot: root,
    port: 0,
    token: "proxy-test-token-1234",
    configPath,
    trustProxy: true,
  })
  try {
    const loginRes = await fetch(`${srvTrusted.url}/api/v1/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-forwarded-proto": "https",
      },
      body: JSON.stringify({ token: "proxy-test-token-1234" }),
    })
    const sc2 = loginRes.headers.get("set-cookie") ?? ""
    assert.ok(sc2.includes("Secure"), "x-forwarded-proto=https sets Secure when trust_proxy=true")
  } finally {
    await srvTrusted.close()
    await fs.rm(root, { recursive: true, force: true })
  }
})

test("GET /manifest.webmanifest, /icon-192.png, /icon-512.png, and /sw.js satisfy PWA installability", async () => {
  const root = await createTempWorkspace()
  const srv = await startWebUiServer({
    workspaceRoot: root,
    port: 0,
    token: "pwa-test-token-1234",
  })
  try {
    const res = await fetch(`${srv.url}/manifest.webmanifest`)
    assert.equal(res.status, 200)
    assert.ok((res.headers.get("content-type") ?? "").includes("application/manifest+json"))
    const manifest = await res.json()
    assert.equal(manifest.name, "Philia WebUI")
    assert.equal(manifest.display, "standalone")
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2)
    assert.ok(manifest.icons.some(i => i.src === "/icon-192.png" && i.type === "image/png"))
    assert.ok(manifest.icons.some(i => i.src === "/icon-512.png" && i.type === "image/png"))

    // Verify 192x192 PNG binary header & IHDR dimensions
    const png192Res = await fetch(`${srv.url}/icon-192.png`)
    assert.equal(png192Res.status, 200)
    assert.equal(png192Res.headers.get("content-type"), "image/png")
    const buf192 = Buffer.from(await png192Res.arrayBuffer())
    assert.deepEqual(
      buf192.subarray(0, 8),
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      "icon-192.png must start with valid PNG magic bytes",
    )
    assert.equal(buf192.subarray(12, 16).toString("ascii"), "IHDR")
    assert.equal(buf192.readUInt32BE(16), 192, "icon-192.png width must be 192")
    assert.equal(buf192.readUInt32BE(20), 192, "icon-192.png height must be 192")

    // Verify 512x512 PNG dimensions
    const png512Res = await fetch(`${srv.url}/icon-512.png`)
    assert.equal(png512Res.status, 200)
    const buf512 = Buffer.from(await png512Res.arrayBuffer())
    assert.equal(buf512.readUInt32BE(16), 512)
    assert.equal(buf512.readUInt32BE(20), 512)

    // Verify Service Worker endpoint
    const swRes = await fetch(`${srv.url}/sw.js`)
    assert.equal(swRes.status, 200)
    assert.ok((swRes.headers.get("content-type") ?? "").includes("javascript"))
    const swText = await swRes.text()
    assert.ok(swText.includes('addEventListener("fetch"'))
  } finally {
    await srv.close()
    await fs.rm(root, { recursive: true, force: true })
  }
})

test("crash auto-restart supervision backs off and trips circuit breaker after 5 rapid failures", async () => {
  const root = await createTempWorkspace()
  const webhooks = []
  const hookServer = http.createServer((req, res) => {
    let body = ""
    req.on("data", chunk => {
      body += chunk
    })
    req.on("end", () => {
      webhooks.push({ url: req.url, body })
      res.writeHead(200)
      res.end("ok")
    })
  })
  await new Promise(resolve => hookServer.listen(0, "127.0.0.1", resolve))
  const hookPort = hookServer.address().port

  const srv = await startWebUiServer({
    workspaceRoot: root,
    port: 0,
    token: "supervision-token-1234",
    autoRestart: true,
    alertWebhookUrl: `http://127.0.0.1:${hookPort}/alert`,
    restartBaseDelayMs: 5000,
    allowPrivateOutbound: true,
  })
  try {
    const rec = srv.coordinator.ensureRuntimeRecord("app", "flaky")
    rec.userStopped = false

    // Trigger 5 unexpected disconnects to fill window
    for (let i = 0; i < 5; i++) {
      rec.transientState = undefined
      srv.coordinator.handleUnexpectedDisconnect(rec)
      if (rec.restartTimer) {
        clearTimeout(rec.restartTimer)
        rec.restartTimer = undefined
      }
      assert.equal(rec.transientState, "RESTARTING")
    }

    // 6th disconnect within 120s must trip the crash-loop circuit breaker & fire webhook
    rec.transientState = undefined
    srv.coordinator.handleUnexpectedDisconnect(rec)
    assert.equal(rec.transientState, "CRASH_LOOP")
    assert.ok((rec.lastError ?? "").includes("熔断"))

    // Reset crash loop via HTTP endpoint without immediate restart
    const resetRes = await fetch(`${srv.url}/api/v1/projects/app/flaky/reset-crash-loop`, {
      method: "POST",
      headers: {
        Authorization: "Bearer supervision-token-1234",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ restart: false }),
    })
    assert.equal(resetRes.status, 200)
    assert.equal(rec.restartAttempts.length, 0)
    assert.equal(rec.transientState, undefined)
    assert.equal(rec.lastError, undefined)

    await new Promise(r => setTimeout(r, 150))
    assert.ok(webhooks.length >= 1, "expected crash-loop alert webhook POST")
    const parsed = JSON.parse(webhooks[0].body)
    assert.equal(parsed.event, "crash_loop")
    assert.equal(parsed.projectKey, "App/flaky")

    // User-initiated stop must NOT trigger auto-restart
    rec.restartAttempts = []
    rec.transientState = undefined
    rec.userStopped = true
    srv.coordinator.handleUnexpectedDisconnect(rec)
    assert.equal(rec.transientState, undefined)
  } finally {
    await srv.close()
    await new Promise(resolve => hookServer.close(resolve))
    await fs.rm(root, { recursive: true, force: true })
  }
})

test("plugin market merges remote registry catalog and filters by runtime and keyword", async () => {
  const root = await createTempWorkspace()
  const regServer = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" })
    res.end(
      JSON.stringify([
        {
          id: "custom-rust-bridge",
          name: "Philia-Custom-Bridge",
          repoUrl: "https://github.com/example/philia-custom-bridge.git",
          runtime: "rust",
          kinds: ["app"],
          description: "High-throughput custom notification bridge",
          official: false,
        },
      ]),
    )
  })
  await new Promise(resolve => regServer.listen(0, "127.0.0.1", resolve))
  const regPort = regServer.address().port

  const srv = await startWebUiServer({
    workspaceRoot: root,
    port: 0,
    token: "market-token-1234",
    pluginRegistryUrl: `http://127.0.0.1:${regPort}/registry.json`,
    allowPrivateOutbound: true,
  })
  try {
    const authHeaders = { Authorization: "Bearer market-token-1234" }

    const allRes = await (
      await fetch(`${srv.url}/api/v1/plugins/market`, { headers: authHeaders })
    ).json()
    const names = allRes.catalog.map(x => x.name)
    assert.ok(names.includes("Philia-Impl-ICQQ"))
    assert.ok(names.includes("Philia-Impl-QQBot"))
    assert.ok(names.includes("Philia-App-AI"))
    assert.ok(names.includes("Philia-App-Template"))
    assert.ok(names.includes("philia-rs-app-template"))
    assert.ok(names.includes("Philia-App-Yunzai"))
    assert.ok(names.includes("philia-rs-app-gscore"))
    assert.ok(names.includes("Philia-WebUI"))
    assert.ok(names.includes("Philia-Custom-Bridge"))
    const officialItems = allRes.catalog.filter(x => x.official)
    assert.equal(officialItems.length, 8)
    assert.ok(
      officialItems.every(
        x => x.repoUrl.startsWith("https://github.com/TRSSo/") && x.repoUrl.endsWith(".git"),
      ),
    )

    const implRes = await (
      await fetch(`${srv.url}/api/v1/plugins/market?kind=impl`, { headers: authHeaders })
    ).json()
    const implNames = implRes.catalog.map(x => x.name)
    assert.ok(implNames.includes("Philia-Impl-ICQQ"))
    assert.ok(implNames.includes("Philia-Impl-QQBot"))
    assert.ok(implRes.catalog.every(x => x.kinds.includes("impl")))

    const rustRes = await (
      await fetch(`${srv.url}/api/v1/plugins/market?runtime=rust`, { headers: authHeaders })
    ).json()
    assert.ok(rustRes.catalog.length >= 2)
    assert.ok(rustRes.catalog.every(x => x.runtime === "rust"))

    const searchRes = await (
      await fetch(`${srv.url}/api/v1/plugins/market?q=yunzai`, { headers: authHeaders })
    ).json()
    assert.equal(searchRes.catalog.length, 1)
    assert.equal(searchRes.catalog[0].name, "Philia-App-Yunzai")

    const appYunzaiRes = await (
      await fetch(`${srv.url}/api/v1/plugins/market?q=yunzai&kind=app`, { headers: authHeaders })
    ).json()
    assert.equal(appYunzaiRes.catalog.length, 1)
    assert.equal(appYunzaiRes.catalog[0].name, "Philia-App-Yunzai")
  } finally {
    await srv.close()
    await new Promise(resolve => regServer.close(resolve))
    await fs.rm(root, { recursive: true, force: true })
  }
})

test("GET/PUT /api/v1/settings persists to config.yml and hot-updates auth and coordinator", async () => {
  const root = await createTempWorkspace()
  const configPath = Path.join(root, "Project", "WebUI", "config.yml")
  const srv = await startWebUiServer({
    workspaceRoot: root,
    port: 0,
    token: "settings-token-1234",
    configPath,
    sessionTtlHours: 72,
  })
  try {
    const authHeaders = {
      Authorization: "Bearer settings-token-1234",
      "Content-Type": "application/json",
    }
    const getRes = await (
      await fetch(`${srv.url}/api/v1/settings`, { headers: authHeaders })
    ).json()
    assert.equal(getRes.ok, true)
    assert.equal(getRes.settings.session_ttl_hours, 72)
    assert.equal(getRes.settings.trust_proxy, false)
    assert.equal(getRes.settings.auto_restart, false)

    const putRes = await (
      await fetch(`${srv.url}/api/v1/settings`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({
          trust_proxy: true,
          public_url: "https://webui.example.com",
          auto_restart: true,
          alert_webhook_url: "https://hooks.example.com/philia",
          plugin_registry_url: "https://registry.example.com/index.json",
          session_ttl_hours: 24,
        }),
      })
    ).json()
    assert.equal(putRes.ok, true)
    assert.equal(putRes.settings.trust_proxy, true)
    assert.equal(putRes.settings.public_url, "https://webui.example.com")
    assert.equal(putRes.settings.auto_restart, true)
    assert.equal(putRes.settings.alert_webhook_url, "https://hooks.example.com/philia")
    assert.equal(putRes.settings.plugin_registry_url, "https://registry.example.com/index.json")
    assert.equal(putRes.settings.session_ttl_hours, 24)

    // Verify in-memory hot-update
    assert.equal(srv.auth.config.trust_proxy, true)
    assert.equal(srv.auth.config.session_ttl_hours, 24)
    assert.equal(srv.coordinator.autoRestart, true)
    assert.equal(srv.coordinator.alertWebhookUrl, "https://hooks.example.com/philia")
    assert.equal(srv.coordinator.pluginRegistryUrl, "https://registry.example.com/index.json")

    // Verify YAML persistence on disk
    const rawYaml = await fs.readFile(configPath, "utf8")
    assert.ok(rawYaml.includes("session_ttl_hours: 24"))
    assert.ok(rawYaml.includes("trust_proxy: true"))
    assert.ok(rawYaml.includes("auto_restart: true"))
    assert.ok(rawYaml.includes("public_url: https://webui.example.com"))
  } finally {
    await srv.close()
    await fs.rm(root, { recursive: true, force: true })
  }
})

test("plugin market surfaces remoteRegistryWarning when remote registry fails", async () => {
  const root = await createTempWorkspace()
  const badServer = http.createServer((_req, res) => {
    res.writeHead(502, { "Content-Type": "text/plain" })
    res.end("bad gateway")
  })
  await new Promise(resolve => badServer.listen(0, "127.0.0.1", resolve))
  const badPort = badServer.address().port

  const srv = await startWebUiServer({
    workspaceRoot: root,
    port: 0,
    token: "warn-token-1234",
    pluginRegistryUrl: `http://127.0.0.1:${badPort}/broken.json`,
    allowPrivateOutbound: true,
  })
  try {
    const res = await (
      await fetch(`${srv.url}/api/v1/plugins/market`, {
        headers: { Authorization: "Bearer warn-token-1234" },
      })
    ).json()
    assert.equal(res.ok, true)
    assert.ok(Array.isArray(res.catalog) && res.catalog.length >= 4)
    assert.ok(
      typeof res.remoteRegistryWarning === "string" && res.remoteRegistryWarning.includes("502"),
      "expected HTTP 502 warning message",
    )
  } finally {
    await srv.close()
    await new Promise(resolve => badServer.close(resolve))
    await fs.rm(root, { recursive: true, force: true })
  }
})

test("formatDisplayHost, parseWebUiBinArgs, and resolveBrowserCommand handle Windows query URLs and IPv6/wildcard hosts", () => {
  assert.equal(formatDisplayHost(""), "127.0.0.1")
  assert.equal(formatDisplayHost("0.0.0.0"), "127.0.0.1")
  assert.equal(formatDisplayHost("::"), "127.0.0.1")
  assert.equal(formatDisplayHost("[::]"), "127.0.0.1")
  assert.equal(formatDisplayHost("  ::1  "), "[::1]")
  assert.equal(formatDisplayHost("[::1]"), "[::1]")
  assert.equal(formatDisplayHost("192.168.1.10"), "192.168.1.10")

  const binParsed = parseWebUiBinArgs(
    ["--host", "::", "-p", "2530", "-c", "Project/WebUI/config.yml", "--root", ".", "--open"],
    "/workspace/philia",
  )
  assert.equal(binParsed.host, "::")
  assert.equal(binParsed.port, 2530)
  assert.equal(binParsed.configPath, "/workspace/philia/Project/WebUI/config.yml")
  assert.equal(binParsed.workspaceRoot, "/workspace/philia")
  assert.equal(binParsed.open, true)

  const magicUrl = "http://127.0.0.1:2530/?token=tok_123&next=home"
  assert.deepEqual(resolveBrowserCommand(magicUrl, "win32", { SystemRoot: "C:\\Windows" }), {
    cmd: "C:\\Windows\\System32\\rundll32.exe",
    args: ["url.dll,FileProtocolHandler", magicUrl],
  })
  assert.equal(
    normalizeBrowserUrl("http://[::]:2530/?token=tok_123"),
    "http://127.0.0.1:2530/?token=tok_123",
  )
  assert.equal(resolveBrowserCommand("file:///C:/Windows/win.ini", "win32", {}), null)
})
