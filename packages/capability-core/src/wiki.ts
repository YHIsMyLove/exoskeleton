import type {
  ApprovalMode,
  Capability,
  CapabilityParam,
  CapabilitySpec,
  CapabilityStatus,
  RiskLevel,
  SourceType,
} from "@exoskeleton/capability-spec";
import type { Registry, RegistryEntry } from "./registry.js";
import type { DirectoryMode } from "./search.js";

/** 每个域文档 / index 页最多列出的条数（照搬一期）。 */
export const PAGE_SIZE = 40;
/** 单层 md 文件的字节预算（okr.md：单层 ≤2KB）。 */
export const PAGE_MAX_BYTES = 2048;
/** 单能力页的字符上限（4B 模型一屏的预算）。 */
export const CAPABILITY_MAX_CHARS = 400;

export interface CapabilityDomain {
  /** capabilities[].domain 原文，用于标题。 */
  name: string;
  /** 文件名安全的小写标识。 */
  slug: string;
  entries: Capability[];
}

/** 文件名不安全字符：路径分隔符、Windows 保留字符、空白、花括号。 */
const UNSAFE_CHARS = /[\\/:*?"<>|\s{}]+/g;
const FOOTER_BYTES = 128;
const INDEX_HEADER = ["| 域 | 能力数 | 什么时候进这里 |", "| --- | --- | --- |"];
/** 标准文档规定 id 形如 zoom_in；非法 id 直接落成文件名会有覆盖风险。 */
const SAFE_ID = /^[a-z][a-z0-9_]*$/;

function toSlug(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(UNSAFE_CHARS, "-")
      .replace(/^-+|-+$/g, "") || "misc"
  );
}

/** 压成单行并截断，避免长文本撑爆预算。 */
function clamp(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…`;
}

function hintOf(domain: CapabilityDomain): string {
  const whens = [...new Set(domain.entries.map((cap) => cap.whenToUse))].slice(0, 2);
  return clamp(whens.join("；"), 60);
}

/** 按 domain 字段分域；以 slug 为键，避免 `View`/`view` 写同一个文件名互相覆盖。 */
export function groupByDomain(capabilities: Capability[]): CapabilityDomain[] {
  const buckets = new Map<string, CapabilityDomain>();
  for (const cap of capabilities) {
    if (!SAFE_ID.test(cap.id)) {
      throw new Error(`能力 id 非法（应为 ^[a-z][a-z0-9_]*$）：${cap.id}`);
    }
    const slug = toSlug(cap.domain);
    const domain = buckets.get(slug);
    if (domain) domain.entries.push(cap);
    else buckets.set(slug, { name: cap.domain, slug, entries: [cap] });
  }
  return [...buckets.values()].sort((a, b) => a.slug.localeCompare(b.slug, "en"));
}

/** 单行超预算时截断：截断后仍在一页预算内，不会死循环。 */
function clampRow(row: string, maxBytes: number): string {
  if (Buffer.byteLength(row, "utf8") <= maxBytes) return row;
  let text = row;
  while (text.length > 0 && Buffer.byteLength(`${text}…`, "utf8") > maxBytes) {
    text = text.slice(0, -1);
  }
  return `${text}…`;
}

/** 按累计字节切页，且每页不超过 PAGE_SIZE 行。 */
function paginate(rows: string[], rowBudget: number): string[][] {
  const pages: string[][] = [];
  let current: string[] = [];
  let used = 0;

  for (const row of rows) {
    const bytes = Buffer.byteLength(`${row}\n`, "utf8");
    if (current.length === PAGE_SIZE || (current.length > 0 && used + bytes > rowBudget)) {
      pages.push(current);
      current = [];
      used = 0;
    }
    current.push(row);
    used += bytes;
  }
  pages.push(current);
  return pages;
}

/** 域清单，≤2KB/页；分页时页尾指向下一页。返回的数组下标 +1 就是页号。 */
export function renderIndex(domains: CapabilityDomain[]): string[] {
  const headerBytes = Buffer.byteLength(`${INDEX_HEADER.join("\n")}\n`, "utf8");
  const rowBudget = PAGE_MAX_BYTES - headerBytes - FOOTER_BYTES;
  const rows = domains.map((domain) =>
    clampRow(`| ${domain.slug} | ${domain.entries.length} | ${hintOf(domain)} |`, rowBudget),
  );

  const pages = paginate(rows, rowBudget);
  return pages.map((pageRows, page) => {
    const lines = [...INDEX_HEADER, ...pageRows, ""];
    if (pages.length > 1) lines.push(`> 第 ${page + 1}/${pages.length} 页`);
    if (page < pages.length - 1) lines.push("", `下一页：index-${page + 2}.md`);
    return `${lines.join("\n")}\n`;
  });
}

/** flat 目录：≤80 条时把所有能力平铺进 index.md，模型不用按域跳转。 */
export function renderFlatIndex(capabilities: Capability[]): string[] {
  const head = [
    `# 能力目录（共 ${capabilities.length} 个，flat 模式）`,
    "> 直接按下面的 id 调用 call_capability，不需要按域查找。",
  ];
  const headBytes = Buffer.byteLength(`${head.join("\n")}\n`, "utf8");
  const rowBudget = PAGE_MAX_BYTES - headBytes - FOOTER_BYTES;
  const rows = capabilities.map((cap) =>
    clampRow(`- [${cap.id}] ${cap.name} — ${clamp(cap.whenToUse, 60)}`, rowBudget),
  );

  const pages = paginate(rows, rowBudget);
  return pages.map((pageRows, page) => {
    const lines = [...head];
    if (pages.length > 1) lines.push(`> 第 ${page + 1}/${pages.length} 页`);
    lines.push(...pageRows);
    if (page < pages.length - 1) lines.push("", `下一页：index-${page + 2}.md`);
    return `${lines.join("\n")}\n`;
  });
}

