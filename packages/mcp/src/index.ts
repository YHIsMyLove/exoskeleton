#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";

async function main(): Promise<void> {
  const config = loadConfig();
  // 只报 host 和鉴权类型，token 永不出现在日志里
  process.stderr.write(
    `[exo-mcp] base=${new URL(config.baseUrl).host} auth=${config.authType} tools=1\n`,
  );

  await createServer(config).connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[exo-mcp] 启动失败：${message}\n`);
  process.exit(1);
});
