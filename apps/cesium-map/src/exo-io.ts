import type { Viewer } from "cesium";
import * as Cesium from "cesium";
import type { CapabilityFn } from "./client.js";

/**
 * 图层树 / 地名搜索两条外部 IO：只调后端并操作 Cesium，不建影子状态。
 * 失败必须显式报错：后端不可达 → UPSTREAM_UNREACHABLE；id 不在目录 → INVALID_PARAMS；
 * 绝不"没加载也说 ok"，也绝不编造坐标。
 */

const REQUEST_TIMEOUT_MS = 5000;
const POI_LIMIT = 5;

export interface ExoCesiumIo {
  layer_load: CapabilityFn;
  layer_unload: CapabilityFn;
  poi_search: CapabilityFn;
}

interface LayerDef {
  id: string;
  name: string;
  kind: "imagery" | "tileset";
  url: string;
}

interface Poi {
  name: string;
  lon: number;
  lat: number;
}

/** 后端返回不合法/不可达；能力层统一折成 UPSTREAM_UNREACHABLE。 */
class UpstreamError extends Error {}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const pickString = (record: Record<string, unknown>, keys: string[]): string | undefined => {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return undefined;
};

const pickNumber = (record: Record<string, unknown>, keys: string[]): number | undefined => {
  for (const key of keys) {
    const value = record[key];
    const number = typeof value === "number" ? value : Number(value);
    if (Number.isFinite(number)) return number;
  }
  return undefined;
};

/** 递归收集 payload 里所有数组：后端包装层（data/records/rows）不确定，按结构找。 */
function collectArrays(value: unknown, out: unknown[][] = []): unknown[][] {
  if (Array.isArray(value)) {
    out.push(value);
    for (const item of value) collectArrays(item, out);
  } else if (isRecord(value)) {
    for (const item of Object.values(value)) collectArrays(item, out);
  }
  return out;
}

const apiUrl = (base: string, path: string): string => `${base.replace(/\/+$/, "")}${path}`;

async function postJson(url: string, body: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error: unknown) {
    throw new UpstreamError(error instanceof Error ? error.message : String(error));
  }
  if (!response.ok) throw new UpstreamError(`HTTP ${response.status}`);
  try {
    return await response.json();
  } catch {
    throw new UpstreamError("响应不是合法 JSON");
  }
}

function toLayerDef(value: unknown): LayerDef | undefined {
  if (!isRecord(value)) return undefined;
  const id = pickString(value, ["id", "layerId", "layerCode", "code"]);
  const url = pickString(value, ["url", "layerUrl", "serviceUrl", "href"]);
  if (!id || !url) return undefined;
  const name = pickString(value, ["name", "layerName", "title"]) ?? id;
  const type = (pickString(value, ["type", "layerType", "dataType", "format"]) ?? "").toLowerCase();
  const kind = /3d|tiles|model|bim/.test(type) ? "tileset" : "imagery";
  return { id, name, kind, url };
}

/** 每次调用现拉目录：后端停了必须立刻报不可达，不能拿启动时的缓存假装可用。 */
async function fetchCatalogs(base: string): Promise<LayerDef[]> {
  const payload = await postJson(apiUrl(base, "/api/t-base-layer-plan/layers"), {});
  for (const array of collectArrays(payload)) {
    const defs = array.map(toLayerDef).filter((def): def is LayerDef => def !== undefined);
    if (defs.length > 0) return defs;
  }
  throw new UpstreamError("图层树响应里没有可用图层（需要 id + url）");
}

function findLoaded(
  viewer: Viewer,
  id: string,
):
  | { kind: "imagery"; layer: Cesium.ImageryLayer }
  | { kind: "tileset"; tileset: Cesium.Cesium3DTileset }
  | undefined {
  for (let i = 0; i < viewer.imageryLayers.length; i += 1) {
    const layer = viewer.imageryLayers.get(i);
    if ((layer as Cesium.ImageryLayer & { exoId?: string }).exoId === id)
      return { kind: "imagery", layer };
  }
  for (let i = 0; i < viewer.scene.primitives.length; i += 1) {
    const primitive = viewer.scene.primitives.get(i);
    if (
      primitive instanceof Cesium.Cesium3DTileset &&
      (primitive as Cesium.Cesium3DTileset & { exoId?: string }).exoId === id
    ) {
      return { kind: "tileset", tileset: primitive };
    }
  }
  return undefined;
}

function toPoi(value: unknown): Poi | undefined {
  if (!isRecord(value)) return undefined;
  const name = pickString(value, ["name", "poiName", "title"]);
  const lon = pickNumber(value, ["lonWgs84", "lonWgs_84", "lon", "longitude"]);
  const lat = pickNumber(value, ["latWgs_84", "latWgs84", "lat", "latitude"]);
  return name !== undefined && lon !== undefined && lat !== undefined
    ? { name, lon, lat }
    : undefined;
}

function totalOf(payload: unknown, fallback: number): number {
  const arrays = collectArrays(payload);
  for (const array of arrays) {
    for (const item of array) {
      if (!isRecord(item)) continue;
      const total = pickNumber(item, ["total", "totalCount", "count"]);
      if (total !== undefined) return total;
    }
  }
  for (const key of ["total", "totalCount", "count"]) {
    if (!isRecord(payload)) break;
    const value = pickNumber(payload, [key]);
    if (value !== undefined) return value;
  }
  return fallback;
}

