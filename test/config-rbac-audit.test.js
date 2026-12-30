import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { test } from "node:test"
import { startWebUiServer } from "../lib/server/index.js"
import {
  buildDefaultFromSchema,
  clearSecretMasks,
  detectUnsupportedComplexSchema,
  redactConfigSecrets,
  restoreRedactedSecrets,
  SECRET_MASK,
} from "../lib/shared/schema.js"

function makeTempWorkspace(prefix = "philia-webui-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function getPort(server) {
  const addr = server.address()
  return typeof addr === "object" && addr ? addr.port : 0
}

test("schema helpers: buildDefaultFromSchema, clearSecretMasks, detectUnsupportedComplexSchema", () => {
  const itemSchema = {
    type: "object",
    properties: {
      name: { type: "string", default: "default-item" },
      port: { type: "integer", default: 8080 },
      enabled: { type: "boolean", default: true },
      token: { type: "string", "x-philia": { widget: "password" } },
    },
  }

  const def = buildDefaultFromSchema(itemSchema)
  assert.deepEqual(def, {
    name: "default-item",
    port: 8080,
    enabled: true,
  })

  const cleaned = clearSecretMasks(itemSchema, {
    name: "prod",
    token: SECRET_MASK,
    nested: { secret: SECRET_MASK, keep: "yes" },
  })
  assert.deepEqual(cleaned, {
    name: "prod",
    token: "",
    nested: { secret: "", keep: "yes" },
  })

  assert.equal(detectUnsupportedComplexSchema({ type: "string" }), null)
  assert.ok(
    detectUnsupportedComplexSchema({
      oneOf: [
        { type: "object", properties: { a: { type: "string" } } },
        { type: "object", properties: { b: { type: "number" } } },
      ],
    }),
  )
  assert.ok(detectUnsupportedComplexSchema({ $ref: "#/$defs/Node" }))
})

