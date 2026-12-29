/**
 * 能力检索：把用户口述映射到能力 id。纯函数，不读文件、不碰 window。
 * 移植自 sjswzxyy/src/services/capability-search.ts：保留同义词表、score>0 过滤、
 * 空 query 回退默认集、k 截断；去掉 capabilities.json 导入与「已实现域」过滤。
 */

/**
 * 目录模式阈值：≤80 条全量平铺进 prompt，>80 条只注入 top-k 召回。
 * 阈值来自 M0/KR4 实测与竞品路线；改阈值只动这一处。
 */
export const FLAT_DIRECTORY_MAX = 80;

export type DirectoryMode = "flat" | "top-k";

export function directoryMode(count: number): DirectoryMode {
  return count <= FLAT_DIRECTORY_MAX ? "flat" : "top-k";
}

/** 检索只看这些字段；_capability-index.json 只带前几项，缺字段按「不命中」处理。 */
export interface SearchEntry {
  id: string;
  name?: string;
  domain?: string;
  description?: string;
  whenToUse?: string;
  kind?: string;
  params?: Array<{ name: string; type?: string; required?: boolean }>;
}

export interface CapabilityHit {
  id: string;
  name: string;
  kind: string | undefined;
  score: number;
}

export interface SearchOptions {
  /** 最多返回几条，默认 12；0 表示直接返回空。 */
  k?: number;
  /** 只在这些 kind 里检索（如 "readonly"）；缺省不筛。 */
  onlyKind?: string;
}

/** 口述词 → 能力文本里的词。targets 命中 id / name / 描述；单字触发词降权。 */
const SYNONYMS: Array<{ triggers: string[]; targets: string[] }> = [
  {
    triggers: ["量算", "测量", "测距", "量距", "距离", "面积", "高度差", "测高"],
    targets: ["measure", "量算"],
  },
  {
    triggers: ["绘制", "画", "标绘", "画线", "画点", "画圆", "矩形", "立方体"],
    targets: ["draw", "绘制"],
  },
  { triggers: ["关闭", "关掉", "隐藏", "关", "不可见"], targets: ["hide", "隐藏"] },
  { triggers: ["打开", "显示", "开", "可见", "展示"], targets: ["show", "显示"] },
  { triggers: ["放大", "拉近", "靠近"], targets: ["zoom_in", "拉近", "放大"] },
  { triggers: ["缩小", "拉远", "看全"], targets: ["zoom_out", "拉远"] },
  { triggers: ["定位", "飞到", "飞往", "飞行", "去"], targets: ["fly_to", "飞行", "定位"] },
  // 2026-11-26：环绕飞行上线后补；缺这条时「帮我环绕 …」整句检索为空，
  // 危险闸门会退化成只读全集，mutation 直接被 NOT_ALLOWED 拦掉。
  {
    triggers: ["环绕", "绕圈", "转一圈", "围着", "四周看看", "转着看"],
    targets: ["orbit", "环绕", "飞行"],
  },
  // 2026-11-26：图层类口述补全；缺这些时「加载西峰区倾斜」整句检索为空
  { triggers: ["加载", "载入", "勾选", "打开图层"], targets: ["load", "加载"] },
  { triggers: ["卸载", "取消勾选", "移除图层"], targets: ["unload", "卸载"] },
  {
    triggers: ["楼栋", "建筑", "倾斜", "模型", "gltf", "3dtiles", "白模"],
    targets: ["layer", "图层"],
  },
  {
    triggers: ["相机", "视角", "复位", "初始", "俯视", "正射", "朝北"],
    targets: ["camera", "相机"],
  },
  { triggers: ["导出", "下载", "输出"], targets: ["export", "导出"] },
  { triggers: ["图层", "图层树", "影像", "底图"], targets: ["layer", "图层"] },
  { triggers: ["透明度", "半透明", "不透明度"], targets: ["opacity", "透明度"] },
];

/** 空查询时的默认目录：camera 基础 5 + layer 基础 4 + 量算 / 标绘入口各 1（共 11）。 */
const DEFAULT_IDS = [
  "camera_fly_to",
  "camera_zoom_in",
  "camera_zoom_out",
  "camera_reset",
  "camera_get_view",
  "layer_list",
  "layer_show",
  "layer_hide",
  "layer_set_opacity",
  "measure_start",
  "draw_start",
];

const DEFAULT_K = 12;

/** 查询 → 词 → 权重。整段查询留 3 分；同义词按触发词长度给 2 或 1 分。 */
function tokenize(query: string): Map<string, number> {
  const terms = new Map<string, number>();
  const add = (term: string, weight: number) => {
    if (!term) return;
    terms.set(term, Math.max(terms.get(term) ?? 0, weight));
  };
  const text = query.trim().toLowerCase();
  for (const part of text.split(/[\s,，。;；:：!?！？、/]+/)) add(part, 3);
  for (const { triggers, targets } of SYNONYMS) {
    for (const trigger of triggers) {
      if (!text.includes(trigger)) continue;
      const weight = trigger.length > 1 ? 2 : 1;
      for (const target of targets) add(target, weight);
    }
  }
  return terms;
}

function scoreEntry(entry: SearchEntry, terms: Map<string, number>): number {
  const id = entry.id.toLowerCase();
  const name = (entry.name ?? entry.id).toLowerCase();
  const domain = (entry.domain ?? "").toLowerCase();
  const paramNames = (entry.params ?? []).map((param) => param.name.toLowerCase());
  const text = `${entry.description ?? ""} ${entry.whenToUse ?? ""}`.toLowerCase();
  let score = 0;
  for (const [term, weight] of terms) {
    if (id === term) score += 100 * weight;
    else if (id.includes(term)) score += 12 * weight;
    else if (name.includes(term)) score += 8 * weight;
    else if (domain === term) score += 6 * weight;
    else if (paramNames.includes(term)) score += 4 * weight;
    else if (text.includes(term)) score += 2 * weight;
    else if (paramNames.some((param) => param.includes(term))) score += weight;
  }
  return score;
}

function toHit(entry: SearchEntry, score: number): CapabilityHit {
  return { id: entry.id, name: entry.name ?? entry.id, kind: entry.kind, score };
}

export function searchCapabilities(
  entries: SearchEntry[],
  query: string,
  opts: SearchOptions = {},
): CapabilityHit[] {
  const k = Math.max(0, opts.k ?? DEFAULT_K);
  if (k === 0) return [];
  const pool =
    opts.onlyKind === undefined ? entries : entries.filter((entry) => entry.kind === opts.onlyKind);
  const text = (query ?? "").trim();

  if (text === "") {
    const byId = new Map(pool.map((entry) => [entry.id, entry]));
    return DEFAULT_IDS.map((id) => byId.get(id))
      .filter((entry): entry is SearchEntry => entry !== undefined)
      .slice(0, k)
      .map((entry) => toHit(entry, 0));
  }

  const terms = tokenize(text);
  return pool
    .map((entry, order) => ({ entry, order, score: scoreEntry(entry, terms) }))
    .filter((row) => row.score > 0)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, k)
    .map((row) => toHit(row.entry, row.score));
}
