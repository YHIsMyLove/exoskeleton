import type { Viewer } from "cesium";
import * as Cesium from "cesium";
import {
  asTagged,
  fail,
  invalid,
  isRecord,
  type LayerType,
  parseJsonObject,
  parseLayerType,
  readOptionalString,
  readRequiredString,
} from "./exo-params.js";
import type { CapabilityFn, CapabilityReply } from "./exo-types.js";

/**
 * 通用图层域 5 条：入参是显式图层源描述（type/url/options），不依赖任何后端业务目录。
 * 图层对象上用 `exoId/exoName/exoType` 标记，查找时现扫 viewer 的 imageryLayers /
 * scene.primitives / dataSources，不额外维护影子注册表。
 */

export interface ExoCesiumLayer {
  layer_load: CapabilityFn;
  layer_unload: CapabilityFn;
  layer_list: CapabilityFn;
  layer_set_visible: CapabilityFn;
  layer_set_opacity: CapabilityFn;
}

type Collection = "imagery" | "primitive" | "dataSource";

interface FoundLayer {
  id: string;
  name: string;
  kind: string;
  collection: Collection;
  raw: unknown;
  tagged: Record<string, unknown>;
}

const SUPPORTED_TYPES: LayerType[] = ["imagery", "wms", "3dtiles", "geojson"];

type Built<T> = { ok: true; value: T } | { ok: false; message: string };

const isFillable = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

function readEnumNumber(
  options: Record<string, unknown>,
  key: string,
  min: number,
): Built<number | undefined> {
  const raw = options[key];
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < min) {
    return { ok: false, message: `options.${key} 必须是 ≥${min} 的数字` };
  }
  return { ok: true, value: raw };
}

function readOptionBoolean(
  options: Record<string, unknown>,
  key: string,
): Built<boolean | undefined> {
  const raw = options[key];
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (typeof raw !== "boolean") return { ok: false, message: `options.${key} 必须是布尔值` };
  return { ok: true, value: raw };
}

function readOptionColor(
  options: Record<string, unknown>,
  key: string,
): Built<Cesium.Color | undefined> {
  const raw = options[key];
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (typeof raw !== "string" || raw.trim() === "") {
    return { ok: false, message: `options.${key} 必须是 CSS 颜色字符串` };
  }
  const color = Cesium.Color.fromCssColorString(raw.trim());
  if (!color) return { ok: false, message: `options.${key} 不是合法颜色：${raw}` };
  return { ok: true, value: color };
}

function readOptionRectangle(
  options: Record<string, unknown>,
): Built<Cesium.Rectangle | undefined> {
  const raw = options.rectangle;
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  let parts: unknown[];
  if (typeof raw === "string") {
    parts = raw.split(",");
  } else if (Array.isArray(raw)) {
    parts = raw;
  } else {
    return { ok: false, message: 'options.rectangle 必须是 [west,south,east,north] 或 "w,s,e,n"' };
  }
  if (parts.length !== 4) {
    return { ok: false, message: "options.rectangle 需要 4 个经纬度数字" };
  }
  const nums = parts.map((part) => (typeof part === "string" ? Number(part.trim()) : part));
  if (nums.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
    return { ok: false, message: "options.rectangle 的 4 个值都必须是数字" };
  }
  const [west, south, east, north] = nums as number[];
  if (west < -180 || east > 180 || south < -90 || north > 90 || west >= east || south >= north) {
    return { ok: false, message: "options.rectangle 范围非法" };
  }
  return { ok: true, value: Cesium.Rectangle.fromDegrees(west, south, east, north) };
}

function readOptionParameters(
  options: Record<string, unknown>,
  key: string,
): Built<Record<string, string | number | boolean> | undefined> {
  const raw = options[key];
  if (raw === undefined || raw === null) return { ok: true, value: undefined };
  if (!isRecord(raw)) return { ok: false, message: `options.${key} 必须是对象` };
  const out: Record<string, string | number | boolean> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      return { ok: false, message: `options.${key}.${name} 必须是字符串/数字/布尔` };
    }
    out[name] = value;
  }
  return { ok: true, value: out };
}

