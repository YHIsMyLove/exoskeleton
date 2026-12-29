#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { composeBridge, createMcpAggregatorFromEnv, type McpAggregator } from "./aggregate.js";
import { startBridge } from "./bridge.js";
import { mergeCapabilityIndex, readCapabilityIndex } from "./capability-index.js";
import { loadConfig } from "./config.js";
import { createMcpServer } from "./server.js";
import { createToolRuntime } from "./tool.js";

// 供 in-process 托管（方案 A）直接 import：本文件被 import 时不得有任何副作用
export {
  type AggregateConfig,
  type AggregateServerConfig,
  composeBridge,
  createAggregatorFromClients,
  createMcpAggregator,
  createMcpAggregatorFromEnv,
  loadAggregateConfig,
  loadServerCapabilities,
  type McpAggregator,
  type McpToolClient,
  parseAggregateConfig,
} from "./aggregate.js";
export {
  AUDIT_SCHEMA_VERSION,
  type AuditActor,
  type AuditActorKind,
  type AuditDecision,
  type AuditInput,
  type AuditRecord,
  type AuditRecordFields,
  type AuditResult,
  type AuditSink,
  type AuditSinkOptions,
  createAuditRecord,
  createAuditSink,
  redactParams,
  sanitizeInput,
  summarizeParams,
} from "./audit.js";
export type { Bridge, LiveBridge, PageInfo, PageReply } from "./bridge.js";
export { startBridge } from "./bridge.js";
export {
  type CapabilityIndex,
  type CapabilityIndexEntry,
  mergeCapabilityIndex,
  parseCapabilityEntry,
  readCapabilityIndex,
} from "./capability-index.js";
export { type CapabilityConfig, ConfigError, type KindTimeouts, loadConfig } from "./config.js";
export {
  createRateLimiter,
  type ExposureLevel,
  exposureLevel,
  isDenied,
  type PolicyMode,
  policyMode,
  type RateLimiter,
} from "./policy.js";
export { createMcpServer, createServer, type McpServerOptions, SERVER_INFO } from "./server.js";
export {
  CALL_CAPABILITY_TOOL,
  type ConfirmOptions,
  createToolRuntime,
  type NeedsConfirmPayload,
  type RuntimeTurnContext,
  runConfirmed,
  setTurnContext,
  TOOL_ERROR_TEXT,
  type ToolRuntime,
  type ToolRuntimeOptions,
} from "./tool.js";

export async function main(): Promise<void> {
  const config = loadConfig();
  const baseIndex = readCapabilityIndex(config.indexFile, {
    allowUnindexed: config.allowUnindexed,
  });
  // 协议参数从 config 注入；只改这一行接线，不改任何既有行为
  const pageBridge = await startBridge(config.port, config.timeoutMs, {
    index: baseIndex,
    kindTimeouts: config.kindTimeouts,
    maxCallTimeoutMs: config.maxCallTimeoutMs,
    host: config.host,
    token: config.token,
    requireToken: config.requireToken,
    allowedOrigins: config.allowedOrigins,
  });
  let aggregator: McpAggregator | undefined;
  try {
    aggregator = await createMcpAggregatorFromEnv();
  } catch (error: unknown) {
    await pageBridge.close();
    throw error;
  }
  const index = mergeCapabilityIndex(baseIndex, aggregator?.capabilities() ?? []);
  const bridge = composeBridge(pageBridge, aggregator);
  // 只报监听地址、端口与能力数，没有任何敏感信息（令牌不落日志）
  const mcpTools = aggregator ? aggregator.toolNames().length : 0;
  process.stderr.write(
    `[exo-cap-mcp] ws=${config.host}:${bridge.port} capabilities=${index?.ids.length ?? 0} tools=${config.exposeCallCapability ? 1 : 0} mcp_tools=${mcpTools}\n`,
  );

  const runtime = createToolRuntime(bridge, index);
  const server = createMcpServer({ runtime, exposeCallCapability: config.exposeCallCapability });

  // stdin 一断 / systemd 发 SIGTERM 就走关闭流程；2s 兜底强退，绝不拖住重启
  let stopping = false;
  const shutdown = (): void => {
    if (stopping) return;
    stopping = true;
    const forced = setTimeout(() => process.exit(1), 2000);
    forced.unref();
    runtime.close();
    void bridge.close().finally(() => process.exit(0));
  };
  server.onclose = shutdown;
  process.stdin.on("end", shutdown);
  process.stdin.on("close", shutdown);
  process.on("SIGTERM", shutdown);

  await server.connect(new StdioServerTransport());
}

/** 只有直接执行（node dist/index.js）才启动 CLI；被 import 时零副作用。 */
const startedDirectly =
  process.argv[1] !== undefined && pathToFileURL(process.argv[1]).href === import.meta.url;

if (startedDirectly) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`[exo-cap-mcp] 启动失败：${message}\n`);
    process.exit(1);
  });
}