/** 每域能力一行：`- [<id>] <name> — <whenToUse>`，≤2KB/页。 */
export function renderDomain(domain: CapabilityDomain): string[] {
  const head = [
    `# ${clamp(domain.name, 40)}（${domain.entries.length} 个能力）`,
    `> 什么时候进这里：${hintOf(domain)}`,
  ];
  const headBytes = Buffer.byteLength(`${head.join("\n")}\n`, "utf8");
  const rowBudget = PAGE_MAX_BYTES - headBytes - FOOTER_BYTES;
  const rows = domain.entries.map((cap) =>
    clampRow(`- [${cap.id}] ${cap.name} — ${clamp(cap.whenToUse, 60)}`, rowBudget),
  );

  const pages = paginate(rows, rowBudget);
  return pages.map((pageRows, page) => {
    const lines = [...head];
    if (pages.length > 1) lines.push(`> 第 ${page + 1}/${pages.length} 页`);
    lines.push(...pageRows);
    if (page < pages.length - 1) lines.push("", `下一页：${domain.slug}-${page + 2}.md`);
    return `${lines.join("\n")}\n`;
  });
}

export function renderSkill(title: string, mode: DirectoryMode = "top-k"): string {
  if (mode === "flat") {
    return [
      `# ${title} 能力导航（flat）`,
      "",
      "能力数 ≤80：所有能力已平铺在 index.md，直接查 id，不需要按域跳转。",
      "",
      "1. 读 index.md 找 id",
      "2. 读 apis/<id>.md 拿参数（可选）",
      "3. 调用 call_capability(id, params)",
      "",
      "一个能力都不确定时，输出 NO_MATCH，不要编造 id。",
      "",
    ].join("\n");
  }
  return [
    `# ${title} 能力导航`,
    "",
    "用能力前必须按顺序读，禁止跳步、禁止凭记忆猜 id。",
    "",
    "1. 读 index.md 找域",
    "2. 读 domains/<domain>.md 找能力 id",
    "3. 读 apis/<id>.md 拿参数",
    "4. 调用 call_capability(id, params)",
    "",
    "一个能力都不确定时，输出 NO_MATCH，不要编造 id。",
    "找到 id 即可回答，不需要做别的。",
    "",
  ].join("\n");
}

/** 单能力页，硬上限 CAPABILITY_MAX_CHARS 字符。 */
interface CapabilityBudget {
  description: number;
  whenToUse: number;
  param: number;
  returns: number;
  example: number;
}

/** 超预算时依次收缩说明/参数描述，始终保住参数清单与调用方式。 */
const CAPABILITY_BUDGETS: readonly CapabilityBudget[] = [
  { description: 110, whenToUse: 80, param: 40, returns: 80, example: 40 },
  { description: 110, whenToUse: 80, param: 40, returns: 80, example: 0 },
  { description: 80, whenToUse: 60, param: 24, returns: 60, example: 0 },
  { description: 60, whenToUse: 40, param: 12, returns: 40, example: 0 },
  { description: 40, whenToUse: 30, param: 0, returns: 0, example: 0 },
  { description: 20, whenToUse: 20, param: 0, returns: 0, example: 0 },
  { description: 10, whenToUse: 10, param: 0, returns: 0, example: 0 },
];

