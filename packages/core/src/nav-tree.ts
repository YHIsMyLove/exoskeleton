import type { OpenApiOperation } from "./openapi-parser.js";

/** 每个域文档最多列出的接口条数。 */
export const PAGE_SIZE = 40;
/** 一个二级子域最多几页；再多说明这一档分得还不够细。 */
const MAX_PAGES_PER_DOMAIN = 2;
/** 单层文件的字节预算（okr.md：单层 ≤2KB）。 */
const INDEX_MAX_BYTES = 2048;
/** index 页头两行固定占用的字节数。 */
const INDEX_HEADER_LINES = ["| 域 | 接口数 | 什么时候进这里 |", "| --- | --- | --- |"];
const INDEX_HEADER_BYTES = Buffer.byteLength(`${INDEX_HEADER_LINES.join("\n")}\n`, "utf8");
/** 页尾（页码 + 分组方式 + 下一页指针）预留的字节，宁多勿少。 */
const INDEX_FOOTER_BYTES = 128;
/** 单个接口文档的字符上限（4B 模型一屏的预算）。 */
export const API_MAX_CHARS = 400;

export interface NavEntry {
  /** apis/<id>.md 的文件名，全树唯一。 */
  id: string;
  /** 生效的鉴权方案名，无鉴权时为 "无"。 */
  auth: string;
  op: OpenApiOperation;
}

export interface NavDomain {
  /** path 第一段（或降级后的段/tag）原文，用于标题与 tag 匹配。 */
  name: string;
  /** 文件名安全的小写标识。 */
  slug: string;
  /** index.md 里的一句话入口说明。 */
  hint: string;
  /** 这个域是在哪一档分出来的。 */
  tier: GroupTier;
  entries: NavEntry[];
}

/** 分域用的是哪一档：path 第一段 / 过大域退到第二段 / 再退到 tag。 */
export type GroupTier = "path-seg1" | "path-seg2" | "tag";

export interface GroupOptions {
  /** spec 顶层 security 的方案名，operation 未声明时继承。 */
  defaultAuth?: string[];
  /** spec.tags 的 name → description，命中域同名时优先用。 */
  tagDescriptions?: Record<string, string>;
}

/** 单页上限：超过就要考虑降级拆域，不再靠分页硬扛。 */
const OVERSIZE_COUNT = 40;
/** 一个域占全部接口的比例上限，超过说明首段没有区分度。 */
const OVERSIZE_SHARE = 0.4;
/** 首段里被跳过的版本段与通用段。 */
const GENERIC_SEGMENT = /^(v\d+|api)$/i;

/** path 去掉开头的 `/`、`v1|v2|api` 等通用段后的各段。 */
function segmentsOf(path: string): string[] {
  const segments = path.split("/").filter(Boolean);
  let start = 0;
  while (start < segments.length && GENERIC_SEGMENT.test(segments[start] ?? "")) start += 1;
  return segments.slice(start);
}

function segmentAt(path: string, index: number): string {
  return segmentsOf(path)[index] ?? "misc";
}

/** 接口数超单页，或占比过高 → 需要降级重分。 */
function tooBig(size: number, total: number): boolean {
  return size > OVERSIZE_COUNT || size / total > OVERSIZE_SHARE;
}

/** 最大子域仍占绝对多数 → 这一档没有区分度。 */
function stillDominant(size: number, total: number): boolean {
  return size / total > OVERSIZE_SHARE;
}

