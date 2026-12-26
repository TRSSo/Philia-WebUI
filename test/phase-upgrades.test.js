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
