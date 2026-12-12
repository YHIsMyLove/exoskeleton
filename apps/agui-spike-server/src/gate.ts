import type { Capability, Tier } from "./types.js";

const KIND_TIER: Record<string, Tier> = {
  readonly: "read",
  mutation: "write",
  destructive: "destructive",
  // 长任务可能产生副作用，保守按写操作处理，必须审批。
  long_running: "write",
};

/** `danger` 是显式策略，优先于 kind；kind 缺省按只读。 */
export function tierOf(cap: Capability): Tier {
  if (cap.danger === true) return "destructive";
  return KIND_TIER[cap.kind ?? "readonly"] ?? "read";
}

export function requiresApproval(tier: Tier): boolean {
  return tier !== "read";
}