function renderCapabilityWith(cap: Capability, budget: CapabilityBudget): string {
  const params = cap.params ?? [];
  const lines = [
    `# ${cap.name}（${cap.id}）`,
    clamp(cap.description, budget.description),
    "",
    `什么时候用：${clamp(cap.whenToUse, budget.whenToUse)}`,
    "",
  ];

  if (params.length === 0) {
    lines.push("参数：无");
  } else {
    lines.push("参数：");
    for (const param of params) {
      const details = [
        param.description && budget.param > 0 ? clamp(param.description, budget.param) : "",
        param.enum?.length ? `可选值：${param.enum.join(" / ")}` : "",
      ].filter(Boolean);
      const desc = details.length > 0 ? ` — ${details.join("；")}` : "";
      lines.push(`- ${param.name} (${param.type}, ${param.required ? "必填" : "可选"})${desc}`);
    }
  }

  if (cap.returns && budget.returns > 0)
    lines.push("", `回执：${clamp(cap.returns, budget.returns)}`);
  lines.push("", `调用：call_capability(id="${cap.id}", params={...})`);
  if (cap.example && budget.example > 0) lines.push(`示例：${clamp(cap.example, budget.example)}`);
  return lines.join("\n");
}

export function renderCapability(cap: Capability): string {
  const budget = CAPABILITY_MAX_CHARS - 1; // 留一个换行，整个文件不超过 400
  for (const limits of CAPABILITY_BUDGETS) {
    const text = renderCapabilityWith(cap, limits);
    if (text.length <= budget) return `${text}\n`;
  }
  // 极端情况（参数极多）：保留标题与调用方式，参数清单省略
  return `# ${clamp(cap.name, 40)}（${cap.id}）\n参数：略\n\n调用：call_capability(id="${cap.id}", params={...})\n`;
}

/** 扁平索引：_capability-index.json，同时是 S3 的 id 白名单与检索语料。 */
export interface CapabilityIndexEntry {
  id: string;
  name: string;
  domain: string;
  /** 检索靠它打分（search.ts），缺了召回显著偏低。 */
  description: string;
  whenToUse: string;
  params: CapabilityParam[];
  /** 以下为可选协议字段：spec 没写就不落进 json，老产物字节不变。 */
  kind?: Capability["kind"];
  danger?: boolean;
  timeoutMs?: number;
  requires?: string[];
  /** M2 注册表字段：来源与审批信息随索引一起下发，运行时不再二次读 descriptor。 */
  source?: string;
  sourceType?: SourceType;
  risk?: RiskLevel;
  approval?: ApprovalMode;
  status?: CapabilityStatus;
  version?: string;
  aliasOf?: string;
  deprecated?: boolean;
}

export interface CapabilityIndexFile {
  name: string;
  version: string;
  count: number;
  /** registry = 多来源合并产物；legacy = 旧单 spec 产物。 */
  mode?: "registry" | "legacy";
  sources?: Registry["sources"];
  /** 旧 key → 新 key；运行时解析别名用。 */
  aliases?: Record<string, string>;
  capabilities: CapabilityIndexEntry[];
}

/** md 页面与 json 都从同一份 spec 派生，id 集合必然一致。 */
export function buildCapabilityIndex(spec: CapabilitySpec): CapabilityIndexFile {
  return {
    name: spec.name,
    version: spec.version,
    count: spec.capabilities.length,
    capabilities: spec.capabilities.map(
      ({
        id,
        name,
        domain,
        description,
        whenToUse,
        params,
        kind,
        danger,
        timeoutMs,
        requires,
      }) => ({
        id,
        name,
        domain,
        description,
        whenToUse,
        params: params ?? [],
        kind,
        danger,
        timeoutMs,
        requires,
      }),
    ),
  };
}

/**
 * registry 版索引：只落 active 条目（白名单），id 用对外 key。
 * 来源与审批字段一并落盘，运行时不必再读 descriptor。
 */
export function buildRegistryIndex(registry: Registry): CapabilityIndexFile {
  const entries: CapabilityIndexEntry[] = registry.active.map((entry: RegistryEntry) => ({
    id: entry.key,
    name: entry.name,
    domain: entry.domain,
    description: entry.description,
    whenToUse: entry.whenToUse,
    params: entry.params,
    kind: entry.kind,
    timeoutMs: entry.timeoutMs,
    requires: entry.requires,
    source: entry.source,
    sourceType: entry.sourceType,
    risk: entry.risk,
    approval: entry.approval,
    status: entry.status,
    version: entry.version,
    aliasOf: entry.aliasOf,
    deprecated: entry.deprecated,
  }));
  // undefined 字段会被 JSON.stringify 丢掉，不会污染产物
  return {
    name: "Exoskeleton 能力注册表",
    version: "1.0",
    count: entries.length,
    mode: "registry",
    sources: registry.sources,
    ...(registry.aliases.size === 0 ? {} : { aliases: Object.fromEntries(registry.aliases) }),
    capabilities: entries,
  };
}
