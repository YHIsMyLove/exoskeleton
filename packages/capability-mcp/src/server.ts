import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  type ListToolsResult,
} from "@modelcontextprotocol/sdk/types.js";
import type { Bridge } from "./bridge.js";
import type { CapabilityIndex } from "./capability-index.js";
import { CALL_CAPABILITY_TOOL, runCallCapability } from "./tool.js";

export const SERVER_INFO = { name: "exoskeleton-capability-mcp", version: "0.0.0" } as const;

/** 只暴露 1 个工具：能力 id 来自 wiki，bridge 负责转发。index 只用于白名单与缺参校验。 */
export function createServer(bridge: Bridge, index?: CapabilityIndex): Server {
  const server = new Server(SERVER_INFO, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async (): Promise<ListToolsResult> => {
    return { tools: [CALL_CAPABILITY_TOOL] };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    if (request.params.name !== CALL_CAPABILITY_TOOL.name) {
      return {
        content: [
          {
            type: "text",
            text: `未知工具：${request.params.name}，只有 ${CALL_CAPABILITY_TOOL.name}`,
          },
        ],
        isError: true,
      };
    }
    return runCallCapability(request.params.arguments ?? {}, bridge, index);
  });

  return server;
}