function buildImageryOptions(
  options: Record<string, unknown>,
): Built<Cesium.UrlTemplateImageryProvider.ConstructorOptions> {
  const minLevel = readEnumNumber(options, "minimumLevel", 0);
  const maxLevel = readEnumNumber(options, "maximumLevel", 0);
  const tileWidth = readEnumNumber(options, "tileWidth", 1);
  const tileHeight = readEnumNumber(options, "tileHeight", 1);
  const rectangle = readOptionRectangle(options);
  if (!minLevel.ok) return minLevel;
  if (!maxLevel.ok) return maxLevel;
  if (!tileWidth.ok) return tileWidth;
  if (!tileHeight.ok) return tileHeight;
  if (!rectangle.ok) return rectangle;
  const value: Cesium.UrlTemplateImageryProvider.ConstructorOptions = { url: "" };
  if (minLevel.value !== undefined) value.minimumLevel = minLevel.value;
  if (maxLevel.value !== undefined) value.maximumLevel = maxLevel.value;
  if (tileWidth.value !== undefined) value.tileWidth = tileWidth.value;
  if (tileHeight.value !== undefined) value.tileHeight = tileHeight.value;
  if (rectangle.value !== undefined) value.rectangle = rectangle.value;
  if (isFillable(options.credit)) value.credit = options.credit;
  if (typeof options.subdomains === "string") value.subdomains = options.subdomains;
  return { ok: true, value };
}

function buildWmsOptions(
  options: Record<string, unknown>,
): Built<Cesium.WebMapServiceImageryProvider.ConstructorOptions> {
  const layers = options.layers;
  if (!isFillable(layers)) {
    return { ok: false, message: "wms 图层需要 options.layers（非空字符串）" };
  }
  const minLevel = readEnumNumber(options, "minimumLevel", 0);
  const maxLevel = readEnumNumber(options, "maximumLevel", 0);
  const tileWidth = readEnumNumber(options, "tileWidth", 1);
  const tileHeight = readEnumNumber(options, "tileHeight", 1);
  const rectangle = readOptionRectangle(options);
  const enablePick = readOptionBoolean(options, "enablePickFeatures");
  const parameters = readOptionParameters(options, "parameters");
  const getFeatureInfoParameters = readOptionParameters(options, "getFeatureInfoParameters");
  if (!minLevel.ok) return minLevel;
  if (!maxLevel.ok) return maxLevel;
  if (!tileWidth.ok) return tileWidth;
  if (!tileHeight.ok) return tileHeight;
  if (!rectangle.ok) return rectangle;
  if (!enablePick.ok) return enablePick;
  if (!parameters.ok) return parameters;
  if (!getFeatureInfoParameters.ok) return getFeatureInfoParameters;
  const value: Cesium.WebMapServiceImageryProvider.ConstructorOptions = {
    url: "",
    layers: layers.trim(),
  };
  if (minLevel.value !== undefined) value.minimumLevel = minLevel.value;
  if (maxLevel.value !== undefined) value.maximumLevel = maxLevel.value;
  if (tileWidth.value !== undefined) value.tileWidth = tileWidth.value;
  if (tileHeight.value !== undefined) value.tileHeight = tileHeight.value;
  if (rectangle.value !== undefined) value.rectangle = rectangle.value;
  if (enablePick.value !== undefined) value.enablePickFeatures = enablePick.value;
  if (parameters.value !== undefined) value.parameters = parameters.value;
  if (getFeatureInfoParameters.value !== undefined) {
    value.getFeatureInfoParameters = getFeatureInfoParameters.value;
  }
  return { ok: true, value };
}

function buildTilesetOptions(
  options: Record<string, unknown>,
): Built<Cesium.Cesium3DTileset.ConstructorOptions> {
  const maxError = readEnumNumber(options, "maximumScreenSpaceError", 0);
  const dynamicScreenSpaceError = readOptionBoolean(options, "dynamicScreenSpaceError");
  const skipLevelOfDetail = readOptionBoolean(options, "skipLevelOfDetail");
  const preloadWhenHidden = readOptionBoolean(options, "preloadWhenHidden");
  const cullRequestsWhileMoving = readOptionBoolean(options, "cullRequestsWhileMoving");
  if (!maxError.ok) return maxError;
  if (!dynamicScreenSpaceError.ok) return dynamicScreenSpaceError;
  if (!skipLevelOfDetail.ok) return skipLevelOfDetail;
  if (!preloadWhenHidden.ok) return preloadWhenHidden;
  if (!cullRequestsWhileMoving.ok) return cullRequestsWhileMoving;
  const value: Cesium.Cesium3DTileset.ConstructorOptions = {};
  if (maxError.value !== undefined) value.maximumScreenSpaceError = maxError.value;
  if (dynamicScreenSpaceError.value !== undefined) {
    value.dynamicScreenSpaceError = dynamicScreenSpaceError.value;
  }
  if (skipLevelOfDetail.value !== undefined) value.skipLevelOfDetail = skipLevelOfDetail.value;
  if (preloadWhenHidden.value !== undefined) value.preloadWhenHidden = preloadWhenHidden.value;
  if (cullRequestsWhileMoving.value !== undefined) {
    value.cullRequestsWhileMoving = cullRequestsWhileMoving.value;
  }
  return { ok: true, value };
}

