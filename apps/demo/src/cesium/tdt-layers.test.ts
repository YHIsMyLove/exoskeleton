import { describe, expect, it } from "vitest";
import { addTiandituBaseLayers, buildTiandituWmtsUrl } from "./tdt-layers.js";

function fakeViewer() {
  const added: unknown[] = [];
  return {
    added,
    viewer: {
      imageryLayers: {
        addImageryProvider: (provider: unknown) => {
          added.push(provider);
          return provider;
        },
      },
    } as unknown as Parameters<typeof addTiandituBaseLayers>[0],
  };
}

describe("天地图底图", () => {
  it("影像/注记 WMTS 模板携带图层、瓦片占位符与编码后的 tk", () => {
    const img = buildTiandituWmtsUrl("img", "demo+key/1");
    expect(img).toContain("https://t{s}.tianditu.gov.cn/img_w/wmts");
    expect(img).toContain("LAYER=img&");
    expect(img).toContain("TILEMATRIX={z}&TILEROW={y}&TILECOL={x}");
    expect(img).toContain("tk=demo%2Bkey%2F1");

    const cia = buildTiandituWmtsUrl("cia", "abc");
    expect(cia).toContain("https://t{s}.tianditu.gov.cn/cia_w/wmts");
    expect(cia).toContain("LAYER=cia&");
    expect(cia).toContain("tk=abc");
  });

  it("没有 Key 时返回 false 且不添加图层", () => {
    const { viewer, added } = fakeViewer();
    expect(addTiandituBaseLayers(viewer, undefined)).toBe(false);
    expect(addTiandituBaseLayers(viewer, "   ")).toBe(false);
    expect(added).toHaveLength(0);
  });

  it("有 Key 时添加影像与注记两层", () => {
    const { viewer, added } = fakeViewer();
    expect(addTiandituBaseLayers(viewer, "demo-token")).toBe(true);
    expect(added).toHaveLength(2);
  });
});
