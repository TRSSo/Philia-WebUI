#!/usr/bin/env node
import Path from "node:path";
import { startWebUiServer } from "./server/index.js";
const args = process.argv.slice(2);
let host;
let port;
let token;
let workspaceRoot = process.cwd();
for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if ((arg === "--host" || arg === "-H") && args[i + 1])
        host = args[++i];
    else if ((arg === "--port" || arg === "-p") && args[i + 1])
        port = Number(args[++i]);
    else if (arg === "--token" && args[i + 1])
        token = args[++i];
    else if ((arg === "--workspace" || arg === "-w" || arg === "--root") && args[i + 1]) {
        workspaceRoot = Path.resolve(args[++i]);
    }
}
const handle = await startWebUiServer({ workspaceRoot, host, port, token });
console.log(`[Philia-WebUI] 管理控制台已启动: ${handle.url}`);
console.log(`[Philia-WebUI] 免密一次性登录链接: ${handle.loginUrl}`);
const onSignal = async () => {
    await handle.close();
    process.exit(0);
};
process.once("SIGINT", onSignal);
process.once("SIGTERM", onSignal);