function buildGeoJsonOptions(
  options: Record<string, unknown>,
): Built<Cesium.GeoJsonDataSource.LoadOptions> {
  const markerSize = readEnumNumber(options, "markerSize", 1);
  const strokeWidth = readEnumNumber(options, "strokeWidth", 0);
  const clampToGround = readOptionBoolean(options, "clampToGround");
  const markerColor = readOptionColor(options, "markerColor");
  const strokeColor = readOptionColor(options, "strokeColor");
  const fillColor = readOptionColor(options, "fillColor");
  if (!markerSize.ok) return markerSize;
  if (!strokeWidth.ok) return strokeWidth;
  if (!clampToGround.ok) return clampToGround;
  if (!markerColor.ok) return markerColor;
  if (!strokeColor.ok) return strokeColor;
  if (!fillColor.ok) return fillColor;
  const value: Cesium.GeoJsonDataSource.LoadOptions = {};
  if (markerSize.value !== undefined) value.markerSize = markerSize.value;
  if (strokeWidth.value !== undefined) value.strokeWidth = strokeWidth.value;
  if (clampToGround.value !== undefined) value.clampToGround = clampToGround.value;
  if (markerColor.value !== undefined) value.markerColor = markerColor.value;
  if (strokeColor.value !== undefined) value.stroke = strokeColor.value;
  if (fillColor.value !== undefined) value.fill = fillColor.value;
  return { ok: true, value };
}

function pushTagged(
  found: FoundLayer[],
  value: unknown,
  collection: Collection,
  fallbackKind: string,
): void {
  const tagged = asTagged(value);
  if (!tagged || !isFillable(tagged.exoId)) return;
  const kind = isFillable(tagged.exoType) ? tagged.exoType : fallbackKind;
  found.push({
    id: tagged.exoId,
    name: isFillable(tagged.exoName) ? tagged.exoName : tagged.exoId,
    kind,
    collection,
    raw: value,
    tagged,
  });
}

function layersOf(viewer: Viewer): FoundLayer[] {
  const found: FoundLayer[] = [];
  for (let i = 0; i < viewer.imageryLayers.length; i += 1) {
    pushTagged(found, viewer.imageryLayers.get(i), "imagery", "imagery");
  }
  for (let i = 0; i < viewer.scene.primitives.length; i += 1) {
    pushTagged(found, viewer.scene.primitives.get(i), "primitive", "3dtiles");
  }
  for (let i = 0; i < viewer.dataSources.length; i += 1) {
    pushTagged(found, viewer.dataSources.get(i), "dataSource", "geojson");
  }
  return found;
}

