#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readApiIndex } from "./api-index.js";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";

async function main(): Promise<void> {
  const config = loadConfig();
  // 只报 host 和鉴权类型，token 永不出现在日志里
  process.stderr.write(
    `[exo-mcp] base=${new URL(config.baseUrl).host} auth=${config.authType} tools=1\n`,
  );

  const wikiDir = process.env.EXO_WIKI_DIR?.trim() || undefined;
  const apiIndex = readApiIndex(wikiDir);
  if (apiIndex) {
    process.stderr.write(`[exo-mcp] ids=${apiIndex.count} mode=${apiIndex.mode}\n`);
  } else if (wikiDir) {
    process.stderr.write("[exo-mcp] EXO_WIKI_DIR 下没有可读的 _api-index.json，id 调用不可用\n");
  }

  await createServer(config, apiIndex).connect(new StdioServerTransport());
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`[exo-mcp] 启动失败：${message}\n`);
  process.exit(1);
});
