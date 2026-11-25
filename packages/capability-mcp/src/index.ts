#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { startBridge } from "./bridge.js";
import { readCapabilityIndex } from "./capability-index.js";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const index = readCapabilityIndex(config.indexFile);
  // 协议参数从 config 注入；只改这一行接线，不改任何既有行为
  const bridge = await startBridge(config.port, config.timeoutMs, {
    index,
    kindTimeouts: config.kindTimeouts,
    maxCallTimeoutMs: config.maxCallTimeoutMs,
  });
  // 只报端口与能力数，没有任何敏感信息
  process.stderr.write(
    `[exo-cap-mcp] ws=${bridge.port} capabilities=${index?.ids.length ?? 0} tools=1\n`,
  );

  const server = createServer(bridge, index);
  // stdio 一断就退出：否则 WS server 会把进程吊住
  server.onclose = async () => {
    await bridge.close();
    process.exit(0);
  };
  await server.connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[exo-cap-mcp] 启动失败：${message}\n`);
  process.exit(1);
});