/** 文件名不安全字符：路径分隔符、Windows 保留字符、空白、path 占位花括号。 */
const UNSAFE_CHARS = /[\\/:*?"<>|\s{}]+/g;

function toSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(UNSAFE_CHARS, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "misc";
}

function assignIds(operations: OpenApiOperation[]): string[] {
  const used = new Set<string>();
  return operations.map((op) => {
    const base = (op.operationId || `${op.method}_${op.path}`).replace(UNSAFE_CHARS, "_");
    let id = base;
    // win32 文件名不区分大小写：去重键统一小写，否则 getUser/GetUser 互相覆盖
    for (let n = 2; used.has(id.toLowerCase()); n += 1) id = `${base}-${n}`;
    used.add(id.toLowerCase());
    return id;
  });
}

function authOf(op: OpenApiOperation, defaultAuth: string[]): string {
  const names = Array.isArray(op.security)
    ? op.security.flatMap((item) => Object.keys(item))
    : defaultAuth;
  return names.length > 0 ? names.join("/") : "无";
}

/** 压成单行并截断，避免长 description 撑爆一屏。 */
function clamp(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1)}…`;
}

function hintOf(
  name: string,
  entries: NavEntry[],
  tagDescriptions: Record<string, string>,
): string {
  const fromTag = tagDescriptions[name];
  if (fromTag) return clamp(fromTag, 60);
  const summaries = entries.map((entry) => entry.op.summary ?? "").filter(Boolean);
  if (summaries.length > 0) return clamp([...new Set(summaries)].slice(0, 3).join("；"), 60);
  return `包含 ${entries.length} 个接口`;
}

/**
 * 三档分域：path 第一段 → 过大域退到第二段 → 再退到第一个 tag。
 * 首段无区分度（如全是 /gaeaAI/...）时也能分出多个可下钻的域。
 * 只有一个接口的顶层域太碎，合并进 misc；slug 相同的域合并成一个文件。
 */
export function groupByDomain(
  operations: OpenApiOperation[],
  options: GroupOptions = {},
): NavDomain[] {
  const defaultAuth = options.defaultAuth ?? [];
  const tagDescriptions = options.tagDescriptions ?? {};
  const ids = assignIds(operations);
  const entries: NavEntry[] = operations.map((op, index) => ({
    id: ids[index] ?? `${op.method}_${index}`,
    auth: authOf(op, defaultAuth),
    op,
  }));
  const total = entries.length;

  const topLevel = mergeSingletons(bucketBy(entries, (entry) => segmentAt(entry.op.path, 0)));

  const groups = [...topLevel].flatMap(([name, list]) =>
    name === "misc"
      ? [{ tier: "path-seg1" as GroupTier, name, entries: list }]
      : splitOversized(name, list, total),
  );

  const bySlug = new Map<string, NavDomain>();
  for (const group of groups) {
    const slug = toSlug(group.name);
    const existing = bySlug.get(slug);
    if (existing) existing.entries.push(...group.entries);
    else
      bySlug.set(slug, {
        name: group.name,
        slug,
        hint: "",
        tier: group.tier,
        entries: group.entries,
      });
  }

  return [...bySlug.values()]
    .map((domain) => ({ ...domain, hint: hintOf(domain.name, domain.entries, tagDescriptions) }))
    .sort((a, b) => a.slug.localeCompare(b.slug, "en"));
}

interface RawGroup {
  tier: GroupTier;
  name: string;
  entries: NavEntry[];
}

function bucketBy(
  entries: NavEntry[],
  keyOf: (entry: NavEntry) => string,
): Map<string, NavEntry[]> {
  const buckets = new Map<string, NavEntry[]>();
  for (const entry of entries) {
    const key = keyOf(entry);
    const list = buckets.get(key) ?? [];
    list.push(entry);
    buckets.set(key, list);
  }
  return buckets;
}

/** 单条子域并进 misc：碎域会把 index 撑成一行一个接口，反而更难导航。 */
function mergeSingletons(groups: Map<string, NavEntry[]>): Map<string, NavEntry[]> {
  const merged = new Map<string, NavEntry[]>();
  const misc = [...(groups.get("misc") ?? [])];
  for (const [key, list] of groups) {
    if (key === "misc") continue;
    if (list.length > 1) merged.set(key, list);
    else misc.push(...list);
  }
  if (misc.length > 0) merged.set("misc", misc);
  return merged;
}

/** 过大域逐档降级；三档都无区分度时保持不拆（宁可一页多条，也不伪造分组）。 */
function splitOversized(name: string, entries: NavEntry[], total: number): RawGroup[] {
  if (!tooBig(entries.length, total)) return [{ tier: "path-seg1", name, entries }];

  const bySeg2 = mergeSingletons(bucketBy(entries, (entry) => segmentAt(entry.op.path, 1)));
  const largestSeg2 = Math.max(...[...bySeg2.values()].map((list) => list.length));
  // 组数不再设上限（多就让 index 分页承接）；只要求最大组不超 MAX_PAGES_PER_DOMAIN 页、不占绝对多数
  if (
    largestSeg2 <= MAX_PAGES_PER_DOMAIN * PAGE_SIZE &&
    !stillDominant(largestSeg2, entries.length)
  ) {
    return [...bySeg2].map(([seg2, list]) => ({
      tier: "path-seg2",
      name: `${name}/${seg2}`,
      entries: list,
    }));
  }

  const byTag = bucketBy(entries, (entry) => entry.op.tags?.[0] ?? "");
  const hasTag = [...byTag.keys()].some((tag) => tag.length > 0);
  if (!hasTag) return [{ tier: "path-seg1", name, entries }];

  return [...byTag].map(([tag, list]) => ({
    tier: "tag",
    name: tag || "misc",
    entries: list,
  }));
}

export function renderSkill(title: string): string {
  return [
    `# ${title} 接口导航`,
    "",
    "读接口前必须按顺序读，禁止跳步、禁止凭记忆猜 path。",
    "",
    "1. 读 index.md 找域",
    "   域很多时 index 会分页，按页尾的「下一页」继续读",
    "2. 读 domains/<domain>.md 找接口编号",
    "3. 读 apis/<id>.md 拿参数",
    "4. 调用 call_api 时必须传 id 参数；method 和 path 由服务端根据 id 自动确定，不要填",
    "   path 里的 {xxx} 用 pathParams 填，漏传会直接报错",
    "",
    "一个接口都不确定时，输出 NO_MATCH，不要编造。",
    "",
  ].join("\n");
}

