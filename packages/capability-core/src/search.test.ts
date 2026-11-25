import { describe, expect, it } from "vitest";
import { type SearchEntry, searchCapabilities } from "./search.js";

const cap = (
  id: string,
  name: string,
  domain: string,
  extra: Partial<SearchEntry> = {},
): SearchEntry => ({
  id,
  name,
  domain,
  description: `${name}的能力说明`,
  whenToUse: `用户想${name}时`,
  ...extra,
});

const ENTRIES: SearchEntry[] = [
  cap("camera_zoom_in", "放大地图", "camera", { kind: "readonly", params: [{ name: "delta" }] }),
  cap("camera_zoom_out", "缩小地图", "camera", { kind: "readonly" }),
  cap("layer_list", "图层列表", "layer", { kind: "readonly" }),
  cap("layer_show", "显示图层", "layer", { kind: "readonly" }),
  cap("layer_hide", "隐藏图层", "layer", { kind: "mutation" }),
  cap("measure_start", "开始量算", "measure", { kind: "long_running" }),
  cap("draw_start", "开始绘制", "draw", { kind: "long_running" }),
];

const ids = (hits: Array<{ id: string }>): string[] => hits.map((hit) => hit.id);

describe("searchCapabilities", () => {
  it("同义词：口述词映射到 measure / draw，且不返回无关能力", () => {
    expect(ids(searchCapabilities(ENTRIES, "测距"))).toEqual(["measure_start"]);
    expect(ids(searchCapabilities(ENTRIES, "画个矩形"))).toEqual(["draw_start"]);
  });

  it("score>0 过滤：只返回命中的条目，不夹带 0 分项", () => {
    const hits = searchCapabilities(ENTRIES, "图层");
    expect(ids(hits)).toEqual(["layer_list", "layer_show", "layer_hide"]);
    expect(hits.every((hit) => hit.score > 0)).toBe(true);
  });

  it("空 query 回退默认集，按 DEFAULT_IDS 顺序且只取存在的", () => {
    expect(ids(searchCapabilities(ENTRIES, "  "))).toEqual([
      "camera_zoom_in",
      "camera_zoom_out",
      "layer_list",
      "layer_show",
      "layer_hide",
      "measure_start",
      "draw_start",
    ]);
    expect(searchCapabilities(ENTRIES, "").every((hit) => hit.score === 0)).toBe(true);
  });

  it("k 截断：k=2 取前两条，k=0 直接空", () => {
    expect(ids(searchCapabilities(ENTRIES, "", { k: 2 }))).toEqual([
      "camera_zoom_in",
      "camera_zoom_out",
    ]);
    expect(searchCapabilities(ENTRIES, "图层", { k: 0 })).toEqual([]);
  });

  it("只有 kind 匹配时排序不变：id 命中优先于描述命中", () => {
    const hits = searchCapabilities(
      [
        cap("layer_set_opacity", "设置透明度", "layer"),
        cap("misc_setting", "杂项", "misc", { description: "调整透明度", whenToUse: "" }),
      ],
      "透明度",
    );
    expect(ids(hits)).toEqual(["layer_set_opacity", "misc_setting"]);
  });

  it("onlyKind 只筛该 kind，空 query 与关键词查询都生效", () => {
    expect(ids(searchCapabilities(ENTRIES, "图层", { onlyKind: "readonly" }))).toEqual([
      "layer_list",
      "layer_show",
    ]);
    expect(ids(searchCapabilities(ENTRIES, "", { onlyKind: "long_running" }))).toEqual([
      "measure_start",
      "draw_start",
    ]);
  });

  it("精简条目（index 只有 id/name）也能按名字命中", () => {
    expect(ids(searchCapabilities([{ id: "camera_zoom_in", name: "放大地图" }], "放大"))).toEqual([
      "camera_zoom_in",
    ]);
  });
});
