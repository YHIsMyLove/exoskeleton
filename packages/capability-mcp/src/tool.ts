import { searchCapabilities } from "@exoskeleton/capability-core";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { Bridge } from "./bridge.js";
import { type CapabilityIndex, type CapabilityIndexEntry, suggestIds } from "./capability-index.js";

export const CALL_CAPABILITY_TOOL: Tool = {
  name: "call_capability",
  description:
    "调用地图页面上的一个能力。id 取自能力 wiki（index.md → domains/<domain>.md → apis/<id>.md），params 是该能力的具名参数对象。" +
    "query 原样传入用户本轮的话，工具据此限定可调用的能力；危险操作返回 NEEDS_CONFIRM，用户确认后带 confirmed:true 重放。",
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
      query: {
        type: "string",
        description: "用户本轮原话，原样传入；不传按空串处理（只放行默认集）",
      },
      confirmed: {
        type: "boolean",
        description: "危险操作经用户确认后传 true 重放；未确认不要传",
      },
    },
  },
};

/** 工具层错误码 → 文案；页面回执的 code 由 bridge 原样透传，不在此表。 */
export const TOOL_ERROR_TEXT = {
  NOT_ALLOWED: "不在本轮允许集内",
  NEEDS_CONFIRM: "需要用户确认后才能执行",
} as const;

export type ToolErrorCode = keyof typeof TOOL_ERROR_TEXT;

function errorResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

function toolError(code: ToolErrorCode, detail: string): CallToolResult {
  return errorResult(`${code}: ${TOOL_ERROR_TEXT[code]}。${detail}`);
}

/** 免确认白名单（照 /app 实际策略）：camera_* / query_* 与读类、交互入口不需要二次确认。 */
const NO_CONFIRM_PREFIXES = ["camera_", "query_"];
const NO_CONFIRM_IDS = new Set([
  "layer_list",
  "layer_get_visible",
  "draw_start",
  "draw_get_result",
  "draw_export_geojson",
  "measure_start",
  "measure_get_result",
  "data_list",
  "data_detail",
]);

const isNoConfirm = (id: string): boolean =>
  NO_CONFIRM_PREFIXES.some((prefix) => id.startsWith(prefix)) || NO_CONFIRM_IDS.has(id);

/** spec 约定 kind 缺省视为 readonly。 */
const isReadonly = (entry: CapabilityIndexEntry): boolean =>
  entry.kind === undefined || entry.kind === "readonly";

interface TurnAllowance {
  ids: Set<string>;
  /** true 表示检索零命中、退化为只读全集放行。 */
  readonlyFallback: boolean;
}

/**
 * 本轮允许集：query 命中几条就只放行几条。
 * 零命中时**不清空**白名单，退化为只读全集——否则用户换个说法就整个地图都调不动。
 */
function allowanceFor(index: CapabilityIndex, query: string): TurnAllowance {
  const entries = [...index.byId.values()];
  const hits = searchCapabilities(entries, query);
  if (hits.length > 0) {
    return { ids: new Set(hits.map((hit) => hit.id)), readonlyFallback: false };
  }
  return {
    ids: new Set(entries.filter(isReadonly).map((entry) => entry.id)),
    readonlyFallback: true,
  };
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

/**
 * 唯一工具入口：存在性 → 本轮白名单 → 参数 → 危险闸门 → 转发 WS → 拼回执。
 * 任何异常都转成 isError，绝不外抛。
 */
export async function runCallCapability(
  args: Record<string, unknown>,
  bridge: Bridge,
  index?: CapabilityIndex,
): Promise<CallToolResult> {
  const id = typeof args.id === "string" ? args.id.trim() : "";
  if (id === "") return errorResult("缺少参数：id。请从能力 wiki 里取一个能力 id。");

  const entry = index?.byId.get(id);
  if (index && !entry) {
    // 大小写写错是最常见的一种「假不存在」，顺手给出最多 3 个候选
    return errorResult(
      `能力 id 不存在：${id}。只能使用 wiki 中列出的 id（注意大小写）。候选：${suggestIds(index, id).join("、")}`,
    );
  }

  if (index) {
    const query = typeof args.query === "string" ? args.query : "";
    const allowance = allowanceFor(index, query);
    if (!allowance.ids.has(id)) {
      return toolError(
        "NOT_ALLOWED",
        allowance.readonlyFallback
          ? "本轮未检索到相关能力，仅允许只读操作；重试时请把用户原话放进 query。"
          : `本轮 query=「${query}」只放行：${[...allowance.ids].join("、")}。`,
      );
    }
  }

  const params = readParams(args.params);
  if (!params) return errorResult('params 必须是对象，例如 {"delta": 2}');

  if (index && entry) {
    const missing = missingParams(index, id, params);
    if (missing.length > 0) return errorResult(`缺少参数：${missing.join("、")}`);

    // 危险闸门：danger / destructive 一律先问，未确认不下发页面
    if (!isNoConfirm(id) && (entry.danger === true || entry.kind === "destructive")) {
      if (args.confirmed !== true) {
        return toolError(
          "NEEDS_CONFIRM",
          `「${entry.name}」会改变地图状态（danger/destructive），未下发页面；用户确认后以 confirmed:true 重放。`,
        );
      }
    }
  }

  const reply = await bridge.call(id, params);
  if (!reply.ok) {
    const message = reply.message ?? `能力 ${id} 执行失败`;
    // 页面 code 原样透出，上层按 CODE 分支；老页面没有 code 时保持旧文案
    return errorResult(reply.code ? `${reply.code}: ${message}` : message);
  }
  const body = reply.result === undefined ? "" : `\n${JSON.stringify(reply.result)}`;
  return { content: [{ type: "text", text: `ok: ${id}${body}` }] };
}
