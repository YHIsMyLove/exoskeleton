import { createHash, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { searchCapabilities } from "@exoskeleton/capability-core";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { Bridge } from "./bridge.js";
import { type CapabilityIndex, type CapabilityIndexEntry, suggestIds } from "./capability-index.js";
import {
  createRateLimiter,
  DEFAULT_RATE_LIMIT_PER_MINUTE,
  errorCodeOf,
  summarizeParams,
  writeAudit,
} from "./security.js";

export const CALL_CAPABILITY_TOOL: Tool = {
  name: "call_capability",
  description:
    "调用地图页面上的一个能力。id 取自能力 wiki（index.md → domains/<domain>.md → apis/<id>.md），params 是该能力的具名参数对象。" +
    "可调用的 id 由服务端按用户本轮原话限定，模型无法改写；危险操作返回 NEEDS_CONFIRM + 一次性 confirmToken，" +
    "只能由用户在前端确认后由服务端调用 runConfirmed 执行——模型永远无法自行完成确认。",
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

/** 工具层错误码 → 文案；页面回执的 code 由 bridge 原样透传，不在此表。 */
export const TOOL_ERROR_TEXT = {
  NOT_ALLOWED: "不在本轮允许集内",
  NEEDS_CONFIRM: "需要用户确认后才能执行",
  INVALID_TOKEN: "确认 token 无效",
  INVALID_PARAMS: "参数被拒绝",
  RATE_LIMITED: "调用过于频繁",
} as const;

export type ToolErrorCode = keyof typeof TOOL_ERROR_TEXT;

function errorResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

function toolError(code: ToolErrorCode, detail: string): CallToolResult {
  return errorResult(`${code}: ${TOOL_ERROR_TEXT[code]}。${detail}`);
}

const KNOWN_KINDS = new Set(["readonly", "mutation", "destructive", "long_running"]);
const warnedKinds = new Set<string>();

/** 只认显式 readonly；缺失/未知 kind 不进只读兜底。 */
const isReadonly = (entry: CapabilityIndexEntry): boolean => entry.kind === "readonly";

/** 缺失/未知 kind 按 mutation 处理（宁可多拦）；每个 id 只打一条日志。 */
function warnUnknownKinds(entries: CapabilityIndexEntry[]): void {
  for (const entry of entries) {
    if (KNOWN_KINDS.has(entry.kind ?? "") || warnedKinds.has(entry.id)) continue;
    warnedKinds.add(entry.id);
    process.stderr.write(
      `[exo-cap-mcp] 能力 ${entry.id} 的 kind=${entry.kind ?? "(缺失)"}，按 mutation 处理\n`,
    );
  }
}

interface TurnAllowance {
  ids: Set<string>;
  /** true 表示检索零命中、退化为只读全集放行。 */
  readonlyFallback: boolean;
}

/**
 * 本轮允许集：用户原话命中几条就只放行几条。
 * 零命中时**不清空**白名单，退化为只读全集——否则用户换个说法就整个地图都调不动。
 */
function allowanceFor(index: CapabilityIndex, userText: string): TurnAllowance {
  const entries = [...index.byId.values()];
  warnUnknownKinds(entries);
  const hits = searchCapabilities(entries, userText);
  if (hits.length > 0) {
    return { ids: new Set(hits.map((hit) => hit.id)), readonlyFallback: false };
  }
  return {
    ids: new Set(entries.filter(isReadonly).map((entry) => entry.id)),
    readonlyFallback: true,
  };
}

/** 缺参由 index 的 required 字段判定。 */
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

/** NEEDS_CONFIRM 回执：前端卡片直接渲染；模型看得到 token，但没有任何入口能兑换它。 */
export interface NeedsConfirmPayload {
  code: "NEEDS_CONFIRM";
  name: string;
  id: string;
  paramsHash: string;
  confirmToken: string;
  expiresAt: number;
}

interface PendingConfirm {
  id: string;
  paramsHash: string;
  expiresAt: number;
  bridge: Bridge;
}

const DEFAULT_CONFIRM_TTL_MS = 8000; // 与 /app 的 8s 一致
const DEFAULT_CONFIRM_SWEEP_MS = 30_000;

/** 每次现读 env：TTL / 清理周期是运维/测试旋钮，进程起来后也允许改。 */
function readPositiveMs(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  const value = raw === undefined || raw === "" ? fallback : Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

const confirmTtlMs = (env: NodeJS.ProcessEnv): number =>
  readPositiveMs(env, "EXO_CONFIRM_TTL_MS", DEFAULT_CONFIRM_TTL_MS);

const confirmSweepMs = (env: NodeJS.ProcessEnv): number =>
  readPositiveMs(env, "EXO_CONFIRM_SWEEP_MS", DEFAULT_CONFIRM_SWEEP_MS);

/** 每分钟调用上限：正整数；非法值回落到默认 60。 */
function readPositiveInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  const value = raw === undefined || raw === "" ? fallback : Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** 键序无关的 JSON：同样的参数必须给出同样的指纹。 */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const fields = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`);
    return `{${fields.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const hashParams = (params: Record<string, unknown>): string =>
  createHash("sha256").update(stableJson(params)).digest("hex");

/** 没注入 bridge 也能构造，但任何调用都明确失败，绝不放行。 */
export const NO_BRIDGE: Bridge = {
  port: 0,
  call: () =>
    Promise.resolve({ ok: false, code: "INTERNAL", message: "未注入 bridge，无法下发页面" }),
  close: () => Promise.resolve(),
};

let defaultRuntime: ToolRuntime | undefined;

/** 绑定进程默认 runtime：createMcpServer 未显式传 runtime 时登记，供模块级 setTurnContext/runConfirmed 使用。 */
export function bindDefaultRuntime(runtime: ToolRuntime): void {
  defaultRuntime = runtime;
}

/** 第一个 server 还没建就调用模块级函数时，先造一个「无 bridge」默认实例，调用会被明确拒绝。 */
function defaultRuntimeOrCreate(): ToolRuntime {
  defaultRuntime ??= createToolRuntime(NO_BRIDGE, undefined);
  return defaultRuntime;
}

/**
 * 模块级便捷入口：只作用于「最近一次未显式传 runtime 的 createMcpServer」。
 * 进程内多实例请直接用 createToolRuntime 返回的实例方法，别用这两个。
 */
export function setTurnContext(userText: string): void {
  defaultRuntimeOrCreate().setTurnContext(userText);
}

export function runConfirmed(
  token: string,
  params?: Record<string, unknown>,
): Promise<CallToolResult> {
  return defaultRuntimeOrCreate().runConfirmed(token, params);
}

/**
 * 工具运行时：一个实例一份状态（本轮用户原话 + 待确认表），多实例并存互不影响。
 * 模型永远无法自行完成确认：它只能填 id/params，token 由服务端签发、只能经 runConfirmed 兑换。
 */
export interface ToolRuntime {
  /** 本轮用户原话。白名单唯一来源；模型只能填工具参数，写不到这里。 */
  setTurnContext(userText: string): void;
  /** 会话 id：只用于审计与限流分组，不参与任何放行判定。 */
  setSession(sessionId: string): void;
  /** 用户确认后由服务端调用：存在、未过期、未使用、paramsHash 一致才下发页面。 */
  runConfirmed(token: string, params?: Record<string, unknown>): Promise<CallToolResult>;
  /** 唯一工具入口：存在性 → 本轮白名单 → 参数 → 危险闸门 → 转发 WS → 拼回执。 */
  call(args: Record<string, unknown>): Promise<CallToolResult>;
  /** 清掉周期清理定时器与 pending 表；宿主关闭时调用，多实例不泄漏。 */
  close(): void;
  /** 当前待确认 token 数，测试与排查用。 */
  pendingCount(): number;
}

async function dispatch(
  bridge: Bridge,
  id: string,
  params: Record<string, unknown>,
): Promise<CallToolResult> {
  const reply = await bridge.call(id, params);
  if (!reply.ok) {
    const message = reply.message ?? `能力 ${id} 执行失败`;
    // 页面 code 原样透出，上层按 CODE 分支；老页面没有 code 时保持旧文案
    return errorResult(reply.code ? `${reply.code}: ${message}` : message);
  }
  const body = reply.result === undefined ? "" : `\n${JSON.stringify(reply.result)}`;
  return { content: [{ type: "text", text: `ok: ${id}${body}` }] };
}

export function createToolRuntime(
  bridge: Bridge,
  index: CapabilityIndex | undefined,
  env: NodeJS.ProcessEnv = process.env,
): ToolRuntime {
  let userText = "";
  let sessionId = "";
  const pending = new Map<string, PendingConfirm>();
  const rateLimit = readPositiveInt(
    env,
    "EXO_RATE_LIMIT_PER_MINUTE",
    DEFAULT_RATE_LIMIT_PER_MINUTE,
  );
  const limiter = createRateLimiter(rateLimit);
  // 子进程 MCP 模式下没有共享内存：chat server 把本轮原话写到这个文件，这里按 mtime 增量读。
  // 进程内模式照常走 setTurnContext，内存值优先——文件只是跨进程兜底。
  let fileMtimeMs = 0;
  let fileText = "";
  const readTurnFile = (): string => {
    const file = env.EXO_TURN_CONTEXT_FILE?.trim();
    if (!file) return "";
    try {
      const { mtimeMs } = statSync(file);
      if (mtimeMs !== fileMtimeMs) {
        fileText = readFileSync(file, "utf8").slice(0, 4096).trim();
        fileMtimeMs = mtimeMs;
      }
    } catch {
      // 文件还没写：沿用上一次的值（首轮为空 → 零命中兜底）
    }
    return fileText;
  };
  // 周期清理不靠请求驱动；unref 保证它不会吊住进程
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [token, record] of pending) if (record.expiresAt <= now) pending.delete(token);
    limiter.prune();
  }, confirmSweepMs(env));
  sweeper.unref();

  const issueConfirm = (
    entry: CapabilityIndexEntry,
    params: Record<string, unknown>,
  ): CallToolResult => {
    const now = Date.now();
    const payload: NeedsConfirmPayload = {
      code: "NEEDS_CONFIRM",
      name: entry.name,
      id: entry.id,
      paramsHash: hashParams(params),
      confirmToken: randomBytes(24).toString("base64url"),
      expiresAt: now + confirmTtlMs(env),
    };
    pending.set(payload.confirmToken, {
      id: entry.id,
      paramsHash: payload.paramsHash,
      expiresAt: payload.expiresAt,
      bridge,
    });
    return errorResult(JSON.stringify(payload));
  };

  const runConfirmedInner = async (
    token: string,
    params: Record<string, unknown> = {},
  ): Promise<CallToolResult> => {
    const record = pending.get(token);
    // 一次性：先作废再校验，猜错 / 重放都不给第二次机会
    if (record) pending.delete(token);
    if (!record) return toolError("INVALID_TOKEN", "token 不存在、已使用或已过期。");
    if (Date.now() > record.expiresAt) return toolError("INVALID_TOKEN", "token 已过期。");
    if (hashParams(params) !== record.paramsHash) {
      return toolError("INVALID_TOKEN", "参数与确认时不一致（paramsHash 不符）。");
    }
    return dispatch(record.bridge, record.id, params);
  };

  /** 审计包一层：成功/失败、耗时、错误码都记；上报失败绝不影响调用结果。 */
  const audit = (
    source: "mcp" | "confirm",
    id: string,
    params: Record<string, unknown>,
    startedAt: number,
    result: CallToolResult,
  ): void => {
    writeAudit(env, {
      time: new Date().toISOString(),
      session: sessionId || "-",
      source,
      id: id || "-",
      params: summarizeParams(params),
      ok: result.isError !== true,
      durationMs: Date.now() - startedAt,
      error: errorCodeOf(result),
    });
  };

  const runConfirmed = async (
    token: string,
    params: Record<string, unknown> = {},
  ): Promise<CallToolResult> => {
    const startedAt = Date.now();
    const id = pending.get(token)?.id ?? "-";
    const result = await runConfirmedInner(token, params);
    audit("confirm", id, params, startedAt, result);
    return result;
  };

  const callInner = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const id = typeof args.id === "string" ? args.id.trim() : "";
    if (id === "") return errorResult("缺少参数：id。请从能力 wiki 里取一个能力 id。");
    if (index === undefined) {
      return toolError("NOT_ALLOWED", "未加载能力索引，拒绝一切能力调用。");
    }

    const entry = index.byId.get(id);
    if (!entry) {
      // 大小写写错是最常见的一种「假不存在」，顺手给出最多 3 个候选
      return errorResult(
        `能力 id 不存在：${id}。只能使用 wiki 中列出的 id（注意大小写）。候选：${suggestIds(index, id).join("、")}`,
      );
    }

    // 本轮检索闸门：默认按用户原话限定可调 id。
    // EXO_TURN_GATE=off 时只保留「id 必须存在于索引」+ 危险确认，模糊指代交给模型
    // （2026-11-26 真机：「加载西峰区倾斜」关键词检索为空，模型已正确 layer_tree→layer_load
    //  却被只读兜底拦掉）。
    if ((env.EXO_TURN_GATE ?? "search") !== "off") {
      const allowance = allowanceFor(index, userText || readTurnFile());
      if (!allowance.ids.has(id)) {
        return toolError(
          "NOT_ALLOWED",
          allowance.readonlyFallback
            ? "本轮未检索到相关能力，仅允许只读操作。"
            : `本轮用户原话只放行：${[...allowance.ids].join("、")}。`,
        );
      }
    }

    const params = readParams(args.params);
    if (!params) return errorResult('params 必须是对象，例如 {"delta": 2}');

    // params 白名单：未声明的键直接拒绝，页面不会收到「凭空多出来的已确认参数」
    const declared = new Set(entry.params.map((param) => param.name));
    const unknown = Object.keys(params).filter((key) => !declared.has(key));
    if (unknown.length > 0) {
      return toolError(
        "INVALID_PARAMS",
        `能力 ${id} 未声明的参数：${unknown.join("、")}；未下发页面。`,
      );
    }

    const missing = missingParams(index, id, params);
    if (missing.length > 0) return errorResult(`缺少参数：${missing.join("、")}`);

    // 危险闸门：显式 danger 优先，camera_* 前缀也不再豁免
    if (entry.danger === true || entry.kind === "destructive") {
      return issueConfirm(entry, params);
    }

    return dispatch(bridge, id, params);
  };
  const call = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const startedAt = Date.now();
    const id = typeof args.id === "string" ? args.id.trim() : "";
    const params = readParams(args.params) ?? {};
    // 每会话每分钟上限；拿不到会话就按来源兜底，避免所有匿名调用共用一个桶
    const bucket = sessionId ? `session:${sessionId}` : "source:mcp";
    const result = limiter.tryAcquire(bucket)
      ? await callInner(args)
      : toolError("RATE_LIMITED", `每分钟最多 ${rateLimit} 次调用，请稍后再试。`);
    audit("mcp", id, params, startedAt, result);
    return result;
  };

  return {
    setTurnContext: (text) => {
      userText = text;
    },
    setSession: (id) => {
      sessionId = id.trim();
    },
    runConfirmed,
    call,
    close: () => {
      clearInterval(sweeper);
      pending.clear();
    },
    pendingCount: () => pending.size,
  };
}
