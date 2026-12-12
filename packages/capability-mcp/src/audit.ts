/**
 * M3 唯一审计记录：结构、脱敏、sink。
 * - 所有入口（内部 agent / 旧 /api/confirm / 未来 AG-UI）写同一条 JSONL
 * - sink 写失败会抛错，由调用方按 level 决定 fail-open / fail-closed
 * - 落盘目录、按日文件、90 天清理、查询在 apps/gateway/src/audit
 */
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import type { ExposureLevel } from "./policy.js";

export const AUDIT_SCHEMA_VERSION = 1;

export type AuditActorKind = "policy" | "user" | "mcp-client" | "operator";
export type AuditDecision = "auto" | "pending" | "approved" | "rejected" | "denied" | "expired";

export interface AuditActor {
  kind: AuditActorKind;
  /** 会话 id / 用户名 / mcp 客户端标识；拿不到时省略。 */
  id?: string;
}

export interface AuditInput {
  /** 递归脱敏后的参数。 */
  params?: Record<string, unknown>;
  /** 本轮用户原话，截断 500 字符。 */
  utterance?: string;
}

export interface AuditResult {
  ok: boolean;
  code?: string;
  durationMs: number;
  summary?: string;
}

export interface AuditRecord {
  schemaVersion: number;
  id: string;
  at: string;
  actor: AuditActor;
  decision: AuditDecision;
  source?: string;
  operation: string;
  level: ExposureLevel;
  input: AuditInput;
  result: AuditResult;
  threadId?: string;
  runId?: string;
  toolCallId?: string;
  /** 审批流专用：token 的 SHA-256，绝不落原文。 */
  approvalId?: string;
  traceId?: string;
}

export type AuditSink = (record: AuditRecord) => void;

export interface AuditRecordFields {
  actor: AuditActor;
  decision: AuditDecision;
  operation: string;
  level: ExposureLevel;
  input?: AuditInput;
  result?: Partial<AuditResult>;
  source?: string;
  threadId?: string;
  runId?: string;
  toolCallId?: string;
  approvalId?: string;
  traceId?: string;
}

/** 生成一条完整记录；时间与 id 可注入，测试不依赖真实时钟。 */
export function createAuditRecord(
  fields: AuditRecordFields,
  now: () => Date = () => new Date(),
): AuditRecord {
  return {
    schemaVersion: AUDIT_SCHEMA_VERSION,
    id: randomUUID(),
    at: now().toISOString(),
    actor: fields.actor,
    decision: fields.decision,
    operation: fields.operation,
    level: fields.level,
    input: sanitizeInput(fields.input),
    result: {
      ok: fields.result?.ok ?? false,
      ...(fields.result?.code === undefined ? {} : { code: fields.result.code }),
      durationMs: Math.max(0, fields.result?.durationMs ?? 0),
      ...(fields.result?.summary === undefined ? {} : { summary: fields.result.summary }),
    },
    ...(fields.source === undefined ? {} : { source: fields.source }),
    ...(fields.threadId === undefined ? {} : { threadId: fields.threadId }),
    ...(fields.runId === undefined ? {} : { runId: fields.runId }),
    ...(fields.toolCallId === undefined ? {} : { toolCallId: fields.toolCallId }),
    ...(fields.approvalId === undefined ? {} : { approvalId: fields.approvalId }),
    ...(fields.traceId === undefined ? {} : { traceId: fields.traceId }),
  };
}

/** 参数里的敏感键：命中即整值脱敏，密钥/令牌绝不落盘。 */
const SENSITIVE_KEY =
  /(token|secret|password|passwd|api[-_]?key|authorization|credential|cookie|session)/i;
/** 单条参数摘要上限：够排查，又不把日志撑爆。 */
const MAX_SUMMARY_CHARS = 500;
/** params 序列化上限：超了存截断摘要，避免一条审计撑爆磁盘。 */
const MAX_PARAMS_CHARS = 4096;
/** 用户原话截断长度。 */
const MAX_UTTERANCE_CHARS = 500;

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactValue);
  if (typeof value === "object" && value !== null) {
    return redactParams(value as Record<string, unknown>);
  }
  return value;
}

/** 递归复制参数并把敏感键的值换成 [REDACTED]；不改动入参。 */
export function redactParams(params: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(params).map(([key, value]) => [
      key,
      SENSITIVE_KEY.test(key) ? "[REDACTED]" : redactValue(value),
    ]),
  );
}

export function summarizeParams(params: Record<string, unknown>): string {
  const text = JSON.stringify(redactParams(params));
  return text.length > MAX_SUMMARY_CHARS ? `${text.slice(0, MAX_SUMMARY_CHARS)}…` : text;
}

/** 审计输入统一入口：敏感键脱敏、超长截断、原话截断。 */
export function sanitizeInput(input: AuditInput | undefined): AuditInput {
  if (input === undefined) return {};
  const sanitized: AuditInput = {};
  if (input.params !== undefined) {
    const redacted = redactParams(input.params);
    const text = JSON.stringify(redacted);
    sanitized.params =
      text.length > MAX_PARAMS_CHARS
        ? { _truncated: `${text.slice(0, MAX_PARAMS_CHARS)}…` }
        : redacted;
  }
  if (input.utterance !== undefined) {
    sanitized.utterance = input.utterance.slice(0, MAX_UTTERANCE_CHARS);
  }
  return sanitized;
}

export interface AuditSinkOptions {
  /** 为空只写 stderr（journal 可收）。 */
  file?: string;
  /** 默认 true：同时写 stderr。文件写失败会抛错，stderr 写失败忽略。 */
  mirrorStderr?: boolean;
}

/**
 * 追加 sink：文件写失败直接抛错（调用方按 level 决定 fail-open/closed），
 * stderr 只是旁路，不影响返回值。
 */
export function createAuditSink(options: AuditSinkOptions = {}): AuditSink {
  return (record) => {
    const line = `${JSON.stringify(record)}\n`;
    if (options.mirrorStderr !== false) {
      try {
        process.stderr.write(`[exo-audit] ${line}`);
      } catch {
        // stderr 写不了不能反向影响审计主路径
      }
    }
    if (options.file) appendFileSync(options.file, line, "utf8");
  };
}
