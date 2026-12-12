/**
 * 能力暴露策略：读 / 写 / 破坏性三级，以及按能力的调用限流。
 * 纯函数 + 内存计数器，不读文件、不碰网络。
 */

export type ExposureLevel = "read" | "write" | "destructive";

/** v2 = M3 评审口径；legacy = 回滚开关 EXO_POLICY_MODE=legacy，退回 M0 行为。 */
export type PolicyMode = "v2" | "legacy";

export function policyMode(env: NodeJS.ProcessEnv = process.env): PolicyMode {
  return env.EXO_POLICY_MODE === "legacy" ? "legacy" : "v2";
}

/** `approval: "deny"` 永远优先；legacy 模式不读 descriptor 的 approval。 */
export function isDenied(entry: { approval?: string }, mode: PolicyMode = "v2"): boolean {
  return mode === "v2" && entry.approval === "deny";
}

/**
 * 三级判定（判定顺序：danger > 显式 risk > 旧 kind > 默认 write）：
 * - danger:true → destructive（显式危险标记最高级）
 * - risk:destructive → destructive；risk:write → write；risk:read → read
 * - long_running → read（现有量算/绘制模式不改页面数据）
 * - 未知/缺失 kind → write（fail-closed）
 * legacy：忽略 danger/risk/approval，只按 kind（danger:true 不再升级）。
 */
export function exposureLevel(
  entry: { kind?: string; danger?: boolean; risk?: string; approval?: string },
  mode: PolicyMode = "v2",
): ExposureLevel {
  if (mode === "legacy") {
    if (entry.kind === "destructive") return "destructive";
    if (entry.kind === "readonly" || entry.kind === "long_running") return "read";
    return "write";
  }
  if (entry.danger === true) return "destructive";
  if (entry.risk === "destructive") return "destructive";
  if (entry.risk === "write") return "write";
  if (entry.risk === "read") return "read";
  if (entry.kind === "destructive") return "destructive";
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
