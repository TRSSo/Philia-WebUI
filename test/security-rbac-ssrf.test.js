import assert from "node:assert/strict"
import fs from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import { WebSocket } from "ws"
import {
  assertSafeOutboundUrl,
  isPrivateOrReservedIp,
  safeOutboundFetch,
} from "../lib/server/auth.js"
import { isViewerAllowedRequest, startWebUiServer } from "../lib/server/index.js"

function makeTempWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "philia-webui-sec-"))
  fs.mkdirSync(path.join(dir, "Project", "Impl"), { recursive: true })
  fs.mkdirSync(path.join(dir, "Project", "App"), { recursive: true })
  return dir
}

test("viewer HTTP RBAC allowlist blocks private/admin endpoints including trailing slashes and traversal", async () => {
  const ws = makeTempWorkspace()
  try {
    const srv = await startWebUiServer({
      workspaceRoot: ws,
      host: "127.0.0.1",
      port: 0,
      token: "admin-sec-token-123456",
      viewerToken: "viewer-sec-token-123456",
    })
    try {
      const viewerHeaders = { Authorization: "Bearer viewer-sec-token-123456" }

      // Allowed read-only endpoints
      for (const allowed of [
        "/api/v1/meta",
        "/api/v1/projects",
        "/api/v1/topology",
        "/api/v1/plugins",
        "/api/v1/auth/session",
        "/api/v1/auth/status",
      ]) {
        const res = await fetch(`${srv.url}${allowed}`, { headers: viewerHeaders })
        assert.equal(res.status, 200, `viewer should receive 200 on ${allowed}`)
      }

      // Blocked endpoints (including trailing-slash variants)
      const forbiddenRoutes = [
        "/api/v1/ai/ai-main/traces",
        "/api/v1/ai/ai-main/traces/",
        "/api/v1/ai/ai-main/telemetry",
        "/api/v1/ai/ai-main/reminders",
        "/api/v1/ai/ai-main/personas",
        "/api/v1/ai/ai-main/personas/templates",
        "/api/v1/ai/ai-main/personas/bindings",
        "/api/v1/ai/ai-main/stickers",
        "/api/v1/ai/ai-main/stickers/candidates",
        "/api/v1/ai/ai-main/mood",
        "/api/v1/ai/ai-main/artifacts",
        "/api/v1/ai/ai-main/approvals",
        "/api/v1/ai/ai-main/memory",
        "/api/v1/ai/ai-main/memory/",
        "/api/v1/ai/ai-main/profiles",
        "/api/v1/ai/ai-main/relationships",
        "/api/v1/projects/app/demo/logs/memory",
        "/api/v1/projects/app/demo/logs/files",
        "/api/v1/projects/app/demo/config",
        "/api/v1/notices",
        "/api/v1/tty/state",
        "/api/v1/tty/targets",
        "/api/v1/workspace/backup",
        "/api/v1/workspace/backup/",
        "/api/v1/audit",
        "/api/v1/audit/",
        "/api/v1/settings",
        "/api/v1/settings/",
        "/api/v1/plugins/market",
      ]

      for (const route of forbiddenRoutes) {
        const res = await fetch(`${srv.url}${route}`, { headers: viewerHeaders })
        assert.equal(res.status, 403, `viewer must receive 403 on GET ${route}`)
      }

      // Unit-level allowlist checks for malformed encodings and path traversal
      assert.equal(isViewerAllowedRequest("GET", "/api/v1/projects/../audit"), false)
      assert.equal(isViewerAllowedRequest("GET", "/api/v1/projects/%2e%2e/settings"), false)
      assert.equal(isViewerAllowedRequest("GET", "/api/v1/projects/%E0%A4%A"), false)
      assert.equal(isViewerAllowedRequest("GET", "/api/v1/projects/app/demo/status/"), true)
      assert.equal(isViewerAllowedRequest("GET", "/api/v1/projects/app/demo/metrics/history"), true)
      assert.equal(isViewerAllowedRequest("POST", "/api/v1/projects"), false)
      assert.equal(isViewerAllowedRequest("GET", "/api/v1/health"), true)
      assert.equal(isViewerAllowedRequest("GET", "/api/v1/overview"), true)
      assert.equal(isViewerAllowedRequest("GET", "/api/v1/workspace/overview"), true)
      assert.equal(isViewerAllowedRequest("GET", "/api/v1/ai/instances"), true)
    } finally {
      await srv.close()
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test("viewer WebSocket denies stream subscriptions and sanitizes hello tty and notices", async () => {
  const ws = makeTempWorkspace()
  try {
    const srv = await startWebUiServer({
      workspaceRoot: ws,
      host: "127.0.0.1",
      port: 0,
      token: "admin-ws-token-123456",
      viewerToken: "viewer-ws-token-123456",
    })
    try {
      // Seed sensitive message into TTY state
      srv.coordinator.ttyMessages.push({
        id: "msg_secret_1",
        direction: "inbound",
        scene: "user",
        senderId: "12345",
        senderName: "Alice",
        summary: "private secret chat content",
        segments: [{ type: "text", text: "private secret chat content" }],
        timestamp: Date.now(),
      })

      const socket = new WebSocket(`ws://127.0.0.1:${srv.port}/api/v1/ws`, {
        headers: { Authorization: "Bearer viewer-ws-token-123456" },
      })

      const frames = []
      await new Promise((resolve, reject) => {
        socket.on("error", reject)
        socket.on("message", data => {
          frames.push(JSON.parse(String(data)))
          if (frames.length === 1) {
            socket.send(JSON.stringify({ op: "subscribe_ai_trace", projectKey: "App/ai-main" }))
            socket.send(JSON.stringify({ op: "subscribe_logs", projectKey: "App/ai-main" }))
            socket.send(JSON.stringify({ op: "subscribe_packets", projectKey: "App/ai-main" }))
          }
          if (frames.length >= 4) {
            resolve(undefined)
          }
        })
      })
      socket.close()

      const hello = frames[0]
      assert.equal(hello.type, "hello")
      assert.equal(hello.tty.running, false)
      assert.deepEqual(hello.tty.messages, [])
      assert.deepEqual(hello.notices, [])

      const errors = frames.slice(1)
      assert.equal(errors.length, 3)
      for (const errFrame of errors) {
        assert.equal(errFrame.type, "error")
        assert.match(errFrame.message, /Forbidden/)
      }
    } finally {
      await srv.close()
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})

test("pinned-DNS SSRF guard fails closed on DNS errors, blocks private/mapped IPs, and defeats DNS rebinding", async () => {
  // 1. IP classification
  for (const blockedIp of [
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "100.100.100.200",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.0.0.1",
    "192.0.2.1",
    "192.168.1.10",
    "198.18.0.1",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "240.0.0.1",
    "::",
    "::1",
    "fc00::1",
    "fd00:ec2::254",
    "fe80::1",
    "ff02::1",
    "64:ff9b::1",
    "2001:db8::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:a9fe:a9fe",
    "::ffff:6464:64c8",
    "::ffff:c0a8:0101",
  ]) {
    assert.equal(isPrivateOrReservedIp(blockedIp), true, `Expected ${blockedIp} to be blocked`)
  }
  assert.equal(isPrivateOrReservedIp("93.184.216.34"), false)
  assert.equal(isPrivateOrReservedIp("2606:2800:220:1:248:1893:25c8:1946"), false)

  // 2. Fail-closed on DNS failure and empty result
  await assert.rejects(
    () =>
      assertSafeOutboundUrl("https://nonexistent.invalid/", ["http:", "https:"], {
        resolveDns: true,
        lookupFn: async () => {
          throw new Error("ENOTFOUND")
        },
      }),
    /DNS 解析失败/,
  )
  await assert.rejects(
    () =>
      assertSafeOutboundUrl("https://empty.invalid/", ["http:", "https:"], {
        resolveDns: true,
        lookupFn: async () => [],
      }),
    /DNS 解析结果为空/,
  )

  // 3. Rebinding simulation: safeOutboundFetch resolves DNS ONCE inside socket lookup
  let lookupCalls = 0
  const rebindTarget = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" })
    res.end(`host=${req.headers.host}`)
  })
  await new Promise(resolve => rebindTarget.listen(0, "127.0.0.1", resolve))
  const port = rebindTarget.address().port
  try {
    // Under allowPrivate: false, even if DNS returns 127.0.0.1 on first call it is blocked
    await assert.rejects(
      () =>
        safeOutboundFetch(
          `http://rebind.example.test:${port}/secret`,
          { method: "GET" },
          {
            allowPrivate: false,
            lookupFn: async () => {
              lookupCalls++
              return [{ address: "127.0.0.1", family: 4 }]
            },
          },
        ),
      /已拦截/,
    )
    assert.equal(lookupCalls, 1)

    // With allowPrivate: true, DNS resolves ONCE inside the socket lookup callback
    // (a second call returning a different IP/error is never reached)
    let singleLookupCalls = 0
    const resp = await safeOutboundFetch(
      `http://pinned.example.test:${port}/ok`,
      { method: "GET" },
      {
        allowPrivate: true,
        lookupFn: async () => {
          singleLookupCalls++
          if (singleLookupCalls > 1) {
            throw new Error("Unexpected second DNS lookup (rebinding window)")
          }
          return [{ address: "127.0.0.1", family: 4 }]
        },
      },
    )
    assert.equal(resp.status, 200)
    assert.equal(await resp.text(), `host=pinned.example.test:${port}`)
    assert.equal(singleLookupCalls, 1)
  } finally {
    await new Promise(resolve => rebindTarget.close(resolve))
  }

  // 4. Sticker URL endpoint blocks private RFC1918 and IPv6-mapped loopback URLs
  const ws = makeTempWorkspace()
  try {
    const srv = await startWebUiServer({
      workspaceRoot: ws,
      host: "127.0.0.1",
      port: 0,
      token: "admin-stk-token-123456",
    })
    try {
      const adminHeaders = {
        Authorization: "Bearer admin-stk-token-123456",
        "Content-Type": "application/json",
      }
      for (const badUrl of [
        "http://127.0.0.1:8080/internal.png",
        "http://10.0.0.5/internal.png",
        "http://192.168.1.1/internal.png",
        "http://[::ffff:127.0.0.1]/internal.png",
        "http://[::ffff:a9fe:a9fe]/latest/meta-data",
      ]) {
        const res = await fetch(`${srv.url}/api/v1/ai/ai-main/stickers`, {
          method: "POST",
          headers: adminHeaders,
          body: JSON.stringify({ urlOrPath: badUrl, label: "test" }),
        })
        assert.equal(res.status, 400, `Expected 400 blocking sticker URL ${badUrl}`)
      }
    } finally {
      await srv.close()
    }
  } finally {
    fs.rmSync(ws, { recursive: true, force: true })
  }
})
