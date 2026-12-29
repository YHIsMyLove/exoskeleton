import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { searchCapabilities } from "@exoskeleton/capability-core";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { AuditActor, AuditDecision, AuditRecordFields, AuditSink } from "./audit.js";
import { createAuditRecord, createAuditSink } from "./audit.js";
import type { Bridge } from "./bridge.js";
import {
  type CapabilityIndex,
  type CapabilityIndexEntry,
  resolveCapabilityId,
  suggestIds,
} from "./capability-index.js";
import {
  createRateLimiter as createCapabilityRateLimiter,
  type ExposureLevel,
  exposureLevel,
  isDenied,
  policyMode,
} from "./policy.js";
import {
  createRateLimiter as createSessionRateLimiter,
  DEFAULT_RATE_LIMIT_PER_MINUTE,
  errorCodeOf,
} from "./security.js";

export const CALL_CAPABILITY_TOOL: Tool = {
  name: "call_capability",
  description:
    "【宿主内部工具，不对外暴露】调用地图页面上的一个能力。id 取自能力 wiki（index.md → domains/<domain>.md → apis/<id>.md），params 是该能力的具名参数对象。" +
    "可调用的 id 由服务端按用户本轮原话限定，模型无法改写；读操作自动放行，写操作返回 NEEDS_CONFIRM + 一次性 confirmToken，" +
    "破坏性操作额外要求原样回传 receipt；token 只能由用户在前端确认后由服务端调用 runConfirmed 执行——模型永远无法自行完成确认。",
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
  INVALID_RECEIPT: "破坏性操作回执无效",
  INVALID_PARAMS: "参数被拒绝",
  RATE_LIMITED: "超过调用频率上限",
  APPROVAL_DENIED: "策略禁止执行",
  AUDIT_UNAVAILABLE: "审计不可用，操作未执行",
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
 * 本轮允许集：写能力只放行用户原话命中的；只读能力始终并入（辅助查询如地理编码、
 * 读视角不会改页面状态，且零命中时本来就退化为只读全集，不能因命中写能力反而把辅助只读拦掉）。
 */
function allowanceFor(index: CapabilityIndex, userText: string): TurnAllowance {
  const entries = [...index.byId.values()];
  warnUnknownKinds(entries);
  const readonlyIds = entries.filter(isReadonly).map((entry) => entry.id);
  const hits = searchCapabilities(entries, userText);
  if (hits.length > 0) {
    return {
      ids: new Set([...hits.map((hit) => hit.id), ...readonlyIds]),
      readonlyFallback: false,
    };
  }
  return { ids: new Set(readonlyIds), readonlyFallback: true };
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
  /** write=普通写入；destructive=破坏性，执行时还必须回传 receipt。 */
  level: "write" | "destructive";
  name: string;
  id: string;
  paramsHash: string;
  confirmToken: string;
  expiresAt: number;
  /** 破坏性操作的人工确认回执；前端必须原样回传给 /api/confirm。 */
  receipt?: string;
}

interface PendingConfirm {
  id: string;
  level: "write" | "destructive";
  receipt?: string;
  paramsHash: string;
  expiresAt: number;
  bridge: Bridge;
  /** 签发时的会话归属：确认执行时沿用它做限流/审计兜底，不读后续被覆盖的全局值。 */
  sessionId: string;
  threadId?: string;
}

/** 人工确认 token 默认有效期：留够阅读与点击时间（原 8s 常来不及点就过期）。 */
const DEFAULT_CONFIRM_TTL_MS = 120_000;
const DEFAULT_CONFIRM_SWEEP_MS = 30_000;
/** 单能力每分钟默认配额；默认 0 = 关闭（默认只跑会话级限流），显式设置 EXO_RATE_LIMIT_PER_MIN 才开启。 */
const DEFAULT_RATE_LIMIT_PER_MIN = 0;

/** 每次现读 env：TTL / 清理周期是运维/测试旋钮，进程起来后也允许改。 */
function readPositiveMs(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  const value = raw === undefined || raw === "" ? fallback : Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** 限流配额允许 0（关闭限流），非法值回落到默认。 */
function readNonNegativeInt(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 0 ? value : fallback;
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
  opts?: ConfirmOptions,
): Promise<CallToolResult> {
  return defaultRuntimeOrCreate().runConfirmed(token, params, opts);
}

/** 人工确认时由宿主补充：决策人、破坏性回执与审计 threadId。 */
export interface ConfirmOptions {
  /** 审计里的决策人，默认 "user"；HTTP 层应传 `user:<sessionId>`。 */
  actor?: string;
  /** destructive 必须原样回传签发时给出的 receipt。 */
  receipt?: string;
  /** AG-UI 线程 id；审计按 threadId 检索时使用，MCP 直连可缺省。 */
  threadId?: string;
  /** true 表示前端「跳过确认」自动触发；审计 actor 追加 :auto 且摘要注明，与人点区分。 */
  auto?: boolean;
}

/** 运行时构造选项：测试注入审计 sink / 限流时钟。 */
export interface ToolRuntimeOptions {
  audit?: AuditSink;
  now?: () => number;
}

/** 工具运行时单次调用的隔离上下文（经 AsyncLocalStorage 传递，不跨并发请求共享可变变量）。 */
export interface RuntimeTurnContext {
  userText?: string;
  sessionId?: string;
  threadId?: string;
  source?: "mcp" | "confirm";
}

/**
 * 工具运行时：一个实例一份待确认表；轮次上下文默认按调用链隔离。
 * 直接顺序调用 setTurnContext/setSession 仍写实例兜底值（兼容旧用法），
 * 并发宿主请用 `runWithContext(ctx, () => runtime.call(...))` 或宿主的单活跃 run 闸门。
 */
export interface ToolRuntime {
  /** 本轮用户原话。白名单唯一来源；模型只能填工具参数，写不到这里。 */
  setTurnContext(userText: string): void;
  /** 会话 id：只用于审计与会话级限流分组，不参与任何放行判定。 */
  setSession(sessionId: string): void;
  /** AG-UI 线程 id：只用于审计（按 threadId 检索），不参与任何放行判定。 */
  setThreadId(threadId: string): void;
  /** 在隔离上下文里执行一段调用（内部所有 call/runConfirmed 继承该上下文）。 */
  runWithContext<T>(ctx: RuntimeTurnContext, fn: () => Promise<T>): Promise<T>;
  /** 用户确认后由服务端调用：存在、未过期、未使用、paramsHash 一致、破坏性回执一致才下发页面。 */
  runConfirmed(
    token: string,
    params?: Record<string, unknown>,
    opts?: ConfirmOptions,
  ): Promise<CallToolResult>;
  /** 用户拒绝时由服务端调用：作废 token、不执行，只落一条 rejected/expired 审计。 */
  rejectConfirmed(token: string, opts?: ConfirmOptions): boolean;
  /** 唯一工具入口：存在性 → 本轮白名单 → 参数 → 会话/能力限流 → 三级闸门 → 转发 WS → 拼回执。 */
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

/** bridge 自身抛错也要变成可审计的回执，不能让调用路径静默中断。 */
async function safeDispatch(
  bridge: Bridge,
  id: string,
  params: Record<string, unknown>,
): Promise<CallToolResult> {
  try {
    return await dispatch(bridge, id, params);
  } catch (error: unknown) {
    return errorResult(`INTERNAL: ${error instanceof Error ? error.message : String(error)}`);
  }
}

interface ResolvedTurnScope {
  userText: string;
  sessionId: string;
  threadId: string;
  source: "mcp" | "confirm";
  startedAt: number;
}

export function createToolRuntime(
  bridge: Bridge,
  index: CapabilityIndex | undefined,
  env: NodeJS.ProcessEnv = process.env,
  options: ToolRuntimeOptions = {},
): ToolRuntime {
  /** 顺序调用 set* 的实例兜底值；并发调用通过 ALS 快照隔离，不读写这里的引用。 */
  const fallbackScope: ResolvedTurnScope = {
    userText: "",
    sessionId: "",
    threadId: "",
    source: "mcp",
    startedAt: Date.now(),
  };
  const als = new AsyncLocalStorage<ResolvedTurnScope>();
  const currentScope = (): ResolvedTurnScope => als.getStore() ?? fallbackScope;
  const pending = new Map<string, PendingConfirm>();
  // 两套限流并存：默认只启用会话级（EXO_RATE_LIMIT_PER_MINUTE，默认 60）；
  // 能力级（EXO_RATE_LIMIT_PER_MIN）默认关闭（0），显式配置才开启，两套契约各有测试覆盖。
  const sessionRateLimit = readPositiveInt(
    env,
    "EXO_RATE_LIMIT_PER_MINUTE",
    DEFAULT_RATE_LIMIT_PER_MINUTE,
  );
  const sessionLimiter = createSessionRateLimiter(sessionRateLimit);
  const capabilityRateLimit = readNonNegativeInt(
    env,
    "EXO_RATE_LIMIT_PER_MIN",
    DEFAULT_RATE_LIMIT_PER_MIN,
  );
  const capabilityLimiter = createCapabilityRateLimiter(
    capabilityRateLimit,
    60_000,
    options.now ?? Date.now,
  );
  // 注入 sink 优先（gateway 的日文件）；否则按 EXO_AUDIT_LOG 追加或只写 stderr。
  // 记录在 createAuditRecord 里已脱敏，sink 不再二次处理。
  const audit: AuditSink =
    options.audit ?? createAuditSink({ file: env.EXO_AUDIT_LOG?.trim() || undefined });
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
    sessionLimiter.prune();
  }, confirmSweepMs(env));
  sweeper.unref();

  const elapsedMs = (): number => Math.max(0, Date.now() - currentScope().startedAt);
  const approvalIdOf = (token: string): string =>
    `sha256:${createHash("sha256").update(token).digest("hex")}`;

  /**
   * 写一条审计；返回 false 表示没写成且需要 fail-closed。
   * read 审计失败只告警；EXO_AUDIT_FAIL_OPEN=1 时所有等级都继续（紧急恢复用）。
   */
  const emitAudit = (fields: AuditRecordFields): boolean => {
    const scope = currentScope();
    const effectiveThread = fields.threadId ?? (scope.threadId === "" ? undefined : scope.threadId);
    const record = createAuditRecord({
      ...fields,
      ...(effectiveThread === undefined ? {} : { threadId: effectiveThread }),
      source: fields.source ?? scope.source,
      result: { durationMs: elapsedMs(), ...fields.result },
    });
    try {
      audit(record);
      return true;
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      process.stderr.write(`[exo-audit] 写审计失败（${fields.operation}）：${reason}\n`);
      return fields.level === "read" || env.EXO_AUDIT_FAIL_OPEN === "1";
    }
  };

  const auditUnavailable = (): CallToolResult =>
    toolError("AUDIT_UNAVAILABLE", "审计写入失败，本次操作未执行。");

  const detailOf = (reply: CallToolResult): string =>
    reply.content
      .map((part) => (part.type === "text" ? (part.text ?? "") : ""))
      .join(" ")
      .slice(0, 500);

  const paramsOf = (input: unknown): Record<string, unknown> | undefined =>
    typeof input === "object" && input !== null && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : undefined;

  /** 拒绝类决策统一走这里：写审计失败时按 level 决定是否拦下本次调用。 */
  const deny = (
    operation: string,
    input: unknown,
    level: ExposureLevel,
    code: string,
    detail: string,
    reply: CallToolResult,
  ): CallToolResult => {
    const written = emitAudit({
      actor: { kind: "policy" },
      decision: "denied",
      operation,
      level,
      input: { params: paramsOf(input) },
      result: { ok: false, code, summary: detail },
    });
    return written ? reply : auditUnavailable();
  };

  const auditReply = (
    actor: AuditActor,
    decision: AuditDecision,
    operation: string,
    input: unknown,
    level: ExposureLevel,
    reply: CallToolResult,
    approvalId?: string,
  ): boolean =>
    emitAudit({
      actor,
      decision,
      operation,
      level,
      input: { params: paramsOf(input) },
      result: { ok: reply.isError !== true, code: errorCodeOf(reply), summary: detailOf(reply) },
      ...(approvalId === undefined ? {} : { approvalId }),
    });

  /** destructive 回执：前端必须原样回传，证明用户看到的是「不可撤销」的同一份操作。 */
  const receiptFor = (entry: CapabilityIndexEntry, params: Record<string, unknown>): string =>
    `${entry.name}（${entry.id}）不可撤销，参数：${stableJson(params)}`;

  const issueConfirm = (
    entry: CapabilityIndexEntry,
    params: Record<string, unknown>,
    level: "write" | "destructive",
  ): CallToolResult => {
    const now = Date.now();
    const receipt = level === "destructive" ? receiptFor(entry, params) : undefined;
    const payload: NeedsConfirmPayload = {
      code: "NEEDS_CONFIRM",
      level,
      name: entry.name,
      id: entry.id,
      paramsHash: hashParams(params),
      confirmToken: randomBytes(24).toString("base64url"),
      expiresAt: now + confirmTtlMs(env),
      ...(receipt === undefined ? {} : { receipt }),
    };
    const scope = currentScope();
    pending.set(payload.confirmToken, {
      id: entry.id,
      level,
      ...(receipt === undefined ? {} : { receipt }),
      paramsHash: payload.paramsHash,
      expiresAt: payload.expiresAt,
      bridge,
      sessionId: scope.sessionId,
      ...(scope.threadId === "" ? {} : { threadId: scope.threadId }),
    });
    const written = emitAudit({
      actor: { kind: "policy" },
      decision: "pending",
      operation: entry.id,
      level,
      input: { params },
      result: {
        ok: false,
        code: "NEEDS_CONFIRM",
        summary: receipt === undefined ? `等待用户确认：${entry.name}` : receipt,
      },
      approvalId: approvalIdOf(payload.confirmToken),
    });
    if (!written) {
      // 审计没落成的 token 不能留在表里：否则用户确认后执行的是一次没有 pending 留痕的操作
      pending.delete(payload.confirmToken);
      return auditUnavailable();
    }
    return errorResult(JSON.stringify(payload));
  };

  const runConfirmedInner = async (
    token: string,
    params: Record<string, unknown> = {},
    opts: ConfirmOptions = {},
  ): Promise<CallToolResult> => {
    const actor: AuditActor = {
      kind: "user",
      id: opts.auto ? `${opts.actor ?? "user"}:auto` : (opts.actor ?? "user"),
    };
    const found = pending.get(token);
    // 一次性：先作废再校验，猜错 / 重放都不给第二次机会
    if (found) pending.delete(token);
    const operation = found?.id ?? "";
    const level: ExposureLevel = found?.level ?? "write";
    const approvalId = found === undefined ? undefined : approvalIdOf(token);
    const auditThreadId = opts.threadId ?? found?.threadId;
    /** 拒绝/过期/参数不符都留痕；写不成审计时 fail-closed。 */
    const rejected = (
      code: ToolErrorCode,
      detail: string,
      decision: AuditDecision = "rejected",
    ): CallToolResult => {
      const written = emitAudit({
        actor,
        decision,
        operation,
        level,
        input: { params },
        result: { ok: false, code, summary: detail },
        ...(approvalId === undefined ? {} : { approvalId }),
        ...(auditThreadId === undefined ? {} : { threadId: auditThreadId }),
      });
      return written ? toolError(code, detail) : auditUnavailable();
    };
    if (!found) return rejected("INVALID_TOKEN", "token 不存在、已使用或已过期。", "denied");
    if (Date.now() > found.expiresAt) return rejected("INVALID_TOKEN", "token 已过期。", "expired");
    if (hashParams(params) !== found.paramsHash) {
      return rejected("INVALID_TOKEN", "参数与确认时不一致（paramsHash 不符）。");
    }
    if (found.level === "destructive" && opts.receipt !== found.receipt) {
      return rejected("INVALID_RECEIPT", "破坏性操作必须回传签发时的 receipt。");
    }
    // 执行前先落 approved：写不成时按 fail-closed 拦下，页面不会收到未留痕的破坏性操作
    const approved = emitAudit({
      actor,
      decision: "approved",
      operation: found.id,
      level,
      input: { params },
      result: {
        ok: false,
        code: "EXECUTING",
        summary: opts.auto ? "自动确认（跳过确认模式），开始执行" : "用户已确认，开始执行",
      },
      ...(approvalId === undefined ? {} : { approvalId }),
      ...(auditThreadId === undefined ? {} : { threadId: auditThreadId }),
    });
    if (!approved) return auditUnavailable();
    const reply = await safeDispatch(found.bridge, found.id, params);
    // 审计会话归属跟随 token 签发时的 sessionId，不随其他并发会话漂移
    als.run(
      {
        ...currentScope(),
        sessionId: found.sessionId || currentScope().sessionId,
        ...(auditThreadId === undefined ? {} : { threadId: auditThreadId }),
      },
      () => auditReply(actor, "approved", found.id, params, level, reply, approvalId),
    );
    return reply;
  };

  /** 审计由 runConfirmedInner 内部各决策点记录，这里只切入口标识与计时（ALS 隔离）。 */
  const runConfirmed = async (
    token: string,
    params: Record<string, unknown> = {},
    opts: ConfirmOptions = {},
  ): Promise<CallToolResult> => {
    const base = currentScope();
    return als.run(
      {
        ...base,
        source: "confirm",
        startedAt: Date.now(),
        ...(opts.threadId === undefined ? {} : { threadId: opts.threadId }),
      },
      () => runConfirmedInner(token, params, opts),
    );
  };

  /**
   * 用户拒绝/取消审批：作废 token、不执行，只留一条审计。
   * 返回 false 表示审计没写成（调用方可提示，但拒绝本身已经生效）。
   */
  const rejectConfirmed = (token: string, opts: ConfirmOptions = {}): boolean => {
    const found = pending.get(token);
    if (found) pending.delete(token);
    const expired = found !== undefined && Date.now() > found.expiresAt;
    const auditThreadId = opts.threadId ?? found?.threadId;
    return emitAudit({
      actor: {
        kind: "user",
        id: opts.auto ? `${opts.actor ?? "user"}:auto` : (opts.actor ?? "user"),
      },
      decision: expired ? "expired" : "rejected",
      operation: found?.id ?? "",
      level: found?.level ?? "write",
      input: {},
      result: {
        ok: false,
        code: expired ? "EXPIRED" : "REJECTED",
        summary: expired
          ? "token 已过期，未执行"
          : opts.auto
            ? "自动取消审批（跳过确认模式关闭/中断），未执行"
            : "用户拒绝执行",
      },
      ...(found === undefined ? {} : { approvalId: approvalIdOf(token) }),
      ...(auditThreadId === undefined ? {} : { threadId: auditThreadId }),
    });
  };

  const callInner = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const rawId = typeof args.id === "string" ? args.id.trim() : "";
    // 别名：旧 id → 新 id（registry 的 aliasOf）。解析在闸门之前，
    // 后续白名单/参数校验/页面下发/审计 operation 都用解析后的 id（与实际执行一致）。
    const id =
      rawId === "" || index === undefined ? rawId : (resolveCapabilityId(index, rawId) ?? rawId);
    const input = typeof args.params === "object" && args.params !== null ? args.params : {};
    if (id === "") {
      return deny(
        "",
        input,
        "write",
        "MISSING_ID",
        "缺少参数：id",
        errorResult("缺少参数：id。请从能力 wiki 里取一个能力 id。"),
      );
    }
    if (index === undefined) {
      return deny(
        id,
        input,
        "write",
        "NOT_ALLOWED",
        "未加载能力索引",
        toolError("NOT_ALLOWED", "未加载能力索引，拒绝一切能力调用。"),
      );
    }

    const entry = index.byId.get(id);
    if (!entry) {
      // 大小写写错是最常见的一种「假不存在」，顺手给出最多 3 个候选
      return deny(
        id,
        input,
        "write",
        "NOT_FOUND",
        `能力 id 不存在：${id}`,
        errorResult(
          `能力 id 不存在：${id}。只能使用 wiki 中列出的 id（注意大小写）。候选：${suggestIds(index, id).join("、")}`,
        ),
      );
    }
    const mode = policyMode(env);
    const level = exposureLevel(entry, mode);
    // descriptor 的 approval:"deny" 永远优先；legacy 模式不读该字段（退回 M0 行为）
    if (isDenied(entry, mode)) {
      return deny(
        id,
        input,
        level,
        "APPROVAL_DENIED",
        "descriptor 声明 approval=deny",
        toolError("APPROVAL_DENIED", "该能力被策略禁止调用。"),
      );
    }

    // 默认放开：只保留「id 必须存在于索引」+ 三级闸门（只读直通、写需确认、破坏性要回执）。
    // 关键词检索闸门过于脆弱（「连线/画出来」检索不到 geometry_load 就整类写能力被拦），
    // 仅严格部署显式设置 EXO_TURN_GATE=search 时才启用本轮原话白名单。
    if ((env.EXO_TURN_GATE ?? "").trim().toLowerCase() === "search") {
      const userText = currentScope().userText;
      const allowance = allowanceFor(index, userText || readTurnFile());
      if (!allowance.ids.has(id)) {
        return deny(
          id,
          input,
          level,
          "NOT_ALLOWED",
          allowance.readonlyFallback ? "本轮仅允许只读操作" : "不在本轮允许集内",
          toolError(
            "NOT_ALLOWED",
            allowance.readonlyFallback
              ? "本轮未检索到相关能力，仅允许只读操作。"
              : `本轮用户原话只放行：${[...allowance.ids].join("、")}。`,
          ),
        );
      }
    }

    const params = readParams(args.params);
    if (!params) {
      return deny(
        id,
        input,
        level,
        "INVALID_PARAMS",
        "params 必须是对象",
        errorResult('params 必须是对象，例如 {"delta": 2}'),
      );
    }

    // params 白名单：未声明的键直接拒绝，页面不会收到「凭空多出来的已确认参数」
    const declared = new Set(entry.params.map((param) => param.name));
    const unknown = Object.keys(params).filter((key) => !declared.has(key));
    if (unknown.length > 0) {
      return deny(
        id,
        params,
        level,
        "INVALID_PARAMS",
        `未声明的参数：${unknown.join("、")}`,
        toolError("INVALID_PARAMS", `能力 ${id} 未声明的参数：${unknown.join("、")}；未下发页面。`),
      );
    }

    const missing = missingParams(index, id, params);
    if (missing.length > 0) {
      return deny(
        id,
        params,
        level,
        "INVALID_PARAMS",
        `缺少参数：${missing.join("、")}`,
        errorResult(`缺少参数：${missing.join("、")}`),
      );
    }

    // 能力级限流先于签发 token：写操作也不能靠刷请求堆 pending 表
    // 桶键带调用方（会话/来源）：同一能力被不同会话使用时互不挤占
    if (!capabilityLimiter.take(`${currentScope().sessionId || "source:mcp"}:${id}`)) {
      return deny(
        id,
        params,
        level,
        "RATE_LIMITED",
        `超过每分钟 ${capabilityRateLimit} 次`,
        toolError("RATE_LIMITED", `能力 ${id} 每分钟最多 ${capabilityRateLimit} 次，请稍后再试。`),
      );
    }

    // 只读自动放行；写操作签发确认 token；破坏性额外要求一次性回执
    if (level === "read") {
      const reply = await safeDispatch(bridge, id, params);
      // read 审计失败只告警（emitAudit 内已记录），不阻断只读调用
      auditReply({ kind: "policy" }, "auto", id, params, level, reply);
      return reply;
    }
    return issueConfirm(entry, params, level);
  };
  const runCall = async (args: Record<string, unknown>): Promise<CallToolResult> => {
    const sessionId = currentScope().sessionId;
    const id = typeof args.id === "string" ? args.id.trim() : "";
    const params = readParams(args.params) ?? {};
    // 每会话每分钟上限；拿不到会话就按来源兜底，避免所有匿名调用共用一个桶
    const bucket = sessionId ? `session:${sessionId}` : "source:mcp";
    if (!sessionLimiter.tryAcquire(bucket)) {
      const written = emitAudit({
        actor: { kind: "policy" },
        decision: "denied",
        operation: id,
        level: "write",
        input: { params },
        result: {
          ok: false,
          code: "RATE_LIMITED",
          summary: `会话 ${bucket} 超过每分钟 ${sessionRateLimit} 次`,
        },
      });
      if (!written) return auditUnavailable();
      return toolError("RATE_LIMITED", `每分钟最多 ${sessionRateLimit} 次调用，请稍后再试。`);
    }
    return callInner(args);
  };

  const call = (args: Record<string, unknown>): Promise<CallToolResult> => {
    const base = currentScope();
    return als.run({ ...base, source: "mcp", startedAt: Date.now() }, () => runCall(args));
  };

  return {
    setTurnContext: (text) => {
      fallbackScope.userText = text;
    },
    setSession: (id) => {
      fallbackScope.sessionId = id.trim();
      // 每轮入口都会先 setSession：旧 SSE 借此清掉上一轮 AG-UI 的 threadId，审计不串线
      fallbackScope.threadId = "";
    },
    setThreadId: (id) => {
      fallbackScope.threadId = id.trim();
    },
    runWithContext: (ctx, fn) => {
      const base = currentScope();
      return als.run(
        {
          userText: ctx.userText ?? base.userText,
          sessionId: ctx.sessionId ?? base.sessionId,
          threadId: ctx.threadId ?? base.threadId,
          source: ctx.source ?? base.source,
          startedAt: Date.now(),
        },
        fn,
      );
    },
    runConfirmed,
    rejectConfirmed,
    call,
    close: () => {
      clearInterval(sweeper);
      pending.clear();
    },
    pendingCount: () => pending.size,
  };
}