function counts(viewer: Viewer): Record<string, number> {
  return {
    layers: viewer.imageryLayers.length,
    primitives: viewer.scene.primitives.length,
    dataSources: viewer.dataSources.length,
  };
}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export function createExoCesiumLayer(viewer: Viewer): ExoCesiumLayer {
  let seq = 0;
  const nextId = (kind: LayerType): string => {
    let candidate = "";
    do {
      seq += 1;
      candidate = `${kind}-${seq}`;
    } while (layersOf(viewer).some((layer) => layer.id === candidate));
    return candidate;
  };

  const withLayer = (
    params: Record<string, unknown>,
    action: (layer: FoundLayer) => CapabilityReply | Promise<CapabilityReply>,
  ): CapabilityReply | Promise<CapabilityReply> => {
    const id = readRequiredString(params, "layerId", "id");
    if (!id) return invalid("缺少参数：layerId");
    const layer = layersOf(viewer).find((item) => item.id === id);
    if (!layer) return invalid(`图层不存在或未加载：${id}`);
    return action(layer);
  };

  return {
    layer_load: async (params) => {
      const rawType = readRequiredString(params, "type");
      if (!rawType) return invalid("缺少参数：type");
      const kind = parseLayerType(rawType);
      if (!kind) {
        return invalid(`不支持的图层类型：${rawType}；可选：${SUPPORTED_TYPES.join(" / ")}`);
      }
      const url = readRequiredString(params, "url");
      if (!url) return invalid("缺少参数：url");
      const parsedOptions = parseJsonObject(params.options, "options");
      if (!parsedOptions.ok) return invalid(parsedOptions.message);
      const options = parsedOptions.value;
      const id = readOptionalString(params, "layerId", "id") ?? nextId(kind);
      if (layersOf(viewer).some((layer) => layer.id === id)) {
        return invalid(`图层 id 已存在：${id}`);
      }
      const name = readOptionalString(params, "name") ?? readOptionalString(options, "name") ?? id;

      const tag = (value: unknown): void => {
        if (typeof value === "object" && value !== null) {
          Object.assign(value, { exoId: id, exoName: name, exoType: kind });
        }
      };

      if (kind === "imagery") {
        const built = buildImageryOptions(options);
        if (!built.ok) return invalid(built.message);
        try {
          const provider = new Cesium.UrlTemplateImageryProvider({ ...built.value, url });
          const layer = viewer.imageryLayers.addImageryProvider(provider);
          tag(layer);
        } catch (error: unknown) {
          return fail("UPSTREAM_UNREACHABLE", `影像图层加载失败：${url}（${errorMessage(error)}）`);
        }
        return {
          ok: true,
          result: { id, name, type: kind, ...counts(viewer) },
          message: `已加载影像图层 ${name}`,
        };
      }

      if (kind === "wms") {
        const built = buildWmsOptions(options);
        if (!built.ok) return invalid(built.message);
        try {
          const provider = new Cesium.WebMapServiceImageryProvider({ ...built.value, url });
          const layer = viewer.imageryLayers.addImageryProvider(provider);
          tag(layer);
        } catch (error: unknown) {
          return fail("UPSTREAM_UNREACHABLE", `WMS 图层加载失败：${url}（${errorMessage(error)}）`);
        }
        return {
          ok: true,
          result: { id, name, type: kind, ...counts(viewer) },
          message: `已加载 WMS 图层 ${name}`,
        };
      }

      if (kind === "3dtiles") {
        const built = buildTilesetOptions(options);
        if (!built.ok) return invalid(built.message);
        try {
          const tileset = await Cesium.Cesium3DTileset.fromUrl(url, built.value);
          tag(tileset);
          viewer.scene.primitives.add(tileset);
        } catch (error: unknown) {
          return fail(
            "UPSTREAM_UNREACHABLE",
            `3DTiles 图层加载失败：${url}（${errorMessage(error)}）`,
          );
        }
        return {
          ok: true,
          result: { id, name, type: kind, ...counts(viewer) },
          message: `已加载 3DTiles 图层 ${name}`,
        };
      }

      const built = buildGeoJsonOptions(options);
      if (!built.ok) return invalid(built.message);
      try {
        const dataSource = await Cesium.GeoJsonDataSource.load(url, built.value);
        tag(dataSource);
        viewer.dataSources.add(dataSource);
      } catch (error: unknown) {
        return fail(
          "UPSTREAM_UNREACHABLE",
          `GeoJSON 图层加载失败：${url}（${errorMessage(error)}）`,
        );
      }
      return {
        ok: true,
        result: { id, name, type: kind, ...counts(viewer) },
        message: `已加载 GeoJSON 图层 ${name}`,
      };
    },

    layer_unload: async (params) =>
      withLayer(params, (layer) => {
        if (layer.collection === "imagery") {
          viewer.imageryLayers.remove(layer.raw as Cesium.ImageryLayer, true);
        } else if (layer.collection === "primitive") {
          viewer.scene.primitives.remove(layer.raw as Cesium.Primitive);
          const destroyable = layer.raw as { destroy?: () => void };
          if (typeof destroyable.destroy === "function") destroyable.destroy();
        } else {
          viewer.dataSources.remove(layer.raw as Cesium.DataSource, true);
        }
        return {
          ok: true,
          result: { id: layer.id, type: layer.kind, ...counts(viewer) },
          message: `已卸载图层 ${layer.name}`,
        };
      }),

    layer_list: async () => {
      const layers = layersOf(viewer).map(({ id, name, kind, tagged }) => ({
        id,
        name,
        type: kind,
        visible: tagged.show !== false,
        opacity: typeof tagged.alpha === "number" ? tagged.alpha : undefined,
      }));
      return { ok: true, result: layers, message: `共 ${layers.length} 个已加载图层` };
    },

    layer_set_visible: async (params) => {
      const visible = params.visible;
      if (typeof visible !== "boolean") {
        return invalid("visible 必须是布尔值 true/false");
      }
      return withLayer(params, (layer) => {
        layer.tagged.show = visible;
        return {
          ok: true,
          result: { id: layer.id, visible },
          message: `图层 ${layer.name} 已${visible ? "显示" : "隐藏"}`,
        };
      });
    },

    layer_set_opacity: async (params) => {
      const raw = params.opacity;
      const opacity =
        typeof raw === "number"
          ? raw
          : typeof raw === "string" && raw.trim() !== ""
            ? Number(raw)
            : Number.NaN;
      if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
        return invalid("opacity 必须是 0~1 的数字");
      }
      return withLayer(params, (layer) => {
        if (typeof layer.tagged.alpha !== "number") {
          return invalid(`图层 ${layer.id} 不支持透明度（仅影像图层支持）`);
        }
        layer.tagged.alpha = opacity;
        return {
          ok: true,
          result: { id: layer.id, opacity },
          message: `图层 ${layer.name} 透明度设为 ${opacity}`,
        };
      });
    },
  };
}
