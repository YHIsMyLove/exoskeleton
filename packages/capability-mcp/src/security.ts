import { appendFileSync } from "node:fs";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/** 参数里的敏感键：命中即整值脱敏，密钥/令牌绝不落日志。 */
const SENSITIVE_KEY =
  /(token|secret|password|passwd|api[-_]?key|authorization|credential|cookie|session)/i;
/** 单条参数摘要上限：够排查，又不把日志撑爆。 */
const MAX_SUMMARY_CHARS = 500;

export interface AuditRecord {  time: string;
  /** 会话 id；拿不到时 "-"（子进程 stdio 模式没有会话上下文）。 */
  session: string;
  /** 入口：mcp（工具调用）/ confirm（用户确认后执行）。 */
  source: string;
  id: string;
  /** 脱敏后的参数摘要，不是原文。 */
  params: string;
  ok: boolean;
  durationMs: number;
  error?: string;
}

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

/** 工具回执里的错误码：纯文本前缀或 NEEDS_CONFIRM 的 JSON code。 */
export function errorCodeOf(result: CallToolResult): string | undefined {
  if (result.isError !== true) return undefined;
  const text = result.content
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("\n");
  return (
    /^([A-Z][A-Z_]+):/.exec(text)?.[1] ?? /"code"\s*:\s*"([A-Z][A-Z_]+)"/.exec(text)?.[1] ?? "ERROR"
  );
}

/** 写审计：配了 EXO_AUDIT_LOG 就追加 JSON Lines，否则写 stderr；失败只告警，绝不影响调用。 */
export function writeAudit(env: NodeJS.ProcessEnv, record: AuditRecord): void {
  const line = JSON.stringify(record);
  const file = env.EXO_AUDIT_LOG?.trim();
  if (!file) {
    process.stderr.write(`[exo-audit] ${line}\n`);
    return;
  }
  try {
    appendFileSync(file, `${line}\n`);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    process.stderr.write(`[exo-audit] 写日志失败：${reason}\n`);
  }
}

/** 默认每分钟调用上限：演示场景足够，超了就是异常刷接口。 */
export const DEFAULT_RATE_LIMIT_PER_MINUTE = 60;
export const RATE_LIMIT_WINDOW_MS = 60_000;

export interface RateLimiter {
  /** 记一次调用；超出窗口内上限返回 false。 */
  tryAcquire(key: string): boolean;
  /** 丢掉已过窗口的分组，避免 key 无限增长。 */
  prune(): void;
}

/** 固定窗口限流：每 key 每分钟计数，实现只有十几行，够用且无外部依赖。 */
export function createRateLimiter(
  limit: number,
  windowMs = RATE_LIMIT_WINDOW_MS,
  now: () => number = Date.now,
): RateLimiter {
  const buckets = new Map<string, { start: number; count: number }>();
  return {
    tryAcquire(key) {
      const time = now();
      const bucket = buckets.get(key);
      if (!bucket || time - bucket.start >= windowMs) {
        buckets.set(key, { start: time, count: 1 });
        return true;
      }
      if (bucket.count >= limit) return false;
      bucket.count += 1;
      return true;
    },
    prune() {
      const time = now();
      for (const [key, bucket] of buckets) {
        if (time - bucket.start >= windowMs) buckets.delete(key);
      }
    },
  };
}
