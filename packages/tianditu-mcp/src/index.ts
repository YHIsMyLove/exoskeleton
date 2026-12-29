#!/usr/bin/env node
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { createTdtClient, type TdtFetch } from "./tdt.js";
import { TOOL_NAMES, TOOLS } from "./tools.js";

export { createTdtClient, parseDriveXml, parseWktBoundary } from "./tdt.js";
export { TOOL_NAMES, TOOLS } from "./tools.js";

const DEFAULT_BASE_URL = "https://api.tianditu.gov.cn";

/**
 * 天地图 MCP（stdio）：工具名与 capabilities.json 的 id 一一对应，
 * 由 exo-cap 聚合进同一份 wiki/索引，并通过自己的索引做「本轮白名单」。
 * Key 只从环境变量 TIANDITU_API_KEY 读，不进代码、不进仓库。
 */
export function createTiandituServer(
  options: { apiKey?: string; baseUrl?: string; fetchImpl?: TdtFetch } = {},
): Server {
  const server = new Server(
    { name: "exoskeleton-tianditu-mcp", version: "0.0.0" },
    { capabilities: { tools: {} } },
  );
  const client = createTdtClient({
    apiKey: options.apiKey ?? "",
    baseUrl: options.baseUrl ?? DEFAULT_BASE_URL,
    fetchImpl: options.fetchImpl,
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    const name = request.params.name;
    if (!TOOL_NAMES.has(name)) {
      return {
        content: [{ type: "text", text: `未知天地图工具：${name}` }],
        isError: true,
      };
    }
    try {
      const result = await client.call(name, request.params.arguments ?? {});
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      return {
        content: [{ type: "text", text: `天地图调用失败：${message}` }],
        isError: true,
      };
    }
  });

  return server;
}

export async function main(): Promise<void> {
  const apiKey = process.env.TIANDITU_API_KEY?.trim() ?? "";
  const baseUrl = process.env.TIANDITU_BASE_URL?.trim() || DEFAULT_BASE_URL;
  const server = createTiandituServer({ apiKey, baseUrl });
  process.stderr.write(`[exo-tdt-mcp] tools=${TOOLS.length} key=${apiKey ? "set" : "missing"}\n`);
  await server.connect(new StdioServerTransport());
}

const startedDirectly =
  process.argv[1] !== undefined &&
  (await import("node:url")).pathToFileURL(process.argv[1]).href === import.meta.url;

if (startedDirectly) {
  main().catch((error: unknown) => {
    process.stderr.write(
      `[exo-tdt-mcp] 启动失败：${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exit(1);
  });
}
