import { readFileSync } from "node:fs";
import { ConfigError } from "./config.js";

/** 只取调用需要的字段；type 只给 prompt 目录渲染用，不参与校验。 */
export interface CapabilityIndexEntry {
  id: string;
  name: string;
  params: Array<{ name: string; required?: boolean; type?: string }>;
  /** 检索用：search.ts 按 description/whenToUse 打分，缺了就只剩 id/name 命中。 */
  description?: string;
  whenToUse?: string;
  /** 可选协议字段：S1 起由 index 透出，老 index 没有这些键。 */
  kind?: string;
  danger?: boolean;
  timeoutMs?: number;
  requires?: string[];
  /** M2 注册表字段：来源与审批信息；老 index 没有这些键。 */
  source?: string;
  sourceType?: string;
  risk?: string;
  approval?: string;
  status?: string;
  version?: string;
  aliasOf?: string;
  deprecated?: boolean;
}

export interface CapabilityIndex {
  ids: string[];
  byId: Map<string, CapabilityIndexEntry>;
  /** 旧 id → 新 id；descriptor 的别名机制，调用时解析。 */
  aliases: Map<string, string>;
}

/** 畸形条目不进索引：宁可判「id 不存在」，也不把不认识的 id 转发给页面。 */
export function parseCapabilityEntry(value: unknown): CapabilityIndexEntry | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { id, name, params, description, whenToUse, kind, danger, timeoutMs, requires } =
    value as Record<string, unknown>;
  const extra = value as Record<string, unknown>;
  if (typeof id !== "string" || id === "") return undefined;
  const list = Array.isArray(params) ? params : [];
  const entry: CapabilityIndexEntry = {
    id,
    name: typeof name === "string" ? name : id,
    params: list
      .filter((param): param is { name: string; required?: boolean; type?: string } => {
        const candidate = param as { name?: unknown } | null;
        return typeof candidate?.name === "string";
      })
      .map((param) => ({
        name: param.name,
        required: param.required === true,
        ...(typeof param.type === "string" && param.type !== "" ? { type: param.type } : {}),
      })),
  };
  // 畸形策略字段直接忽略：协议字段只影响调度，不该让整条能力失效
  if (typeof kind === "string" && kind !== "") entry.kind = kind;
  if (typeof description === "string" && description !== "") entry.description = description;
  if (typeof whenToUse === "string" && whenToUse !== "") entry.whenToUse = whenToUse;
  if (typeof danger === "boolean") entry.danger = danger;
  if (typeof timeoutMs === "number" && Number.isInteger(timeoutMs) && timeoutMs > 0) {
    entry.timeoutMs = timeoutMs;
  }
  const refs = Array.isArray(requires)
    ? requires.filter((ref): ref is string => typeof ref === "string")
    : [];
  if (refs.length > 0) entry.requires = refs;
  // 来源/审批字段逐个透传；畸形值忽略（与 kind/timeout 的处理一致）
  for (const field of [
    "source",
    "sourceType",
    "risk",
    "approval",
    "status",
    "version",
    "aliasOf",
  ] as const) {
    const rawValue = extra[field];
    if (typeof rawValue === "string" && rawValue !== "") entry[field] = rawValue;
  }
  if (typeof extra.deprecated === "boolean") entry.deprecated = extra.deprecated;
  return entry;
}

/**
 * 读 `_capability-index.json`（capability-core 产物）。
 * fail-closed：配了路径却读不到 / 解析失败 / 一条合法条目都不剩 → ConfigError，拒绝启动。
 * 真正的「无 index」模式必须显式 allowUnindexed（EXO_ALLOW_UNINDEXED=1），且工具层仍拒绝一切调用。
 */
export function readCapabilityIndex(
  file: string | undefined,
  options: { allowUnindexed?: boolean } = {},
): CapabilityIndex | undefined {
  if (!file) {
    if (options.allowUnindexed === true) return undefined;
    throw new ConfigError(
      "未配置 EXO_CAPABILITY_INDEX。如确需无索引运行，显式设置 EXO_ALLOW_UNINDEXED=1（工具层将拒绝一切能力调用）",
    );
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`读取能力索引失败：${file}（${reason}）`);
  }
  const record =
    typeof raw === "object" && raw !== null
      ? (raw as { capabilities?: unknown; aliases?: unknown })
      : {};
  const capabilities = Array.isArray(record.capabilities) ? record.capabilities : [];
  const entries = capabilities
    .map(parseCapabilityEntry)
    .filter((entry): entry is CapabilityIndexEntry => entry !== undefined);
  if (entries.length === 0) throw new ConfigError(`能力索引没有可用条目：${file}`);
  const aliases =
    typeof record.aliases === "object" && record.aliases !== null && !Array.isArray(record.aliases)
      ? new Map(
          Object.entries(record.aliases as Record<string, unknown>).filter(
            (pair): pair is [string, string] => typeof pair[1] === "string" && pair[1] !== "",
          ),
        )
      : new Map<string, string>();
  return {
    ids: entries.map((entry) => entry.id),
    byId: new Map(entries.map((e) => [e.id, e])),
    aliases,
  };
}

/**
 * 运行时合并外部 MCP 工具条目：返回新索引，不改原对象。
 * 同名 id 以 extra 覆盖（与 composeBridge「聚合器优先于页面桥」的路由口径一致）。
 */
export function mergeCapabilityIndex(
  index: CapabilityIndex | undefined,
  extra: readonly CapabilityIndexEntry[],
): CapabilityIndex | undefined {
  if (!index) return undefined;
  if (extra.length === 0) return index;
  const byId = new Map(index.byId);
  for (const entry of extra) byId.set(entry.id, entry);
  return {
    ids: [...byId.keys()],
    byId,
    aliases: index.aliases,
  };
}

/** 别名解析：旧 id → 新 id；目标不在索引里（draft/disabled）视为不可调用。 */
export function resolveCapabilityId(index: CapabilityIndex, id: string): string | undefined {
  if (index.byId.has(id)) return index.aliases.get(id) ?? id;
  const target = index.aliases.get(id);
  return target !== undefined && index.byId.has(target) ? target : undefined;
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
