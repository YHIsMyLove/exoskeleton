/**
 * 能力 id 一致性检查（纯函数，不碰文件系统）。
 * 真源只有 capabilities.json；wiki / system prompt / 前端注册都从它派生或必须与它同名。
 */

export type IssueKind =
  | "duplicate"
  | "frontend-extra"
  | "frontend-missing"
  | "frontend-source"
  | "pending-implemented"
  | "pending-unknown"
  | "prompt-extra"
  | "prompt-missing"
  | "prompt-source"
  | "spec-invalid"
  | "wiki-extra"
  | "wiki-missing"
  | "wiki-stale";

export interface Issue {
  /** 能直接定位的文件路径（相对仓库根）。 */
  file: string;
  id: string;
  kind: IssueKind;
  message: string;
}

export interface SpecCapability {
  id: string;
  name?: string;
  whenToUse?: string;
  params?: unknown[];
}

export interface SpecLike {
  capabilities: SpecCapability[];
}

export interface WikiEntry {
  id: string;
  name?: string;
  whenToUse?: string;
  params?: unknown[];
}

export interface CheckInput {
  /** 真源 JSON 路径。 */
  sourceFile: string;
  spec: SpecLike;
  wiki: { file: string; entries: WikiEntry[] };
  prompt: { file: string; ids: string[] };
  frontend: { file: string; ids: string[] };
  /** 已声明但尚未实现的能力；只允许出现在这里，不允许前端偷偷少注册。 */
  pending?: { file: string; ids: string[] };
}

const duplicateIds = (ids: string[]): string[] => {
  const seen = new Set<string>();
  const duplicated = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) duplicated.add(id);
    seen.add(id);
  }
  return [...duplicated];
};

const sameParams = (left: unknown[] | undefined, right: unknown[] | undefined): boolean =>
  JSON.stringify(left ?? []) === JSON.stringify(right ?? []);

/** 比较真源、wiki、prompt、前端注册；返回全部问题，不在第一处停止。 */
export function checkCapabilities(input: CheckInput): Issue[] {
  const issues: Issue[] = [];
  const specIds = input.spec.capabilities.map((capability) => capability.id);
  const specSet = new Set(specIds);

  for (const id of duplicateIds(specIds)) {
    issues.push({ file: input.sourceFile, id, kind: "duplicate", message: "真源中 id 重复" });
  }

  const wikiById = new Map(input.wiki.entries.map((entry) => [entry.id, entry]));
  for (const capability of input.spec.capabilities) {
    const entry = wikiById.get(capability.id);
    if (!entry) {
      issues.push({
        file: input.wiki.file,
        id: capability.id,
        kind: "wiki-missing",
        message: "wiki 缺少该 id，请重新生成",
      });
      continue;
    }
    if (
      entry.name !== capability.name ||
      (entry.whenToUse ?? "") !== (capability.whenToUse ?? "") ||
      !sameParams(entry.params, capability.params)
    ) {
      issues.push({
        file: input.wiki.file,
        id: capability.id,
        kind: "wiki-stale",
        message: "wiki 与真源不一致（name/whenToUse/params），请重新生成",
      });
    }
  }
  for (const id of wikiById.keys()) {
    if (!specSet.has(id)) {
      issues.push({
        file: input.wiki.file,
        id,
        kind: "wiki-extra",
        message: "wiki 出现真源之外的 id（改名残留或未重新生成）",
      });
    }
  }

  const promptSet = new Set(input.prompt.ids);
  for (const id of specSet) {
    if (!promptSet.has(id)) {
      issues.push({
        file: input.prompt.file,
        id,
        kind: "prompt-missing",
        message: "system prompt 能力目录漏了该 id",
      });
    }
  }
  for (const id of promptSet) {
    if (!specSet.has(id)) {
      issues.push({
        file: input.prompt.file,
        id,
        kind: "prompt-extra",
        message: "system prompt 能力目录出现真源之外的 id（改名残留）",
      });
    }
  }

  const pendingIds = input.pending?.ids ?? [];
  const pendingFile = input.pending?.file ?? input.frontend.file;
  const pendingSet = new Set(pendingIds);
  const frontendSet = new Set(input.frontend.ids);

  for (const id of specIds) {
    if (!frontendSet.has(id) && !pendingSet.has(id)) {
      issues.push({
        file: input.frontend.file,
        id,
        kind: "frontend-missing",
        message: "前端未注册该能力（window.exoMap / hello）",
      });
    }
  }
  for (const id of frontendSet) {
    if (!specSet.has(id)) {
      issues.push({
        file: input.frontend.file,
        id,
        kind: "frontend-extra",
        message: "前端注册了真源之外的 id（改名残留或多余实现）",
      });
    }
  }
  for (const id of pendingSet) {
    if (!specSet.has(id)) {
      issues.push({
        file: pendingFile,
        id,
        kind: "pending-unknown",
        message: "待实现清单里的 id 不在真源中",
      });
    } else if (frontendSet.has(id)) {
      issues.push({
        file: pendingFile,
        id,
        kind: "pending-implemented",
        message: "待实现清单里的 id 已在前端实现，请从清单移除",
      });
    }
  }

  return issues;
}

/** 解析 `interface X { foo: Fn; ... }` 的字段名；找不到接口返回 undefined。 */
export function extractInterfaceKeys(source: string, interfaceName: string): string[] | undefined {
  const block = new RegExp(`interface\\s+${interfaceName}\\b[^{]*\\{([\\s\\S]*?)\\n\\}`).exec(
    source,
  );
  if (!block) return undefined;
  return [...(block[1] ?? "").matchAll(/^\s*([a-z][a-z0-9_]*)\??\s*:/gm)].map(
    (match) => match[1] ?? "",
  );
}

/** 从 system prompt 的能力目录行（`- id｜名称｜...`）取 id。 */
export function parseCatalogIds(catalog: string): string[] {
  return [...catalog.matchAll(/^-\s+([a-z][a-z0-9_]*)｜/gm)].map((match) => match[1] ?? "");
}
