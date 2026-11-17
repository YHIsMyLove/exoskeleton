import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { Bridge } from "./bridge.js";
import { type CapabilityIndex, suggestIds } from "./capability-index.js";

export const CALL_CAPABILITY_TOOL: Tool = {
  name: "call_capability",
  description:
    "调用地图页面上的一个能力。id 取自能力 wiki（index.md → domains/<domain>.md → apis/<id>.md），params 是该能力的具名参数对象。",
  // llama.cpp 的 schema→grammar 编译器只认保守子集：不要 anyOf、不要 type 数组、required 整字段不写
  inputSchema: {
    type: "object",
    properties: {
      id: {
        type: "string",
        description: "能力 id，例如 zoom_in；必须来自能力 wiki，编造的 id 会直接报错",
      },
      params: {
        type: "object",
        description: '能力参数，可选；键名与该能力声明的参数同名，例如 {"delta": 2}',
      },
    },
  },
};

function errorResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

/** 缺参由 index 的 required 字段判定；没有 index 时跳过（无法得知哪个必填）。 */
function missingParams(
  index: CapabilityIndex,
  id: string,
  params: Record<string, unknown>,
): string[] {
  const entry = index.byId.get(id);
  if (!entry) return [];
  return entry.params
    .filter((param) => param.required)
    .map((param) => param.name)
    .filter((name) => params[name] === undefined || params[name] === null || params[name] === "");
}

function readParams(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return {};
  return typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** 唯一工具入口：校验 → 转发 WS → 把页面回执折成工具结果。任何异常都转成 isError，绝不外抛。 */
export async function runCallCapability(
  args: Record<string, unknown>,
  bridge: Bridge,
  index?: CapabilityIndex,
): Promise<CallToolResult> {
  const id = typeof args.id === "string" ? args.id.trim() : "";
  if (id === "") return errorResult("缺少参数：id。请从能力 wiki 里取一个能力 id。");

  if (index && !index.byId.has(id)) {
    // 大小写写错是最常见的一种「假不存在」，顺手给出最多 3 个候选
    return errorResult(
      `能力 id 不存在：${id}。只能使用 wiki 中列出的 id（注意大小写）。候选：${suggestIds(index, id).join("、")}`,
    );
  }

  const params = readParams(args.params);
  if (!params) return errorResult('params 必须是对象，例如 {"delta": 2}');

  if (index) {
    const missing = missingParams(index, id, params);
    if (missing.length > 0) return errorResult(`缺少参数：${missing.join("、")}`);
  }

  const reply = await bridge.call(id, params);
  if (!reply.ok) return errorResult(reply.message ?? `能力 ${id} 执行失败`);
  const body = reply.result === undefined ? "" : `\n${JSON.stringify(reply.result)}`;
  return { content: [{ type: "text", text: `ok: ${id}${body}` }] };
}
