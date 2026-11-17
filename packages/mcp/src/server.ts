import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  type ListToolsResult,
} from "@modelcontextprotocol/sdk/types.js";
import type { ApiIndex } from "./api-index.js";
import type { McpConfig } from "./config.js";
import { CALL_API_TOOL, runCallApi } from "./tool.js";

export const SERVER_INFO = { name: "exoskeleton-mcp", version: "0.0.0" } as const;

/** 只暴露 1 个工具：注册表是常量，不做任何动态发现。apiIndex 只用来解释 id。 */
export function createServer(config: McpConfig, apiIndex?: ApiIndex): Server {
  const server = new Server(SERVER_INFO, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async (): Promise<ListToolsResult> => {
    return { tools: [CALL_API_TOOL] };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    if (request.params.name !== CALL_API_TOOL.name) {
      return {
        content: [
          { type: "text", text: `未知工具：${request.params.name}，只有 ${CALL_API_TOOL.name}` },
        ],
        isError: true,
      };
    }
    return runCallApi(request.params.arguments ?? {}, config, apiIndex);
  });

  return server;
}
