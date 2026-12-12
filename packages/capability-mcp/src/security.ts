import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";

/** 工具回执里的错误码：纯文本前缀或 NEEDS_CONFIRM 的 JSON code。 */
export function errorCodeOf(result: CallToolResult): string | undefined {
  if (result.isError !== true) return undefined;
  const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
  return (
    /^([A-Z][A-Z_]+):/.exec(text)?.[1] ?? /"code"\s*:\s*"([A-Z][A-Z_]+)"/.exec(text)?.[1] ?? "ERROR"
  );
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
