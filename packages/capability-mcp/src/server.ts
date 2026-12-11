import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  type CallToolResult,
  ListToolsRequestSchema,
  type ListToolsResult,
} from "@modelcontextprotocol/sdk/types.js";
import type { Bridge } from "./bridge.js";
import type { CapabilityIndex } from "./capability-index.js";
import {
  bindDefaultRuntime,
  CALL_CAPABILITY_TOOL,
  createToolRuntime,
  NO_BRIDGE,
  type ToolRuntime,
} from "./tool.js";

export const SERVER_INFO = { name: "exoskeleton-capability-mcp", version: "0.0.0" } as const;

export interface McpServerOptions {
  bridge?: Bridge;
  index?: CapabilityIndex;
  /** in-process 托管时传入并保存：setTurnContext / runConfirmed 都走这个 runtime，不与其它实例串。 */
  runtime?: ToolRuntime;
}

/**
 * 只暴露 1 个工具：能力 id 来自 wiki，bridge 负责转发。
 * 构造期零副作用：不监听端口、不连 stdio、不读 argv。
 */
export function createMcpServer(options: McpServerOptions = {}): Server {
  const runtime = options.runtime ?? createToolRuntime(options.bridge ?? NO_BRIDGE, options.index);
  // 未显式传 runtime 的那个实例，登记为模块级默认；多实例请显式传 runtime
  if (options.runtime === undefined) bindDefaultRuntime(runtime);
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
    return runtime.call(request.params.arguments ?? {});
  });

  return server;
}

/** 旧签名的薄包装：单实例调用方保持可用。 */
export function createServer(bridge: Bridge, index?: CapabilityIndex): Server {
  return createMcpServer({ bridge, index });
}
