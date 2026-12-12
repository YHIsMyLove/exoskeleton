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
  /**
   * 是否把 call_capability 挂到 MCP 工具面。默认 false：外骨骼会嵌入别的系统，
   * 外部工具面只保留宿主认证约束下的能力；call_capability 仅供宿主内部调用链显式开启。
   */
  exposeCallCapability?: boolean;
}

/**
 * 默认不暴露任何工具；只有宿主显式 opt-in 才返回 call_capability。
 * 构造期零副作用：不监听端口、不连 stdio、不读 argv。
 */
export function createMcpServer(options: McpServerOptions = {}): Server {
  const runtime = options.runtime ?? createToolRuntime(options.bridge ?? NO_BRIDGE, options.index);
  const exposed = options.exposeCallCapability === true;
  // 未显式传 runtime 的那个实例，登记为模块级默认；多实例请显式传 runtime
  if (options.runtime === undefined) bindDefaultRuntime(runtime);
  const server = new Server(SERVER_INFO, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async (): Promise<ListToolsResult> => {
    return { tools: exposed ? [CALL_CAPABILITY_TOOL] : [] };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request): Promise<CallToolResult> => {
    if (!exposed) {
      process.stderr.write(
        `[exo-cap-mcp] 拒绝外部工具调用：${request.params.name}（call_capability 仅限宿主内部使用）\n`,
      );
      return {
        content: [
          {
            type: "text",
            text: "工具面未启用：call_capability 仅限宿主内部调用，不对外暴露。",
          },
        ],
        isError: true,
      };
    }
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
