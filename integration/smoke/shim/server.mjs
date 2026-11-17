// 只用于 smoke 验证的 MCP shim：handler 完全复用 packages/mcp/dist，
// 仅把 call_api 的 inputSchema 换成 llama.cpp grammar 友好的扁平版（去掉 anyOf 与 type 数组）。
// 不改动 packages/** 一行代码。
import { StdioServerTransport } from "file:///D:/0-projects/exoskeleton/packages/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/server/stdio.js";
import { Server } from "file:///D:/0-projects/exoskeleton/packages/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/server/index.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "file:///D:/0-projects/exoskeleton/packages/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/types.js";

const DIST = "file:///D:/0-projects/exoskeleton/packages/mcp/dist/";
const { loadConfig } = await import(DIST + "config.js");
const { readApiIndex } = await import(DIST + "api-index.js");
const { runCallApi } = await import(DIST + "tool.js");

const config = loadConfig();
const wikiDir = process.env.EXO_WIKI_DIR?.trim() || undefined;
const apiIndex = readApiIndex(wikiDir);
process.stderr.write(`[exo-mcp-shim] base=${config.baseUrl} ids=${apiIndex?.count ?? 0}\n`);

const TOOL = {
  name: "call_api",
  description:
    "调用后端 REST 接口。优先传 api-index 里的 id；没有 id 时用 path + method 直接调。(SHIM)",
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "api-index.md 里列出的接口 id，优先使用" },
      method: { type: "string", enum: ["GET", "POST", "PUT", "PATCH", "DELETE"], description: "仅在没有 id 时使用" },
      path: { type: "string", description: "仅在没有 id 时使用，以 / 开头" },
      query: { type: "object" },
      body: { type: "object" },
      headers: { type: "object" },
    },
    required: [],
  },
};

const server = new Server({ name: "exoskeleton-mcp-shim", version: "0.0.0" }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [TOOL] }));
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  if (request.params.name !== "call_api") {
    return { content: [{ type: "text", text: "未知工具" }], isError: true };
  }
  return runCallApi(request.params.arguments ?? {}, config, apiIndex);
});

await server.connect(new StdioServerTransport());
