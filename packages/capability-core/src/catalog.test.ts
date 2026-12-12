import { describe, expect, it } from "vitest";
import { buildPromptCatalog } from "./catalog.js";
import { directoryMode, FLAT_DIRECTORY_MAX, type SearchEntry } from "./search.js";

const cap = (id: string, name: string, extra: Partial<SearchEntry> = {}): SearchEntry => ({
  id,
  name,
  description: `${name}的能力说明`,
  whenToUse: `用户想${name}时`,
  ...extra,
});

/** 生成 count 条只读能力，id 唯一，避免测试依赖真实 spec。 */
const bulk = (count: number): SearchEntry[] =>
  Array.from({ length: count }, (_, i) => cap(`cap_${i}`, `能力${i}`, { kind: "readonly" }));

describe("directoryMode", () => {
  it("≤80 走 flat，>80 走 top-k", () => {
    expect(directoryMode(0)).toBe("flat");
    expect(directoryMode(FLAT_DIRECTORY_MAX)).toBe("flat");
    expect(directoryMode(FLAT_DIRECTORY_MAX + 1)).toBe("top-k");
  });
});

describe("buildPromptCatalog", () => {
  it("flat：全量注入，query 不参与筛选", () => {
    const entries = bulk(FLAT_DIRECTORY_MAX);
    const catalog = buildPromptCatalog(entries, "测距");
    expect(catalog.mode).toBe("flat");
    expect(catalog.entries).toHaveLength(FLAT_DIRECTORY_MAX);
    expect(catalog.text).toContain("- cap_0｜");
    expect(catalog.text).toContain("- cap_79｜");
  });

  it("top-k：按 query 召回，不把 81 条全塞进 prompt", () => {
    const entries = [...bulk(80), cap("measure_start", "开始量算", { kind: "long_running" })];
    expect(entries).toHaveLength(81);
    const catalog = buildPromptCatalog(entries, "测距");
    expect(catalog.mode).toBe("top-k");
    expect(catalog.entries.map((entry) => entry.id)).toContain("measure_start");
    expect(catalog.entries.length).toBeLessThan(81);
    expect(catalog.text).not.toContain("cap_0｜");
  });

  it("同义词：画个矩形 → 绘制能力", () => {
    const entries = [...bulk(80), cap("draw_start", "开始绘制", { kind: "long_running" })];
    const catalog = buildPromptCatalog(entries, "画个矩形");
    expect(catalog.entries.map((entry) => entry.id)).toContain("draw_start");
  });

  it("空 query：走默认集/只读兜底，不返回全量", () => {
    const entries = [...bulk(80), cap("camera_zoom_in", "放大地图", { kind: "readonly" })];
    const catalog = buildPromptCatalog(entries, "   ");
    expect(catalog.mode).toBe("top-k");
    expect(catalog.entries.length).toBeGreaterThan(0);
    expect(catalog.entries.length).toBeLessThanOrEqual(12);
    expect(catalog.entries.map((entry) => entry.id)).toContain("camera_zoom_in");
  });

  it("零命中：退化到只读集，写能力不进 prompt", () => {
    const entries = [...bulk(80), cap("layer_hide", "隐藏图层", { kind: "mutation" })];
    const catalog = buildPromptCatalog(entries, "外星人");
    expect(catalog.mode).toBe("top-k");
    expect(catalog.entries.length).toBeGreaterThan(0);
    expect(catalog.entries.length).toBeLessThanOrEqual(12);
    expect(catalog.entries.every((entry) => entry.kind === "readonly")).toBe(true);
    expect(catalog.text).not.toContain("layer_hide");
  });

  it("目录行带参数类型与必填标记", () => {
    const catalog = buildPromptCatalog(
      [
        cap("camera_zoom_in", "放大地图", {
          kind: "readonly",
          params: [
            { name: "delta", type: "number" },
            { name: "mode", type: "string", required: true },
          ],
        }),
      ],
      "",
    );
    expect(catalog.text).toContain("delta:number");
    expect(catalog.text).toContain("mode:string(必填)");
  });
});
