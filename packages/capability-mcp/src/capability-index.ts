import { readFileSync } from "node:fs";

/** 只取调用需要的字段；type/description 不参与校验。 */
export interface CapabilityIndexEntry {
  id: string;
  name: string;
  params: Array<{ name: string; required?: boolean }>;
  /** 可选协议字段：S1 起由 index 透出，老 index 没有这些键。 */
  kind?: string;
  danger?: boolean;
  timeoutMs?: number;
  requires?: string[];
}

export interface CapabilityIndex {
  ids: string[];
  byId: Map<string, CapabilityIndexEntry>;
}

/** 畸形条目不进索引：宁可判「id 不存在」，也不把不认识的 id 转发给页面。 */
function toEntry(value: unknown): CapabilityIndexEntry | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { id, name, params, kind, danger, timeoutMs, requires } = value as Record<string, unknown>;
  if (typeof id !== "string" || id === "") return undefined;
  const list = Array.isArray(params) ? params : [];
  const entry: CapabilityIndexEntry = {
    id,
    name: typeof name === "string" ? name : id,
    params: list
      .filter((param): param is { name: string; required?: boolean } => {
        const candidate = param as { name?: unknown } | null;
        return typeof candidate?.name === "string";
      })
      .map((param) => ({ name: param.name, required: param.required === true })),
  };
  // 畸形策略字段直接忽略：协议字段只影响调度，不该让整条能力失效
  if (typeof kind === "string" && kind !== "") entry.kind = kind;
  if (typeof danger === "boolean") entry.danger = danger;
  if (typeof timeoutMs === "number" && Number.isInteger(timeoutMs) && timeoutMs > 0) {
    entry.timeoutMs = timeoutMs;
  }
  const refs = Array.isArray(requires)
    ? requires.filter((ref): ref is string => typeof ref === "string")
    : [];
  if (refs.length > 0) entry.requires = refs;
  return entry;
}

/**
 * 读 `_capability-index.json`（capability-core 产物）。
 * 未配置路径、读不到、或一条合法条目都不剩时返回 undefined（跳过白名单，向后兼容）。
 */
export function readCapabilityIndex(file: string | undefined): CapabilityIndex | undefined {
  if (!file) return undefined;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { capabilities?: unknown };
    const entries = (Array.isArray(raw.capabilities) ? raw.capabilities : [])
      .map(toEntry)
      .filter((entry): entry is CapabilityIndexEntry => entry !== undefined);
    if (entries.length === 0) return undefined;
    return { ids: entries.map((entry) => entry.id), byId: new Map(entries.map((e) => [e.id, e])) };
  } catch {
    return undefined;
  }
}

/** 拦截文案里的候选 id：关键词按小写子串匹配，最多 3 个；命中不足用索引前几个补足。 */
export function suggestIds(index: CapabilityIndex, id: string): string[] {
  const words = id
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1);
  const hits = index.ids.filter((key) => words.some((word) => key.toLowerCase().includes(word)));
  return [...new Set([...hits, ...index.ids])].slice(0, 3);
}
