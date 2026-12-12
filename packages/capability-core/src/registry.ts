/**
 * descriptor 合并层：source-aware 的唯一能力清单。
 * catalog / views / 索引 / bridge 都消费这里产出的 RegistryEntry，不各自读文件。
 */
import {
  type ApprovalMode,
  approvalOf,
  type Capability,
  type CapabilityDescriptor,
  type CapabilityKind,
  type CapabilityParam,
  type CapabilityStatus,
  kindOf,
  type RiskLevel,
  riskOf,
  type SourceType,
  statusOf,
} from "@exoskeleton/capability-spec";
import type { SearchEntry } from "./search.js";

export interface RegistryEntry {
  /** 来源 id；同一 id 在不同来源互不影响。 */
  source: string;
  sourceType: SourceType;
  /** 来源内的裸 id（页面函数键）。 */
  id: string;
  /** 对外唯一键：单来源用裸 id，多来源用 `source__id`。 */
  key: string;
  name: string;
  domain: string;
  description: string;
  whenToUse: string;
  params: CapabilityParam[];
  example?: string;
  returns?: string;
  kind: CapabilityKind;
  risk: RiskLevel;
  approval: ApprovalMode;
  status: CapabilityStatus;
  timeoutMs?: number;
  requires?: string[];
  version?: string;
  /** 旧 id → 新 id（同一来源内的 key）。 */
  aliasOf?: string;
  deprecated?: boolean;
}

export interface RegistrySource {
  id: string;
  type: SourceType;
  name?: string;
  version?: string;
  digest?: string;
  origin?: string;
}

export interface Registry {
  /** 全部条目（含 draft/disabled），按来源与声明顺序。 */
  entries: RegistryEntry[];
  /** status=active 的条目：prompt 目录、索引白名单、bridge hello 只看它。 */
  active: RegistryEntry[];
  byKey: Map<string, RegistryEntry>;
  bySource: Map<string, RegistryEntry[]>;
  /** 旧 key → 新 key；调用旧 id 时解析并审计。 */
  aliases: Map<string, string>;
  sources: RegistrySource[];
  multiSource: boolean;
}

export type MergeResult =
  | { ok: true; registry: Registry; errors: [] }
  | { ok: false; registry: null; errors: string[] };

/**
 * 合并 descriptor：
 * - 同 source 同 digest → 幂等（保留第一份）；不同 digest → 冲突拒绝
 * - 同 source 内 id 重复 → 冲突拒绝
 * - 跨 source 同名 id 合法，key 加 `source__` 前缀
 */
export function mergeDescriptors(descriptors: CapabilityDescriptor[]): MergeResult {
  const errors: string[] = [];
  const bySourceId = new Map<string, CapabilityDescriptor>();

  for (const descriptor of descriptors) {
    const id = descriptor.source.id;
    const existing = bySourceId.get(id);
    if (!existing) {
      bySourceId.set(id, descriptor);
      continue;
    }
    if (existing.source.digest !== descriptor.source.digest) {
      errors.push(
        `source=${id} 存在不同 digest：${String(existing.source.digest)} vs ${String(
          descriptor.source.digest,
        )}`,
      );
    }
    // digest 相同视为重复投放，幂等跳过
  }
  if (errors.length > 0) return { ok: false, registry: null, errors };

  const unique = [...bySourceId.values()];
  const multiSource = unique.length > 1;
  const keyOf = (source: string, id: string): string => (multiSource ? `${source}__${id}` : id);

  const entries: RegistryEntry[] = [];
  const bySource = new Map<string, RegistryEntry[]>();
  const seenInSource = new Map<string, Set<string>>();

  for (const descriptor of unique) {
    const source = descriptor.source.id;
    const seen = seenInSource.get(source) ?? new Set<string>();
    seenInSource.set(source, seen);
    const list: RegistryEntry[] = [];
    bySource.set(source, list);

    for (const cap of descriptor.capabilities) {
      if (seen.has(cap.id)) {
        errors.push(`source=${source} 内能力 id 重复: ${cap.id}`);
        continue;
      }
      seen.add(cap.id);

      const risk = riskOf(cap);
      const entry: RegistryEntry = {
        source,
        sourceType: descriptor.source.type,
        id: cap.id,
        key: keyOf(source, cap.id),
        name: cap.name,
        domain: cap.domain,
        description: cap.description,
        whenToUse: cap.whenToUse,
        params: cap.params ?? [],
        kind: kindOf({ ...cap, risk }),
        risk,
        approval: approvalOf({ ...cap, risk }),
        status: statusOf(cap),
        ...(cap.example === undefined ? {} : { example: cap.example }),
        ...(cap.returns === undefined ? {} : { returns: cap.returns }),
        ...(cap.timeoutMs === undefined ? {} : { timeoutMs: cap.timeoutMs }),
        ...(cap.requires === undefined ? {} : { requires: cap.requires }),
        ...(cap.version === undefined ? {} : { version: cap.version }),
        ...(cap.aliasOf === undefined ? {} : { aliasOf: keyOf(source, cap.aliasOf) }),
        ...(cap.deprecated === undefined ? {} : { deprecated: cap.deprecated }),
      };
      entries.push(entry);
      list.push(entry);
    }
  }
  if (errors.length > 0) return { ok: false, registry: null, errors };

  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  const aliases = new Map<string, string>();
  for (const entry of entries) {
    if (entry.aliasOf === undefined) continue;
    if (!byKey.has(entry.aliasOf)) {
      errors.push(
        `source=${entry.source} 能力 ${entry.id} 的 aliasOf 目标不存在: ${entry.aliasOf}`,
      );
      continue;
    }
    aliases.set(entry.key, entry.aliasOf);
  }
  if (errors.length > 0) return { ok: false, registry: null, errors };

  return {
    ok: true,
    errors: [],
    registry: {
      entries,
      active: entries.filter((entry) => entry.status === "active"),
      byKey,
      bySource,
      aliases,
      multiSource,
      sources: unique.map((descriptor) => ({ ...descriptor.source })),
    },
  };
}

/** 别名解析：旧 key → 新 key（别名优先于自身条目）；不是别名则原样返回。 */
export function resolveKey(registry: Registry, key: string): string | undefined {
  const alias = registry.aliases.get(key);
  if (alias !== undefined) return alias;
  return registry.byKey.has(key) ? key : undefined;
}

/** 索引 / catalog / 视图同用这一份投影，id 即对外 key。 */
export function toCapability(entry: RegistryEntry): Capability {
  return {
    id: entry.key,
    name: entry.name,
    domain: entry.domain,
    description: entry.description,
    whenToUse: entry.whenToUse,
    params: entry.params,
    ...(entry.example === undefined ? {} : { example: entry.example }),
    ...(entry.returns === undefined ? {} : { returns: entry.returns }),
    kind: entry.kind,
    ...(entry.timeoutMs === undefined ? {} : { timeoutMs: entry.timeoutMs }),
    ...(entry.requires === undefined ? {} : { requires: entry.requires }),
  };
}

/** prompt 目录的输入：key 作为检索 id，来源信息保留给渲染层。 */
export function toSearchEntries(entries: RegistryEntry[]): SearchEntry[] {
  return entries.map((entry) => ({
    id: entry.key,
    name: entry.name,
    domain: entry.domain,
    description: entry.description,
    whenToUse: entry.whenToUse,
    kind: entry.kind,
    params: entry.params,
  }));
}