test("canonical config path falls back to legacy Project/App/WebUI/config.yml when canonical missing", async () => {
  const ws = makeTempWorkspace()
  try {
    const legacyDir = path.join(ws, "Project", "App", "WebUI")
    fs.mkdirSync(legacyDir, { recursive: true })
    fs.writeFileSync(
      path.join(legacyDir, "config.yml"),
      [
        "id: 01JLEGACYTEST000000000000",
        "access_token: legacy-secret-token-1234",
        "port: 0",
        "host: 127.0.0.1",
        "",
      ].join("\n"),
      "utf8",
    )

    const srv = await startWebUiServer({
      workspaceRoot: ws,
      host: "127.0.0.1",
      port: 0,
    })
    try {
      const loginRes = await fetch(`${srv.url}/api/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "legacy-secret-token-1234" }),
      })
      assert.equal(loginRes.status, 200)
      const data = await loginRes.json()
      assert.equal(data.authenticated, true)
      assert.equal(data.role, "admin")
      assert.equal(fs.existsSync(path.join(ws, "Project", "WebUI", "config.yml")), false)
    } finally {
      await srv.close()
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test("viewer_token RBAC enforces read-only access and audit.jsonl records admin mutations", async () => {
  const ws = makeTempWorkspace()
  try {
    const srv = await startWebUiServer({
      workspaceRoot: ws,
      host: "127.0.0.1",
      port: 0,
      token: "admin-token-123456",
      viewerToken: "viewer-token-123456",
    })
    try {
      // Login as viewer
      const vLogin = await fetch(`${srv.url}/api/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "viewer-token-123456" }),
      })
      assert.equal(vLogin.status, 200)
      const vCookie = vLogin.headers.get("set-cookie")?.split(";")[0] ?? ""
      const vBody = await vLogin.json()
      assert.equal(vBody.role, "viewer")

      // Viewer auth/status
      const vStatus = await fetch(`${srv.url}/api/v1/auth/status`, {
        headers: { cookie: vCookie },
      })
      assert.equal(vStatus.status, 200)
      assert.equal((await vStatus.json()).role, "viewer")

      // Viewer can read projects
      const vProjects = await fetch(`${srv.url}/api/v1/projects`, {
        headers: { cookie: vCookie },
      })
      assert.equal(vProjects.status, 200)

      // Viewer forbidden on admin-only GET routes
      for (const route of ["/api/v1/audit", "/api/v1/settings", "/api/v1/workspace/backup"]) {
        const res = await fetch(`${srv.url}${route}`, { headers: { cookie: vCookie } })
        assert.equal(res.status, 403, `Expected 403 for viewer on GET ${route}`)
      }

      // Viewer forbidden on mutations
      const vMutate = await fetch(`${srv.url}/api/v1/settings`, {
        method: "PUT",
        headers: { cookie: vCookie, "content-type": "application/json" },
        body: JSON.stringify({ auto_restart: true }),
      })
      assert.equal(vMutate.status, 403)

      // Login as admin and mutate settings
      const aLogin = await fetch(`${srv.url}/api/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "admin-token-123456" }),
      })
      assert.equal(aLogin.status, 200)
      const aCookie = aLogin.headers.get("set-cookie")?.split(";")[0] ?? ""
      assert.equal((await aLogin.json()).role, "admin")

      const aMutate = await fetch(`${srv.url}/api/v1/settings`, {
        method: "PUT",
        headers: { cookie: aCookie, "content-type": "application/json" },
        body: JSON.stringify({ auto_restart: true }),
      })
      assert.equal(aMutate.status, 200)

      // Admin can read audit.jsonl
      const auditRes = await fetch(`${srv.url}/api/v1/audit?limit=20`, {
        headers: { cookie: aCookie },
      })
      assert.equal(auditRes.status, 200)
      const auditData = await auditRes.json()
      assert.ok(Array.isArray(auditData.entries))
      assert.ok(
        auditData.entries.some(
          e => e.method === "PUT" && e.path === "/api/v1/settings" && e.role === "admin",
        ),
      )
    } finally {
      await srv.close()
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test("SSRF-safe config/probe rejects metadata URLs and bad schemes, succeeds on local HTTP", async () => {
  const ws = makeTempWorkspace()
  const targetServer = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" })
    res.end("ok")
  })
  await new Promise(resolve => targetServer.listen(0, "127.0.0.1", resolve))
  const targetPort = getPort(targetServer)

  try {
    const srv = await startWebUiServer({
      workspaceRoot: ws,
      host: "127.0.0.1",
      port: 0,
      token: "probe-admin-token-123",
    })
    try {
      const login = await fetch(`${srv.url}/api/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "probe-admin-token-123" }),
      })
      const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? ""

      // Metadata IP blocked
      const metaRes = await fetch(`${srv.url}/api/v1/projects/app/demo/config/probe`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ targetUrl: "http://169.254.169.254/latest/meta-data/" }),
      })
      assert.equal(metaRes.status, 400)

      // Unsupported scheme blocked
      const schemeRes = await fetch(`${srv.url}/api/v1/projects/app/demo/config/probe`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ targetUrl: "file:///etc/passwd" }),
      })
      assert.equal(schemeRes.status, 400)

      // Local HTTP succeeds
      const okRes = await fetch(`${srv.url}/api/v1/projects/app/demo/config/probe`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ targetUrl: `http://127.0.0.1:${targetPort}/health` }),
      })
      assert.equal(okRes.status, 200)
      const okBody = await okRes.json()
      assert.equal(okBody.ok, true)
      assert.equal(okBody.status, 200)
    } finally {
      await srv.close()
    }
  } finally {
    await new Promise(resolve => targetServer.close(resolve))
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test("uninstallPlugin enforces project reference guard and supports force=true", async () => {
  const ws = makeTempWorkspace()
  try {
    const pluginDir = path.join(ws, "plugin", "Sample-App")
    fs.mkdirSync(pluginDir, { recursive: true })
    fs.writeFileSync(
      path.join(pluginDir, "philia.yml"),
      ["name: Sample-App", "app:", "  entry: index.js", ""].join("\n"),
      "utf8",
    )

    const projDir = path.join(ws, "Project", "App", "my-sample")
    fs.mkdirSync(projDir, { recursive: true })
    fs.writeFileSync(
      path.join(projDir, "config.yml"),
      "id: 01JSAMPLE00000000000000000\nname: Sample-App\n",
      "utf8",
    )

    const srv = await startWebUiServer({
      workspaceRoot: ws,
      host: "127.0.0.1",
      port: 0,
      token: "plugin-admin-token-123",
    })
    try {
      const login = await fetch(`${srv.url}/api/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "plugin-admin-token-123" }),
      })
      const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? ""

      // Refused without force
      const refused = await fetch(`${srv.url}/api/v1/plugins/Sample-App`, {
        method: "DELETE",
        headers: { cookie },
      })
      assert.ok(refused.status >= 400, `Expected 4xx/5xx when referenced, got ${refused.status}`)
      assert.equal(fs.existsSync(pluginDir), true)

      // Allowed with force=true
      const forced = await fetch(`${srv.url}/api/v1/plugins/Sample-App?force=true`, {
        method: "DELETE",
        headers: { cookie },
      })
      assert.equal(forced.status, 200)
      assert.equal(fs.existsSync(pluginDir), false)
    } finally {
      await srv.close()
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test("in-WebUI viewer_token endpoints hot-enable, rotate, support magic link, reject collisions, and disable", async () => {
  const ws = makeTempWorkspace()
  try {
    const cfgDir = path.join(ws, "Project", "WebUI")
    fs.mkdirSync(cfgDir, { recursive: true })
    const cfgPath = path.join(cfgDir, "config.yml")
    fs.writeFileSync(
      cfgPath,
      "# WebUI config comment preserved\nhost: 127.0.0.1\nport: 0\naccess_token: admin-master-pass-8888\n",
      "utf8",
    )

    const srv = await startWebUiServer({
      workspaceRoot: ws,
      host: "127.0.0.1",
      port: 0,
      configPath: cfgPath,
    })
    try {
      const aLogin = await fetch(`${srv.url}/api/v1/auth/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: "admin-master-pass-8888" }),
      })
      assert.equal(aLogin.status, 200)
      const adminCookie = aLogin.headers.get("set-cookie")?.split(";")[0] ?? ""

      // Initial viewer-token status is disabled
      const st0 = await (
        await fetch(`${srv.url}/api/v1/auth/viewer-token`, { headers: { cookie: adminCookie } })
      ).json()
      assert.equal(st0.ok, true)
      assert.equal(st0.enabled, false)

      // Collision with admin token is rejected
      const dupRes = await fetch(`${srv.url}/api/v1/auth/viewer-token`, {
        method: "POST",
        headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({ enabled: true, newToken: "admin-master-pass-8888" }),
      })
      assert.equal(dupRes.status, 400)

      // Short token (< 8 chars) is rejected
      const shortRes = await fetch(`${srv.url}/api/v1/auth/viewer-token`, {
        method: "POST",
        headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({ enabled: true, newToken: "short7" }),
      })
      assert.equal(shortRes.status, 400)

      // Enable custom viewer_token without restarting WebUI
      const setRes = await fetch(`${srv.url}/api/v1/auth/viewer-token`, {
        method: "POST",
        headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({ enabled: true, newToken: "share-panel-readonly-99" }),
      })
      assert.equal(setRes.status, 200)
      const setBody = await setRes.json()
      assert.equal(setBody.enabled, true)
      assert.equal(setBody.token, "share-panel-readonly-99")

      // Disk YAML updated atomically with comment preserved
      const diskAfterSet = fs.readFileSync(cfgPath, "utf8")
      assert.ok(diskAfterSet.includes("# WebUI config comment preserved"))
      assert.ok(diskAfterSet.includes("viewer_token: share-panel-readonly-99"))

      // Viewer can log in via magic link /?token=... and receives viewer role cookie
      const magicRes = await fetch(`${srv.url}/?token=share-panel-readonly-99`, {
        redirect: "manual",
      })
      assert.equal(magicRes.status, 302)
      const viewerCookie = magicRes.headers.get("set-cookie")?.split(";")[0] ?? ""
      assert.ok(viewerCookie.includes("philia_webui_sid="))

      const vSession = await (
        await fetch(`${srv.url}/api/v1/auth/session`, { headers: { cookie: viewerCookie } })
      ).json()
      assert.equal(vSession.authenticated, true)
      assert.equal(vSession.role, "viewer")

      // Viewer cannot access /api/v1/auth/viewer-token
      const vForbidden = await fetch(`${srv.url}/api/v1/auth/viewer-token`, {
        headers: { cookie: viewerCookie },
      })
      assert.equal(vForbidden.status, 403)

      // Disable viewer_token -> revokes viewer session immediately while keeping admin session valid
      const disRes = await fetch(`${srv.url}/api/v1/auth/viewer-token`, {
        method: "POST",
        headers: { cookie: adminCookie, "content-type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      })
      assert.equal(disRes.status, 200)
      const disBody = await disRes.json()
      assert.equal(disBody.enabled, false)
      assert.equal(disBody.revokedSessions, 1)

      const vAfterDis = await (
        await fetch(`${srv.url}/api/v1/auth/session`, { headers: { cookie: viewerCookie } })
      ).json()
      assert.equal(vAfterDis.authenticated, false)

      const aAfterDis = await (
        await fetch(`${srv.url}/api/v1/auth/session`, { headers: { cookie: adminCookie } })
      ).json()
      assert.equal(aAfterDis.authenticated, true)
      assert.equal(aAfterDis.role, "admin")

      const diskAfterDis = fs.readFileSync(cfgPath, "utf8")
      assert.ok(
        !diskAfterDis.includes("viewer_token"),
        "viewer_token should be removed from config.yml",
      )
    } finally {
      await srv.close()
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test("redactConfigSecrets and restoreRedactedSecrets recurse into arrays, maps, and oneOf branches", () => {
  const complexSchema = {
    type: "object",
    properties: {
      providers: {
        type: "array",
        items: {
          type: "object",
          properties: {
            name: { type: "string" },
            apiKey: { type: "string", "x-philia": { secret: true } },
          },
        },
      },
      webhooks: {
        type: "object",
        additionalProperties: {
          type: "object",
          properties: {
            signingSecret: { type: "string", "x-philia": { widget: "password" } },
          },
        },
      },
      auth: {
        oneOf: [
          {
            type: "object",
            properties: {
              bearerToken: { type: "string", "x-philia": { secret: true } },
            },
          },
        ],
      },
    },
  }

  const diskConfig = {
    providers: [
      { name: "primary", apiKey: "sk-live-secret-1" },
      { name: "backup", apiKey: "sk-live-secret-2" },
    ],
    webhooks: {
      ops: { signingSecret: "whsec-ops-999" },
    },
    auth: { bearerToken: "tok-abc-123" },
  }

  const redacted = redactConfigSecrets(complexSchema, diskConfig)
  assert.equal(redacted.providers[0].apiKey, SECRET_MASK)
  assert.equal(redacted.providers[1].apiKey, SECRET_MASK)
  assert.equal(redacted.webhooks.ops.signingSecret, SECRET_MASK)
  assert.equal(redacted.auth.bearerToken, SECRET_MASK)

  const edited = structuredClone(redacted)
  edited.providers[1].apiKey = "sk-rotated-new"
  const restored = restoreRedactedSecrets(complexSchema, edited, diskConfig)
  assert.equal(restored.providers[0].apiKey, "sk-live-secret-1")
  assert.equal(restored.providers[1].apiKey, "sk-rotated-new")
  assert.equal(restored.webhooks.ops.signingSecret, "whsec-ops-999")
  assert.equal(restored.auth.bearerToken, "tok-abc-123")
})

test("HttpError 404/503 AI status codes, IPv6 SSRF protection, malformed cookie tolerance, and manifest type normalization", async () => {
  const ws = makeTempWorkspace()
  try {
    // Create a plugin using uppercase `type: Impl` (like Philia-Impl-ICQQ) and a stopped AI project
    const icqqDir = path.join(ws, "plugin", "Mock-ICQQ")
    fs.mkdirSync(icqqDir, { recursive: true })
    fs.writeFileSync(
      path.join(icqqDir, "philia.yml"),
      "name: ICQQ\ntype: Impl\ndesc: Mock uppercase Impl manifest\n",
      "utf8",
    )

    const stoppedAiDir = path.join(ws, "Project", "App", "ai-stopped")
    fs.mkdirSync(stoppedAiDir, { recursive: true })
    fs.writeFileSync(
      path.join(stoppedAiDir, "config.yml"),
      "id: 01JAISTOPPED00000000000000\nplugin: Philia-App-AI\n",
      "utf8",
    )

    const srv = await startWebUiServer({
      workspaceRoot: ws,
      host: "127.0.0.1",
      port: 0,
      token: "hardening-admin-token-123",
    })
    try {
      const authHeaders = {
        Authorization: "Bearer hardening-admin-token-123",
        "Content-Type": "application/json",
      }

      // 1. Malformed percent-encoded cookie does not throw URIError 500/400
      const badCookieRes = await fetch(`${srv.url}/api/v1/auth/session`, {
        headers: { Cookie: "philia_webui_sid=%E0%A4%A; malformed=%ZZ" },
      })
      assert.equal(badCookieRes.status, 200)
      assert.equal((await badCookieRes.json()).authenticated, false)

      // 2. Missing AI instance -> 404; Stopped AI instance -> 503
      const missingAi = await fetch(`${srv.url}/api/v1/ai/nonexistent/overview`, {
        headers: authHeaders,
      })
      assert.equal(missingAi.status, 404)

      const stoppedAi = await fetch(`${srv.url}/api/v1/ai/ai-stopped/overview`, {
        headers: authHeaders,
      })
      assert.equal(stoppedAi.status, 503)

      // 3. IPv6-mapped, AWS IPv6, and Alibaba Cloud metadata URLs blocked on config/probe and PUT /settings
      for (const badUrl of [
        "http://[::ffff:a9fe:a9fe]/latest/meta-data/",
        "http://[fd00:ec2::254]/latest/meta-data/",
        "http://100.100.100.200/latest/meta-data/",
      ]) {
        const probeRes = await fetch(`${srv.url}/api/v1/projects/app/ai-stopped/config/probe`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ targetUrl: badUrl }),
        })
        assert.equal(probeRes.status, 400, `Expected 400 blocking ${badUrl}`)
      }

      const badWebhookSettings = await fetch(`${srv.url}/api/v1/settings`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({ alert_webhook_url: "http://169.254.169.254/hook" }),
      })
      assert.equal(badWebhookSettings.status, 400)

      // 4. Uppercase `type: Impl` plugin recognized as ["impl"]
      const pluginsRes = await (
        await fetch(`${srv.url}/api/v1/plugins`, { headers: authHeaders })
      ).json()
      const mockIcqq = pluginsRes.plugins.find(p => p.name === "Mock-ICQQ")
      assert.ok(mockIcqq, "Expected Mock-ICQQ in plugin list")
      assert.deepEqual(mockIcqq.kinds, ["impl"])
    } finally {
      await srv.close()
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})