export async function prefetchLayerCatalog(base: string): Promise<void> {
  try {
    const defs = await fetchCatalogs(base);
    console.info(`[cesium] 图层目录 ${defs.length} 条已就绪（仅日志，调用时重新拉取）`);
  } catch (error: unknown) {
    console.warn(
      `[cesium] 图层目录预取失败：${error instanceof Error ? error.message : String(error)}；layer_load 会返回 UPSTREAM_UNREACHABLE`,
    );
  }
}

export function createExoCesiumIo(viewer: Viewer, base: string): ExoCesiumIo {
  return {
    layer_load: async (params) => {
      const layerId = typeof params.layerId === "string" ? params.layerId.trim() : "";
      if (layerId === "") {
        return { ok: false, code: "INVALID_PARAMS", message: "缺少参数：layerId" };
      }

      let defs: LayerDef[];
      try {
        defs = await fetchCatalogs(base);
      } catch (error: unknown) {
        return {
          ok: false,
          code: "UPSTREAM_UNREACHABLE",
          message: `图层树服务不可达：${error instanceof Error ? error.message : String(error)}`,
        };
      }

      const def = defs.find((item) => item.id === layerId);
      if (!def) {
        return {
          ok: false,
          code: "INVALID_PARAMS",
          message: `图层不在可加载目录中：${layerId}（目录 ${defs.length} 条）`,
        };
      }

      const existing = findLoaded(viewer, layerId);
      if (existing) {
        return {
          ok: true,
          result: { id: layerId, alreadyLoaded: true },
          message: `图层 ${layerId} 已在场景中`,
        };
      }

      if (def.kind === "tileset") {
        let tileset: Cesium.Cesium3DTileset;
        try {
          tileset = await Cesium.Cesium3DTileset.fromUrl(def.url);
        } catch (error: unknown) {
          return {
            ok: false,
            code: "UPSTREAM_UNREACHABLE",
            message: `图层资源加载失败：${def.url}（${error instanceof Error ? error.message : String(error)}）`,
          };
        }
        Object.assign(tileset, { exoId: def.id, exoName: def.name });
        viewer.scene.primitives.add(tileset);
        return {
          ok: true,
          result: {
            id: layerId,
            name: def.name,
            kind: "tileset",
            primitives: viewer.scene.primitives.length,
          },
          message: `已加载 3DTiles 图层 ${def.name}`,
        };
      }

      const provider = new Cesium.UrlTemplateImageryProvider({ url: def.url });
      const layer = viewer.imageryLayers.addImageryProvider(provider);
      Object.assign(layer, { exoId: def.id, exoName: def.name });
      return {
        ok: true,
        result: {
          id: layerId,
          name: def.name,
          kind: "imagery",
          layers: viewer.imageryLayers.length,
        },
        message: `已加载影像图层 ${def.name}`,
      };
    },

    layer_unload: async (params) => {
      const layerId = typeof params.layerId === "string" ? params.layerId.trim() : "";
      if (layerId === "") {
        return { ok: false, code: "INVALID_PARAMS", message: "缺少参数：layerId" };
      }
      const found = findLoaded(viewer, layerId);
      if (!found) {
        return { ok: false, code: "INVALID_PARAMS", message: `图层不在场景中：${layerId}` };
      }
      if (found.kind === "imagery") {
        viewer.imageryLayers.remove(found.layer, true);
      } else {
        viewer.scene.primitives.remove(found.tileset);
        found.tileset.destroy();
      }
      return {
        ok: true,
        result: {
          id: layerId,
          layers: viewer.imageryLayers.length,
          primitives: viewer.scene.primitives.length,
        },
        message: `已卸载图层 ${layerId}`,
      };
    },

    poi_search: async (params) => {
      const keyword = typeof params.keyword === "string" ? params.keyword.trim() : "";
      if (keyword === "") {
        return { ok: false, code: "INVALID_PARAMS", message: "缺少参数：keyword" };
      }
      const form = new FormData();
      form.append("name", keyword);
      form.append("pageSize", String(POI_LIMIT));
      form.append("current", "1");

      let payload: unknown;
      try {
        const response = await fetch(apiUrl(base, "/cimServer/cim/poi/findByName"), {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        if (!response.ok) throw new UpstreamError(`HTTP ${response.status}`);
        payload = await response.json();
      } catch (error: unknown) {
        return {
          ok: false,
          code: "UPSTREAM_UNREACHABLE",
          message: `POI 服务不可达：${error instanceof Error ? error.message : String(error)}`,
        };
      }

      const pois: Poi[] = [];
      for (const array of collectArrays(payload)) {
        for (const item of array) {
          const poi = toPoi(item);
          if (poi) pois.push(poi);
        }
        if (pois.length > 0) break;
      }
      const items = pois.slice(0, POI_LIMIT);
      const total = totalOf(payload, pois.length);
      if (items.length === 0) {
        return {
          ok: true,
          result: { items: [], total: 0 },
          message: `没有找到「${keyword}」相关地名`,
        };
      }
      return {
        ok: true,
        result: { items, total },
        message: `找到 ${total} 条，返回前 ${items.length} 条；需要定位请再用 camera_fly_to`,
      };
    },
  };
}
