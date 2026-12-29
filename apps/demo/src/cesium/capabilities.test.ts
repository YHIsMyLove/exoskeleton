import { validateSpec } from "@exoskeleton/capability-spec";
import * as Cesium from "cesium";
import { describe, expect, it } from "vitest";
import spec from "../../capabilities/cesium/capabilities.json" with { type: "json" };
import { createCesiumCapabilities } from "./exo-cesium.js";
import { normalizeClampToGroundGeoJson } from "./exo-geometry.js";
import { parseBbox, parseJsonObject, parseLayerType, parseLonLat } from "./exo-params.js";
import { createExoCesiumTerrain } from "./exo-terrain.js";

/** 只需要能构造闭包；非法参数分支在任何 viewer 访问前就会返回。 */
const fakeViewer = {} as never;

/** 轻量假 viewer：只实现能力层会碰到的集合接口，用来验证真实读写逻辑。 */
function createFakeViewer() {
  const imagery: Array<Record<string, unknown>> = [];
  const primitives: Array<Record<string, unknown>> = [];
  const dataSources: Array<Record<string, unknown>> = [];
  const removeAt = (list: unknown[], item: unknown): boolean => {
    const index = list.indexOf(item);
    if (index < 0) return false;
    list.splice(index, 1);
    return true;
  };
  const camera = {
    positionCartographic: { longitude: 0, latitude: 0, height: 0 },
    heading: 0,
    pitch: 0,
    roll: 0,
    setView: (_options: unknown) => undefined,
    cancelFlight: () => undefined,
    lookAtTransform: () => undefined,
    lookAt: () => undefined,
    flyTo: () => undefined,
    setViewCalls: 0,
  };
  const viewer = {
    camera,
    imageryLayers: {
      get length() {
        return imagery.length;
      },
      get: (index: number) => imagery[index],
      addImageryProvider: (provider: unknown) => {
        const layer = { show: true, alpha: 1, provider };
        imagery.push(layer);
        return layer;
      },
      remove: (layer: unknown) => removeAt(imagery, layer),
    },
    scene: {
      primitives: {
        get length() {
          return primitives.length;
        },
        get: (index: number) => primitives[index],
        add: (item: Record<string, unknown>) => {
          primitives.push(item);
          return item;
        },
        remove: (item: unknown) => removeAt(primitives, item),
      },
    },
    dataSources: {
      get length() {
        return dataSources.length;
      },
      get: (index: number) => dataSources[index],
      add: (dataSource: Record<string, unknown>) => {
        dataSources.push(dataSource);
        return dataSource;
      },
      remove: (dataSource: unknown) => removeAt(dataSources, dataSource),
    },
  };
  return { viewer: viewer as never, imagery, primitives, dataSources };
}

