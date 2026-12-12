/**
 * prompt 目录：把能力清单渲染成 system prompt 里的一段文本。
 * ≤80 条全量平铺；>80 条复用 searchCapabilities 做确定性 top-k 召回，
 * 避免把 200+ 条能力塞进每轮 prompt。
 */

import {
  type DirectoryMode,
  directoryMode,
  type SearchEntry,
  searchCapabilities,
} from "./search.js";

/** 单个域页 / 提示词目录的默认召回条数（与工具层白名单默认 k 一致）。 */
const DEFAULT_CATALOG_K = 12;

export interface CatalogOptions {
  /** top-k 模式最多注入几条，默认 12。 */
  k?: number;
}

export interface PromptCatalog {
  mode: DirectoryMode;
  /** 实际注入 prompt 的条目，顺序即渲染顺序。 */
  entries: SearchEntry[];
  text: string;
}

/** 一行一条：id｜名称｜参数｜什么时候用。与旧 buildCatalog 的格式保持兼容。 */
export function renderCatalogEntry(entry: SearchEntry): string {
  const params = (entry.params ?? [])
    .map((param) => `${param.name}:${param.type ?? "string"}${param.required ? "(必填)" : ""}`)
    .join(", ");
  return `- ${entry.id}｜${entry.name ?? entry.id}｜${params || "无参数"}｜${entry.whenToUse ?? entry.description ?? ""}`;
}

/**
 * flat：忽略 query，全量返回；top-k：按 query 召回，零命中退化到只读集。
 * 纯函数，不读文件；索引缺失由调用方处理成空目录。
 */
export function buildPromptCatalog(
  entries: SearchEntry[],
  query: string,
  opts: CatalogOptions = {},
): PromptCatalog {
  const mode = directoryMode(entries.length);
  if (mode === "flat") {
    return { mode, entries, text: entries.map(renderCatalogEntry).join("\n") };
  }

  const k = Math.max(1, opts.k ?? DEFAULT_CATALOG_K);
  let hits = searchCapabilities(entries, query, { k });
  if (hits.length === 0) {
    // 与工具层的只读兜底保持一致：召回为零时至少让模型看见只读能力
    hits = entries
      .filter((entry) => entry.kind === "readonly")
      .slice(0, k)
      .map((entry) => ({ id: entry.id, name: entry.name ?? entry.id, kind: entry.kind, score: 0 }));
  }

  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  const picked = hits
    .map((hit) => byId.get(hit.id))
    .filter((entry): entry is SearchEntry => entry !== undefined);
  return { mode, entries: picked, text: picked.map(renderCatalogEntry).join("\n") };
}
