/**
 * 能力暴露策略：读 / 写 / 破坏性三级，以及按能力的调用限流。
 * 纯函数 + 内存计数器，不读文件、不碰网络。
 */

export type ExposureLevel = "read" | "write" | "destructive";

/**
 * 三级判定：
 * - destructive：显式 destructive，最强闸门（token + 一次性回执）。
 * - read：显式 readonly / long_running（现有 long_running 用于「进入量算/绘制模式」，不改页面数据）。
 * - write：mutation、danger:true、未知/缺失 kind（fail-closed，宁可多拦）。
 */
export function exposureLevel(entry: { kind?: string; danger?: boolean }): ExposureLevel {
  if (entry.kind === "destructive") return "destructive";
  if (entry.danger === true) return "write";
  if (entry.kind === "readonly" || entry.kind === "long_running") return "read";
  return "write";
}

export interface RateLimiter {
  /** 取一个配额；false 表示本窗口已超限。 */
  take(key: string): boolean;
}

/** 滑动窗口限流：limit<=0 表示不限。key 由调用方决定（这里用能力 id）。 */
export function createRateLimiter(
  limit: number,
  windowMs = 60_000,
  now: () => number = Date.now,
): RateLimiter {
  const hits = new Map<string, number[]>();
  return {
    take(key) {
      if (limit <= 0) return true;
      const at = now();
      const recent = (hits.get(key) ?? []).filter((ts) => at - ts < windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return false;
      }
      recent.push(at);
      hits.set(key, recent);
      return true;
    },
  };
}