describe("apps/demo 3D Cesium 能力清单", () => {
  it("capabilities.json 通过标准校验", () => {
    const result = validateSpec(spec);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("清单 id 与 createCesiumCapabilities 已实现 id 完全一致", () => {
    const api = createCesiumCapabilities(fakeViewer);
    const declared = spec.capabilities.map((cap) => cap.id).sort();
    const implemented = Object.keys(api).sort();
    expect(implemented).toEqual(declared);
    expect(implemented).toHaveLength(20);
  });

  it("只包含约定的 camera/layer/geometry 能力，不保留旧业务/鼠标交互条目", () => {
    const ids = spec.capabilities.map((cap) => cap.id);
    for (const id of [
      "camera_fly_to",
      "camera_set_view",
      "camera_get_view",
      "camera_orbit",
      "camera_fly_along_line",
      "camera_stop",
      "camera_zoom_in",
      "camera_zoom_out",
      "camera_zoom_to_bbox",
      "camera_reset",
      "layer_load",
      "layer_unload",
      "layer_list",
      "layer_set_visible",
      "layer_set_opacity",
      "geometry_load",
      "geometry_remove",
      "geometry_clear",
      "geometry_list",
      "terrain_height",
    ]) {
      expect(ids).toContain(id);
    }
    for (const legacy of [
      "viewer_get",
      "poi_search",
      "layer_show",
      "layer_hide",
      "layer_toggle",
      "layer_get_visible",
      "draw_start",
      "measure_start",
      "query_feature",
    ]) {
      expect(ids).not.toContain(legacy);
    }
  });

  it("id 命名与标准字段合法，kind 缺省/显式都在允许集合内", () => {
    for (const cap of spec.capabilities) {
      expect(cap.id).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(["readonly", "mutation", "destructive", "long_running"]).toContain(
        cap.kind ?? "readonly",
      );
      for (const param of cap.params ?? []) {
        expect(["string", "number", "boolean"]).toContain(param.type);
        expect(param.required ?? false).toBeTypeOf("boolean");
      }
    }
  });

  it("layer_load 是显式图层源描述：type/url/options", () => {
    const load = spec.capabilities.find((cap) => cap.id === "layer_load");
    const names = (load?.params ?? []).map((param) => param.name);
    expect(names).toContain("type");
    expect(names).toContain("url");
    expect(names).toContain("options");
    expect(load?.description).not.toContain("/api/t-base-layer-plan");
  });
});

describe("通用能力非法参数不假成功", () => {
  it("相机非法参数返回 INVALID_PARAMS", async () => {
    const api = createCesiumCapabilities(fakeViewer);
    expect((await api.camera_fly_to({ target: "bad" })).code).toBe("INVALID_PARAMS");
    expect((await api.camera_orbit({ target: "bad" })).code).toBe("INVALID_PARAMS");
    expect((await api.camera_orbit({ target: "107.6,35.7", direction: "diag" })).code).toBe(
      "INVALID_PARAMS",
    );
    const flyViewer = createFakeViewer();
    const flyApi = createCesiumCapabilities(flyViewer.viewer);
    expect((await flyApi.camera_fly_along_line({})).code).toBe("INVALID_PARAMS");
    expect((await flyApi.camera_fly_along_line({ line: "107.6,35.7" })).code).toBe(
      "INVALID_PARAMS",
    );
    expect((await flyApi.camera_fly_along_line({ line: "bad;107.7,35.7" })).code).toBe(
      "INVALID_PARAMS",
    );
    expect(
      (
        await flyApi.camera_fly_along_line({
          line: "107.6,35.7;107.7,35.7",
          geometryId: "g-1",
        })
      ).code,
    ).toBe("INVALID_PARAMS");
    expect(
      (await flyApi.camera_fly_along_line({ line: "107.6,35.7;107.7,35.7", speed: 0 })).code,
    ).toBe("INVALID_PARAMS");
    expect(
      (await flyApi.camera_fly_along_line({ line: "107.6,35.7;107.7,35.7", height: -1 })).code,
    ).toBe("INVALID_PARAMS");
    expect((await flyApi.camera_fly_along_line({ geometryId: "missing" })).code).toBe(
      "INVALID_PARAMS",
    );
    expect((await api.camera_zoom_to_bbox({ bbox: "1,2,3" })).code).toBe("INVALID_PARAMS");
    expect((await api.camera_zoom_to_bbox({ bbox: "10,10,5,20" })).code).toBe("INVALID_PARAMS");
    expect((await api.camera_set_view({ view: "unknown" })).code).toBe("INVALID_PARAMS");
  });

  it("图层加载缺参/未知类型/坏 options 返回 INVALID_PARAMS", async () => {
    const api = createCesiumCapabilities(fakeViewer);
    expect((await api.layer_load({})).code).toBe("INVALID_PARAMS");
    expect((await api.layer_load({ type: "kml", url: "x" })).code).toBe("INVALID_PARAMS");
    expect((await api.layer_load({ type: "imagery" })).code).toBe("INVALID_PARAMS");
    expect((await api.layer_load({ type: "imagery", url: "x", options: "{bad" })).code).toBe(
      "INVALID_PARAMS",
    );
    expect((await api.layer_unload({})).code).toBe("INVALID_PARAMS");
  });

  it("几何加载非法 GeoJSON/样式返回 INVALID_PARAMS", async () => {
    const api = createCesiumCapabilities(fakeViewer);
    expect((await api.geometry_load({})).code).toBe("INVALID_PARAMS");
    expect((await api.geometry_load({ geojson: "{}" })).code).toBe("INVALID_PARAMS");
    expect((await api.geometry_load({ geojson: "{bad" })).code).toBe("INVALID_PARAMS");
    expect(
      (
        await api.geometry_load({
          geojson: '{"type":"Point","coordinates":[107,35]}',
          options: "{bad",
        })
      ).code,
    ).toBe("INVALID_PARAMS");
    expect((await api.geometry_remove({})).code).toBe("INVALID_PARAMS");
  });
});

describe("通用图层与几何真实读写（假 viewer）", () => {
  it("layer_load/list/set_visible/set_opacity/unload 全程生效", async () => {
    const { viewer, imagery } = createFakeViewer();
    const api = createCesiumCapabilities(viewer);

    const loaded = await api.layer_load({
      type: "imagery",
      url: "https://example.test/tiles/{z}/{x}/{y}.png",
      layerId: "img-a",
      name: "影像 A",
    });
    expect(loaded.ok).toBe(true);
    expect(loaded.result).toMatchObject({
      id: "img-a",
      name: "影像 A",
      type: "imagery",
      layers: 1,
    });

    const duplicate = await api.layer_load({
      type: "imagery",
      url: "https://example.test/tiles/{z}/{x}/{y}.png",
      layerId: "img-a",
    });
    expect(duplicate.code).toBe("INVALID_PARAMS");
    expect(imagery).toHaveLength(1);

    const badOptions = await api.layer_load({
      type: "imagery",
      url: "https://example.test/tiles/{z}/{x}/{y}.png",
      options: JSON.stringify({ tileWidth: -1 }),
    });
    expect(badOptions.code).toBe("INVALID_PARAMS");
    expect(imagery).toHaveLength(1);

    const listed = await api.layer_list({});
    expect(listed.ok).toBe(true);
    expect(listed.result).toEqual([
      { id: "img-a", name: "影像 A", type: "imagery", visible: true, opacity: 1 },
    ]);

    const hidden = await api.layer_set_visible({ layerId: "img-a", visible: false });
    expect(hidden.ok).toBe(true);
    expect(imagery[0].show).toBe(false);

    const opaque = await api.layer_set_opacity({ layerId: "img-a", opacity: 0.5 });
    expect(opaque.ok).toBe(true);
    expect(imagery[0].alpha).toBe(0.5);

    const badOpacity = await api.layer_set_opacity({ layerId: "img-a", opacity: 2 });
    expect(badOpacity.code).toBe("INVALID_PARAMS");

    const unloaded = await api.layer_unload({ layerId: "img-a" });
    expect(unloaded.ok).toBe(true);
    expect(imagery).toHaveLength(0);
    expect((await api.layer_unload({ layerId: "img-a" })).code).toBe("INVALID_PARAMS");
  });

  it("geometry_load/list/remove/clear 只管理几何 dataSource", async () => {
    const { viewer, dataSources } = createFakeViewer();
    const api = createCesiumCapabilities(viewer);
    const polygon = JSON.stringify({
      type: "Polygon",
      coordinates: [
        [
          [107.6, 35.7],
          [107.7, 35.7],
          [107.7, 35.8],
          [107.6, 35.7],
        ],
      ],
    });

    const loaded = await api.geometry_load({
      geometryId: "geo-a",
      name: "测试面",
      geojson: polygon,
      options: JSON.stringify({ strokeColor: "#ff8800", strokeWidth: 2 }),
    });
    expect(loaded.ok).toBe(true);
    expect(loaded.result).toMatchObject({ id: "geo-a", name: "测试面", type: "Feature" });
    expect((loaded.result as { entities: number }).entities).toBeGreaterThan(0);
    expect(dataSources).toHaveLength(1);

    const listed = await api.geometry_list({});
    expect(listed.ok).toBe(true);
    expect((listed.result as Array<{ id: string }>)[0].id).toBe("geo-a");

    const duplicate = await api.geometry_load({ geometryId: "geo-a", geojson: polygon });
    expect(duplicate.code).toBe("INVALID_PARAMS");

    const removed = await api.geometry_remove({ geometryId: "geo-a" });
    expect(removed.ok).toBe(true);
    expect(dataSources).toHaveLength(0);

    await api.geometry_load({ geometryId: "geo-b", geojson: polygon });
    await api.geometry_load({ geometryId: "geo-c", geojson: polygon });
    expect(dataSources).toHaveLength(2);
    const cleared = await api.geometry_clear({});
    expect(cleared.ok).toBe(true);
    expect(cleared.result).toMatchObject({ removed: 2, remaining: 0 });
    expect(dataSources).toHaveLength(0);
  });

  it("geometry_load 贴地参数：z=0 的 Point 归一化为二维坐标，heightReference 冲突/未知明确拒绝", async () => {
    const normalized = normalizeClampToGroundGeoJson({
      type: "Feature",
      properties: { name: "图标点" },
      geometry: { type: "Point", coordinates: [107.64224, 35.7362, 0] },
    });
    expect((normalized.geometry as { coordinates: number[] }).coordinates).toEqual([
      107.64224, 35.7362,
    ]);
    // 非零高程保留（调用方显式给了绝对高度）
    const lifted = normalizeClampToGroundGeoJson({
      type: "Point",
      coordinates: [107.64224, 35.7362, 1300],
    });
    expect((lifted as { coordinates: number[] }).coordinates).toEqual([107.64224, 35.7362, 1300]);

    const { viewer } = createFakeViewer();
    const api = createCesiumCapabilities(viewer);
    const geojson = JSON.stringify({
      type: "Feature",
      properties: { name: "图标点" },
      geometry: { type: "Point", coordinates: [107.64224, 35.7362, 0] },
    });
    expect(
      (
        await api.geometry_load({
          geometryId: "icon_point_bad",
          geojson,
          options: JSON.stringify({ clampToGround: false, heightReference: "CLAMP_TO_GROUND" }),
        })
      ).code,
    ).toBe("INVALID_PARAMS");
    expect(
      (
        await api.geometry_load({
          geometryId: "icon_point_bad2",
          geojson,
          options: JSON.stringify({ heightReference: "UNKNOWN" }),
        })
      ).code,
    ).toBe("INVALID_PARAMS");
    // 真实 GeoJsonDataSource.load 在 Node 无 document：验证 Polygon + clampToGround 能走通贴地分支
    const polygon = JSON.stringify({
      type: "Polygon",
      coordinates: [
        [
          [107.6, 35.7, 0],
          [107.7, 35.7, 0],
          [107.7, 35.8, 0],
          [107.6, 35.7, 0],
        ],
      ],
    });
    const loaded = await api.geometry_load({
      geometryId: "poly-clamp",
      geojson: polygon,
      options: JSON.stringify({ heightReference: "CLAMP_TO_GROUND" }),
    });
    expect(loaded.ok).toBe(true);
    expect(Cesium.HeightReference.CLAMP_TO_GROUND).toBe(1);
  });
});

describe("camera_fly_along_line 沿线飞行", () => {
  it("按已加载线几何（如天地图驾车路线 geojson 加载的结果）启动，返回长度/速度/高度/时长，可 camera_stop 停止", async () => {
    const { viewer } = createFakeViewer();
    const api = createCesiumCapabilities(viewer);
    const line = JSON.stringify({
      type: "LineString",
      coordinates: [
        [107.6, 35.7],
        [107.61, 35.71],
        [107.62, 35.72],
      ],
    });
    const loaded = await api.geometry_load({ geometryId: "route-1", geojson: line });
    expect(loaded.ok).toBe(true);

    const started = await api.camera_fly_along_line({
      geometryId: "route-1",
      speed: 100,
      height: 250,
    });
    expect(started.ok).toBe(true);
    expect(started.result).toMatchObject({
      flying: true,
      source: "geometry:route-1",
      points: 3,
      speed: 100,
      height: 250,
    });
    const result = started.result as { lengthMeters: number; durationSeconds: number };
    expect(result.lengthMeters).toBeGreaterThan(1000);
    expect(result.durationSeconds).toBeCloseTo(result.lengthMeters / 100, 0);
    expect(started.message).toContain("沿线飞行");

    const stopped = await api.camera_stop({});
    expect(stopped.ok).toBe(true);
    expect((stopped.result as { stopped: boolean }).stopped).toBe(true);

    // 停止后再操作相机（例如 fly_to）不会被旧飞行帧覆盖
    const moved = await api.camera_fly_to({ target: "107.6,35.7", duration: 0 });
    expect(moved.ok).toBe(true);
  });

  it("支持直接给坐标串或 GeoJSON LineString，缺省速度/高度生效；不含折线的几何明确拒绝", async () => {
    const { viewer } = createFakeViewer();
    const api = createCesiumCapabilities(viewer);
    const fromText = await api.camera_fly_along_line({
      line: "107.6,35.7;107.61,35.71",
    });
    expect(fromText.ok).toBe(true);
    expect(fromText.result).toMatchObject({ source: "line", points: 2, speed: 60, height: 300 });
    await api.camera_stop({});

    const fromGeoJson = await api.camera_fly_along_line({
      line: JSON.stringify({
        type: "Feature",
        properties: {},
        geometry: {
          type: "LineString",
          coordinates: [
            [107.6, 35.7],
            [107.61, 35.71],
          ],
        },
      }),
      height: 500,
    });
    expect(fromGeoJson.ok).toBe(true);
    expect(fromGeoJson.result).toMatchObject({ points: 2, height: 500 });
    await api.camera_stop({});

    // 用面几何验证「不含折线」拒绝；Point 在无 document 的单测环境里无法建 billboard
    const polygon = await api.geometry_load({
      geometryId: "poly-1",
      geojson: JSON.stringify({
        type: "Polygon",
        coordinates: [
          [
            [107.6, 35.7],
            [107.7, 35.7],
            [107.7, 35.8],
            [107.6, 35.7],
          ],
        ],
      }),
    });
    expect(polygon.ok).toBe(true);
    const rejected = await api.camera_fly_along_line({ geometryId: "poly-1" });
    expect(rejected.code).toBe("INVALID_PARAMS");
    expect(rejected.message).toContain("不含折线");
  });
});

describe("terrain_height 地形高程", () => {
  it("注入采样器时返回真实高度；缺 provider / 采样失败明确报错", async () => {
    const { viewer } = createFakeViewer();
    const api = createCesiumCapabilities(viewer);
    expect((await api.terrain_height({ lon: 107.64, lat: 35.73 })).code).toBe(
      "UPSTREAM_UNREACHABLE",
    );
    expect((await api.terrain_height({ lon: "x", lat: 35.73 })).code).toBe("INVALID_PARAMS");
    expect((await api.terrain_height({ lon: 200, lat: 35.73 })).code).toBe("INVALID_PARAMS");

    const { viewer: viewer2 } = createFakeViewer();
    (viewer2 as { terrainProvider?: unknown }).terrainProvider = { kind: "fake" };
    const terrain = createExoCesiumTerrain(viewer2 as never, {
      sampleTerrain: async (_provider, level, cartos) => {
        expect(level).toBe(15);
        cartos[0].height = 1288.5;
        return cartos;
      },
    });
    const result = await terrain.terrain_height({ lon: 107.64, lat: 35.73 });
    expect(result).toMatchObject({
      ok: true,
      result: { lon: 107.64, lat: 35.73, height: 1288.5, sampled: true },
    });

    // provider 有 availability 时走 sampleTerrainMostDetailed；maximumLevel 优先作为 sampleTerrain 层级
    const { viewer: viewer3 } = createFakeViewer();
    (viewer3 as { terrainProvider?: unknown }).terrainProvider = {
      availability: {},
      maximumLevel: 12,
    };
    const mostDetailed = createExoCesiumTerrain(viewer3 as never, {
      sampleTerrainMostDetailed: async (_provider, cartos) => {
        cartos[0].height = 1270;
        return cartos;
      },
    });
    await expect(mostDetailed.terrain_height({ lon: 107.64, lat: 35.73 })).resolves.toMatchObject({
      ok: true,
      result: { height: 1270, sampled: true },
    });

    const { viewer: viewer4 } = createFakeViewer();
    (viewer4 as { terrainProvider?: unknown }).terrainProvider = { maximumLevel: 12 };
    const level12 = createExoCesiumTerrain(viewer4 as never, {
      sampleTerrain: async (_provider, level, cartos) => {
        expect(level).toBe(12);
        cartos[0].height = 1260;
        return cartos;
      },
    });
    await expect(level12.terrain_height({ lon: 107.64, lat: 35.73 })).resolves.toMatchObject({
      ok: true,
      result: { height: 1260 },
    });

    const failing = createExoCesiumTerrain(viewer2 as never, {
      sampleTerrain: async () => {
        throw new Error("terrain tile 404");
      },
    });
    const failed = await failing.terrain_height({ lon: 107.64, lat: 35.73 });
    expect(failed.ok).toBe(false);
    expect(failed.code).toBe("UPSTREAM_UNREACHABLE");
    expect(failed.message).toContain("terrain tile 404");
  });
});

describe("纯参数解析", () => {
  it("parseLonLat 校验范围", () => {
    expect(parseLonLat("116.391,39.907")).toEqual({ lon: 116.391, lat: 39.907 });
    expect(parseLonLat("200,10")).toBeUndefined();
    expect(parseLonLat("地名")).toBeUndefined();
  });

  it("parseBbox 校验四至与顺序", () => {
    expect(parseBbox("107.5,35.6,107.8,35.9")).toEqual({
      west: 107.5,
      south: 35.6,
      east: 107.8,
      north: 35.9,
    });
    expect(parseBbox("107.8,35.6,107.5,35.9")).toBeUndefined();
    expect(parseBbox("1,2,3")).toBeUndefined();
  });

  it("parseLayerType 归一化别名", () => {
    expect(parseLayerType("3DTiles")).toBe("3dtiles");
    expect(parseLayerType("tileset")).toBe("3dtiles");
    expect(parseLayerType("GeoJSON")).toBe("geojson");
    expect(parseLayerType("kml")).toBeUndefined();
  });

  it("parseJsonObject 接受对象/JSON 字符串，拒绝数组与坏 JSON", () => {
    expect(parseJsonObject('{"layers":"a"}', "options")).toEqual({
      ok: true,
      value: { layers: "a" },
    });
    expect(parseJsonObject({ a: 1 }, "options")).toEqual({ ok: true, value: { a: 1 } });
    expect(parseJsonObject("", "options")).toEqual({ ok: true, value: {} });
    expect(parseJsonObject("[1,2]", "options").ok).toBe(false);
    expect(parseJsonObject("{bad", "options").ok).toBe(false);
  });
});
