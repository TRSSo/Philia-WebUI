import assert from "node:assert/strict"
import fss from "node:fs"
import fs from "node:fs/promises"
import http from "node:http"
import os from "node:os"
import Path from "node:path"
import { test } from "node:test"
import { startWebUiServer } from "../lib/server/index.js"

function extractCookie(setCookie) {
  if (!setCookie) return ""
  return String(setCookie).split(";")[0]
}

async function createTempWorkspace() {
  const dir = await fs.mkdtemp(Path.join(os.tmpdir(), "philia-webui-v4-"))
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

test("GET /manifest.webmanifest serves valid PWA manifest with inline SVG icon", async () => {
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
    assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 1)
    assert.ok(String(manifest.icons[0].src).startsWith("data:image/svg+xml"))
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
    assert.equal(rec.transientState, "ERROR")
    assert.ok((rec.lastError ?? "").includes("熔断"))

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
  })
  try {
    const authHeaders = { Authorization: "Bearer market-token-1234" }

    const allRes = await (
      await fetch(`${srv.url}/api/v1/plugins/market`, { headers: authHeaders })
    ).json()
    const names = allRes.catalog.map(x => x.name)
    assert.ok(names.includes("Philia-Impl-ICQQ"))
    assert.ok(names.includes("Yunzai-Philia-Plugin"))
    assert.ok(names.includes("Philia-App-Template"))
    assert.ok(names.includes("philia-rs-app-template"))
    assert.ok(names.includes("Philia-Custom-Bridge"))

    const rustRes = await (
      await fetch(`${srv.url}/api/v1/plugins/market?runtime=rust`, { headers: authHeaders })
    ).json()
    assert.ok(rustRes.catalog.length >= 2)
    assert.ok(rustRes.catalog.every(x => x.runtime === "rust"))

    const searchRes = await (
      await fetch(`${srv.url}/api/v1/plugins/market?q=yunzai`, { headers: authHeaders })
    ).json()
    assert.equal(searchRes.catalog.length, 1)
    assert.equal(searchRes.catalog[0].name, "Yunzai-Philia-Plugin")
  } finally {
    await srv.close()
    await new Promise(resolve => regServer.close(resolve))
    await fs.rm(root, { recursive: true, force: true })
  }
})