/** 单行超预算时截断 hint：这种行只能独占一页，截断后仍在预算内，不会死循环。 */
function clampRow(row: string, maxBytes: number): string {
  if (Buffer.byteLength(row, "utf8") <= maxBytes) return row;
  let text = row;
  while (text.length > 0 && Buffer.byteLength(`${text}…`, "utf8") > maxBytes) {
    text = text.slice(0, -1);
  }
  return `${text}…`;
}

/** 按累计字节切页：先按行预算贪心装，单行超预算也至少独占一页。 */
function paginateByBytes(rows: string[], rowBudget: number): string[][] {
  const pages: string[][] = [];
  let current: string[] = [];
  let used = 0;

  for (const row of rows) {
    const bytes = Buffer.byteLength(`${row}\n`, "utf8");
    if (current.length > 0 && used + bytes > rowBudget) {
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

/** 按字节预算分页（≤2KB/页），页尾指向下一页。返回的数组下标 +1 就是页号。 */
export function renderIndex(domains: NavDomain[]): string[] {
  const tiers = (["path-seg1", "path-seg2", "tag"] as GroupTier[]).filter((tier) =>
    domains.some((domain) => domain.tier === tier),
  );
  // 行预算先扣掉页头和页尾预留，避免加了"下一页"指针后整页超限
  const rowBudget = INDEX_MAX_BYTES - INDEX_HEADER_BYTES - INDEX_FOOTER_BYTES;
  const rows = domains.map((domain) =>
    clampRow(`| ${domain.slug} | ${domain.entries.length} | ${domain.hint} |`, rowBudget),
  );
  const pages = paginateByBytes(rows, rowBudget);

  return pages.map((pageRows, page) => {
    const lines = [...INDEX_HEADER_LINES, ...pageRows, ""];
    if (pages.length > 1) lines.push(`> 第 ${page + 1}/${pages.length} 页`);
    lines.push(`分组方式：${tiers.join("+") || "path-seg1"}`);
    if (page < pages.length - 1) lines.push("", `下一页：index-${page + 2}.md`);
    return `${lines.join("\n")}\n`;
  });
}

/** 每页最多 PAGE_SIZE 条，页尾指向下一页。返回的数组下标 +1 就是页号。 */
export function renderDomain(domain: NavDomain): string[] {
  const pageCount = Math.max(1, Math.ceil(domain.entries.length / PAGE_SIZE));
  return Array.from({ length: pageCount }, (_, page) => {
    const lines = [
      `# ${domain.name}（${domain.entries.length} 个接口）`,
      `> 什么时候进这里：${domain.hint}`,
    ];
    if (pageCount > 1) lines.push(`> 第 ${page + 1}/${pageCount} 页`);
    for (const entry of domain.entries.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)) {
      const summary = clamp(entry.op.summary ?? "", 60);
      lines.push(
        `- [${entry.id}] ${entry.op.method} ${entry.op.path}${summary ? ` — ${summary}` : ""}`,
      );
    }
    if (page < pageCount - 1) lines.push(`下一页：${domain.slug}-${page + 2}.md`);
    return `${lines.join("\n")}\n`;
  });
}

type JsonSchema = {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  allOf?: unknown[];
  enum?: unknown[];
};
/** 搬来的 parser 没有透出 description，只能就地放宽类型（不改那个文件）。 */
type Param = OpenApiOperation["parameters"][number] & { description?: string };
type ResponseLike = { description?: string; content?: Record<string, { schema?: JsonSchema }> };

function typeOf(schema: JsonSchema | undefined): string {
  if (!schema || typeof schema !== "object") return "any";
  if (typeof schema.type === "string") return schema.type;
  if (Array.isArray(schema.type)) return schema.type.join("|");
  if (schema.enum) return "enum";
  if (schema.properties || schema.allOf) return "object";
  if (schema.items) return "array";
  return "any";
}

function fieldsOf(schema: JsonSchema | undefined, max: number): string[] {
  return Object.entries(schema?.properties ?? {})
    .slice(0, max)
    .map(([name, sub]) => `${name}: ${typeOf(sub)}`);
}

function firstSchema(
  content: Record<string, { schema?: unknown }> | undefined,
): JsonSchema | undefined {
  const media = content?.["application/json"] ?? Object.values(content ?? {})[0];
  return media?.schema as JsonSchema | undefined;
}

/** 单接口文档，硬上限 API_MAX_CHARS 字符。 */
export function renderApi(entry: NavEntry): string {
  const { op } = entry;
  const lines = [`# ${op.method} ${op.path}`];
  const summary = clamp(op.summary ?? "", 60);
  if (summary) lines.push(summary);
  // id 因大小写冲突被加过后缀时，把原始 operationId 留在正文里，避免信息丢失
  if (op.operationId && op.operationId !== entry.id) {
    lines.push(`原始 operationId：${op.operationId}`);
  }

  const params = op.parameters as Param[];
  if (params.length > 0) {
    lines.push("", "参数：");
    for (const param of params.slice(0, 5)) {
      const desc = clamp(param.description ?? "", 24);
      const flags = `${param.in}, ${typeOf(param.schema as JsonSchema)}, ${param.required ? "必填" : "可选"}`;
      lines.push(`- ${param.name} (${flags})${desc ? ` — ${desc}` : ""}`);
    }
  }

  const bodyFields = fieldsOf(firstSchema(op.requestBody?.content), 5);
  if (bodyFields.length > 0) lines.push("", `请求体：${bodyFields.join(", ")}`);

  const responses = Object.entries(op.responses as Record<string, ResponseLike>).slice(0, 4);
  if (responses.length > 0) {
    const parts = responses.map(([code, response]) => {
      const fields = fieldsOf(firstSchema(response?.content), 4);
      return fields.length > 0
        ? `${code} → ${fields.join("/")}`
        : `${code} ${clamp(response?.description ?? "", 12)}`.trimEnd();
    });
    lines.push("", `响应：${parts.join("；")}`);
  }

  lines.push("", `鉴权：${entry.auth}`);

  // 只给 path：调用走 call_api(method, path, ...)，body 字段已在上面列出
  const curl = [`curl -X ${op.method}`, `'${op.path}'`];
  if (entry.auth !== "无") curl.push("-H 'Authorization: Bearer $TOKEN'");
  lines.push("", `示例：${curl.join(" ")}`);

  const text = lines.join("\n");
  // 超长 path 会顶到上限，截断只落在末尾的示例行，参数/响应不受影响
  const budget = API_MAX_CHARS - 1; // 留一个换行，整个文件不超过 400
  return `${text.length <= budget ? text : `${text.slice(0, budget - 1)}…`}\n`;
}

/** 扁平模式的接口索引：api-index.md 与 _api-index.json 都由它派生。 */
export interface ApiIndexEntry {
  id: string;
  method: string;
  path: string;
  /** path 里的 {xxx} 占位符名，调用方用 call_api 的 pathParams 填。 */
  pathParams: string[];
  summary: string;
  requiredParams: string[];
}

export interface ApiIndexFile {
  mode: "flat" | "tree";
  spec: string;
  generatedAt: string;
  count: number;
  apis: ApiIndexEntry[];
}

function requiredParamsOf(entry: NavEntry): string[] {
  return (entry.op.parameters as Param[])
    .filter((param) => param.required)
    .map((param) => param.name);
}

const PATH_PARAM = /\{(\w+)\}/g;

function pathParamsOf(path: string): string[] {
  return [...path.matchAll(PATH_PARAM)].map((match) => match[1]);
}

/** md 行与 json 条目共用这一份取数逻辑，id 不会两边不一致。 */
function toApiIndexEntry(entry: NavEntry): ApiIndexEntry {
  return {
    id: entry.id,
    method: entry.op.method,
    path: entry.op.path,
    pathParams: pathParamsOf(entry.op.path),
    summary: clamp(entry.op.summary ?? "", 60),
    requiredParams: requiredParamsOf(entry),
  };
}

/** 一行一接口：`- [<id>] <METHOD> <path> — <summary> — 必填：<a,b>`。 */
function renderFlatRow(entry: NavEntry): string {
  const api = toApiIndexEntry(entry);
  return `- [${api.id}] ${api.method} ${api.path} — ${api.summary || "-"} — 必填：${api.requiredParams.join(",") || "无"}`;
}

/** 全量清单，不加表头：每一行都是一条可直接传给 call_api 的 id。 */
export function renderFlatIndex(domains: NavDomain[]): string {
  const rows = domains.flatMap((domain) => domain.entries).map(renderFlatRow);
  return `${rows.join("\n")}\n`;
}

export function renderFlatSkill(title: string): string {
  return [
    `# ${title} 接口清单`,
    "",
    "下面这份 api-index.md 已包含本系统全部接口，直接在其中找，不要臆造。",
    "",
    "只使用 api-index.md 中列出的接口 id。找不到匹配的，输出 NO_MATCH，不要编造 id。",
    "调用 call_api 时必须传 id 参数。method 和 path 由服务端根据 id 自动确定，不要填。",
    'path 里的 {xxx} 用 pathParams 填，例如 {"task_id": "abc123"}，漏传会直接报错。',
    "",
  ].join("\n");
}

export function buildApiIndex(
  mode: "flat" | "tree",
  spec: string,
  domains: NavDomain[],
  generatedAt = new Date().toISOString(),
): ApiIndexFile {
  const apis = domains.flatMap((domain) => domain.entries).map(toApiIndexEntry);
  return { mode, spec, generatedAt, count: apis.length, apis };
}
