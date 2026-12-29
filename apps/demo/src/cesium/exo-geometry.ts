import type { Viewer } from "cesium";
import * as Cesium from "cesium";
import {
  asTagged,
  invalid,
  isRecord,
  type LonLat,
  parseJsonObject,
  readOptionalString,
  readRequiredString,
} from "./exo-params.js";
import type { CapabilityFn, CapabilityReply } from "./exo-types.js";

/**
 * 几何域 4 条：把明确的 GeoJSON 几何/要素加载成独立 dataSource，与业务图层无关。
 * 每条几何 dataSource 用 `exoGeometryId` 标记，layer_list 不会把它当图层列出。
 */

export interface ExoCesiumGeometry {
  geometry_load: CapabilityFn;
  geometry_remove: CapabilityFn;
  geometry_clear: CapabilityFn;
  geometry_list: CapabilityFn;
}

interface FoundGeometry {
  id: string;
  name: string;
  type: string | undefined;
  dataSource: Cesium.DataSource;
  tagged: Record<string, unknown>;
}

interface GeometryOptions {
  name?: string;
  load: Cesium.GeoJsonDataSource.LoadOptions;
}

const GEOJSON_GEOMETRY_TYPES = new Set([
  "Point",
  "MultiPoint",
  "LineString",
  "MultiLineString",
  "Polygon",
  "MultiPolygon",
  "GeometryCollection",
]);

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

function geometriesOf(viewer: Viewer): FoundGeometry[] {
  const found: FoundGeometry[] = [];
  for (let i = 0; i < viewer.dataSources.length; i += 1) {
    const dataSource = viewer.dataSources.get(i);
    const tagged = asTagged(dataSource);
    if (!tagged) continue;
    const id = tagged.exoGeometryId;
    if (typeof id !== "string" || id.trim() === "") continue;
    found.push({
      id: id.trim(),
      name: typeof tagged.exoGeometryName === "string" ? tagged.exoGeometryName : id.trim(),
      type: typeof tagged.exoGeometryType === "string" ? tagged.exoGeometryType : undefined,
      dataSource,
      tagged,
    });
  }
  return found;
}

function entityCount(dataSource: Cesium.DataSource): number {
  const entities = dataSource.entities as { values?: unknown[] } | undefined;
  return Array.isArray(entities?.values) ? entities.values.length : 0;
}

function parseGeoJsonInput(
  raw: unknown,
): { ok: true; value: Record<string, unknown> } | { ok: false; message: string } {
  let parsed: unknown = raw;
  if (typeof raw === "string") {
    const text = raw.trim();
    if (text === "") return { ok: false, message: "geojson 不能为空" };
    try {
      parsed = JSON.parse(text);
    } catch {
      return { ok: false, message: "geojson 不是合法 JSON" };
    }
  }
  if (!isRecord(parsed)) {
    return { ok: false, message: "geojson 必须是 GeoJSON 对象或 JSON 字符串" };
  }
  const type = parsed.type;
  if (typeof type !== "string") {
    return { ok: false, message: "geojson 缺少 type 字段" };
  }
  if (type === "Feature" || type === "FeatureCollection" || type === "Topology") {
    return { ok: true, value: parsed };
  }
  if (GEOJSON_GEOMETRY_TYPES.has(type)) {
    return {
      ok: true,
      value: { type: "Feature", properties: {}, geometry: parsed },
    };
  }
  return { ok: false, message: `不支持的 GeoJSON type：${type}` };
}

function parseColor(
  options: Record<string, unknown>,
  key: string,
): { ok: true; value?: Cesium.Color } | { ok: false; message: string } {
  const raw = options[key];
  if (raw === undefined || raw === null) return { ok: true };
  if (typeof raw !== "string" || raw.trim() === "") {
    return { ok: false, message: `options.${key} 必须是 CSS 颜色字符串` };
  }
  const color = Cesium.Color.fromCssColorString(raw.trim());
  if (!color) return { ok: false, message: `options.${key} 不是合法颜色：${raw}` };
  return { ok: true, value: color };
}

function buildGeometryOptions(
  params: Record<string, unknown>,
  options: Record<string, unknown>,
): { ok: true; value: GeometryOptions } | { ok: false; message: string } {
  const load: Cesium.GeoJsonDataSource.LoadOptions = {};

  const markerColor = parseColor(options, "markerColor");
  const strokeColor = parseColor(options, "strokeColor");
  const fillColor = parseColor(options, "fillColor");
  if (!markerColor.ok) return markerColor;
  if (!strokeColor.ok) return strokeColor;
  if (!fillColor.ok) return fillColor;
  if (markerColor.value) load.markerColor = markerColor.value;
  if (strokeColor.value) load.stroke = strokeColor.value;
  if (fillColor.value) load.fill = fillColor.value;

  if (options.markerSize !== undefined) {
    const value = options.markerSize;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      return { ok: false, message: "options.markerSize 必须是正数" };
    }
    load.markerSize = value;
  }
  if (options.strokeWidth !== undefined) {
    const value = options.strokeWidth;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      return { ok: false, message: "options.strokeWidth 必须是 ≥0 的数字" };
    }
    load.strokeWidth = value;
  }
  if (options.clampToGround !== undefined) {
    if (typeof options.clampToGround !== "boolean") {
      return { ok: false, message: "options.clampToGround 必须是布尔值" };
    }
    load.clampToGround = options.clampToGround;
  }
  // 模型/调用方常传 heightReference；只支持贴地语义，不能静默忽略
  if (options.heightReference !== undefined) {
    const raw = options.heightReference;
    if (raw !== "CLAMP_TO_GROUND" && raw !== "NONE") {
      return {
        ok: false,
        message: 'options.heightReference 只支持 "CLAMP_TO_GROUND" / "NONE"',
      };
    }
    if (raw === "CLAMP_TO_GROUND") {
      if (load.clampToGround === false) {
        return {
          ok: false,
          message: "clampToGround=false 与 heightReference=CLAMP_TO_GROUND 冲突",
        };
      }
      load.clampToGround = true;
    } else if (load.clampToGround === true) {
      return { ok: false, message: "clampToGround=true 与 heightReference=NONE 冲突" };
    }
  }

  return {
    ok: true,
    value: {
      name: readOptionalString(params, "name") ?? readOptionalString(options, "name"),
      load,
    },
  };
}

/**
 * clampToGround=true 时把点里的 z=0 去掉。
 *
 * Cesium GeoJsonDataSource 只对「坐标长度=2」的 Point 设 CLAMP_TO_GROUND：
 * `[lon,lat,0]` 会被当成真实高度 0 米，可能被地形高程遮盖；
 * 多边形/折线带 z=0 时也会被当成 perPositionHeight 而非贴地。
 * 这里只剥离明确的 0 高程；非零高程意味着调用方想用绝对高度，保持原样。
 */
function stripZeroElevation(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  if (value.length === 3 && value.every((item) => typeof item === "number") && value[2] === 0) {
    return [value[0], value[1]];
  }
  return value.map(stripZeroElevation);
}

function clampableGeometry(geometry: unknown): unknown {
  if (!isRecord(geometry)) return geometry;
  if (geometry.type === "GeometryCollection") {
    return {
      ...geometry,
      geometries: Array.isArray(geometry.geometries)
        ? geometry.geometries.map(clampableGeometry)
        : geometry.geometries,
    };
  }
  if ("coordinates" in geometry) {
    return { ...geometry, coordinates: stripZeroElevation(geometry.coordinates) };
  }
  return geometry;
}

export function normalizeClampToGroundGeoJson(
  value: Record<string, unknown>,
): Record<string, unknown> {
  if (value.type === "Feature") {
    return { ...value, geometry: clampableGeometry(value.geometry) };
  }
  if (value.type === "FeatureCollection") {
    return {
      ...value,
      features: Array.isArray(value.features)
        ? value.features.map((feature) =>
            isRecord(feature)
              ? { ...feature, geometry: clampableGeometry(feature.geometry) }
              : feature,
          )
        : value.features,
    };
  }
  if (typeof value.type === "string" && "coordinates" in value) {
    return clampableGeometry(value) as Record<string, unknown>;
  }
  return value;
}

/** 读取 polyline.positions：兼容 ConstantProperty/CallbackProperty 与测试里的裸数组。 */
function polylinePositionsOf(entity: unknown): unknown[] {
  if (!isRecord(entity)) return [];
  const polyline = asTagged(entity.polyline);
  if (!polyline) return [];
  const positions = polyline.positions;
  if (Array.isArray(positions)) return positions;
  if (isRecord(positions) && typeof positions.getValue === "function") {
    try {
      const value = (positions as { getValue: (time: Cesium.JulianDate) => unknown }).getValue(
        Cesium.JulianDate.now(),
      );
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  }
  return [];
}

function polylinePointsOf(entity: unknown): LonLat[] {
  const points: LonLat[] = [];
  for (const position of polylinePositionsOf(entity)) {
    try {
      const cartographic = Cesium.Cartographic.fromCartesian(position as Cesium.Cartesian3);
      if (!cartographic) continue;
      const lon = Cesium.Math.toDegrees(cartographic.longitude);
      const lat = Cesium.Math.toDegrees(cartographic.latitude);
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
      if (lon < -180 || lon > 180 || lat < -90 || lat > 90) continue;
      points.push({ lon, lat });
    } catch {
      // 非 Cartesian3 的异常位置直接跳过
    }
  }
  return points;
}

export type GeometryLineResult = { ok: true; points: LonLat[] } | { ok: false; message: string };

/**
 * 从已加载的几何里取出一条可供沿线飞行使用的折线：
 * 几何不存在或只含点/面时报错；多条折线取点数最多的一条。
 */
export function geometryLinePoints(viewer: Viewer, geometryId: string): GeometryLineResult {
  const found = geometriesOf(viewer).find((item) => item.id === geometryId);
  if (!found) return { ok: false, message: `几何不存在：${geometryId}` };
  const entities = (found.dataSource.entities as { values?: unknown[] } | undefined)?.values;
  const lines: LonLat[][] = [];
  for (const entity of Array.isArray(entities) ? entities : []) {
    const points = polylinePointsOf(entity);
    if (points.length >= 2) lines.push(points);
  }
  if (lines.length === 0) {
    return { ok: false, message: `几何 ${geometryId} 不含折线，无法沿线飞行` };
  }
  lines.sort((a, b) => b.length - a.length);
  return { ok: true, points: lines[0] };
}

export function createExoCesiumGeometry(viewer: Viewer): ExoCesiumGeometry {
  let seq = 0;
  const nextId = (): string => {
    let candidate = "";
    do {
      seq += 1;
      candidate = `geometry-${seq}`;
    } while (geometriesOf(viewer).some((item) => item.id === candidate));
    return candidate;
  };

  const withGeometry = async (
    params: Record<string, unknown>,
    action: (item: FoundGeometry) => CapabilityReply,
  ): Promise<CapabilityReply> => {
    const id = readRequiredString(params, "geometryId", "id");
    if (!id) return invalid("缺少参数：geometryId");
    const found = geometriesOf(viewer).find((item) => item.id === id);
    if (!found) return invalid(`几何不存在：${id}`);
    return action(found);
  };

  return {
    geometry_load: async (params) => {
      const rawGeoJson = params.geojson ?? params.geometry ?? params.data;
      const geoJson = parseGeoJsonInput(rawGeoJson);
      if (!geoJson.ok) return invalid(geoJson.message);

      const parsedOptions = parseJsonObject(params.options, "options");
      if (!parsedOptions.ok) return invalid(parsedOptions.message);
      const built = buildGeometryOptions(params, parsedOptions.value);
      if (!built.ok) return invalid(built.message);

      const id = readOptionalString(params, "geometryId", "id") ?? nextId();
      if (geometriesOf(viewer).some((item) => item.id === id)) {
        return invalid(`几何 id 已存在：${id}`);
      }
      const name = built.value.name ?? id;

      let dataSource: Cesium.GeoJsonDataSource;
      try {
        const loadValue =
          built.value.load.clampToGround === true
            ? normalizeClampToGroundGeoJson(geoJson.value)
            : geoJson.value;
        dataSource = await Cesium.GeoJsonDataSource.load(loadValue, built.value.load);
      } catch (error: unknown) {
        return invalid(`GeoJSON 加载失败：${errorMessage(error)}`);
      }
      const type = typeof geoJson.value.type === "string" ? geoJson.value.type : undefined;
      Object.assign(dataSource, {
        exoGeometryId: id,
        exoGeometryName: name,
        exoGeometryType: type,
      });
      viewer.dataSources.add(dataSource);
      const entities = entityCount(dataSource);
      return {
        ok: true,
        result: { id, name, type, entities },
        message: `已加载几何 ${name}（${entities} 个要素）`,
      };
    },

    geometry_remove: async (params) =>
      withGeometry(params, (item) => {
        viewer.dataSources.remove(item.dataSource, true);
        return {
          ok: true,
          result: { id: item.id, remaining: geometriesOf(viewer).length },
          message: `已移除几何 ${item.name}`,
        };
      }),

    geometry_clear: async () => {
      const items = geometriesOf(viewer);
      for (const item of items) viewer.dataSources.remove(item.dataSource, true);
      return {
        ok: true,
        result: { removed: items.length, remaining: geometriesOf(viewer).length },
        message: items.length === 0 ? "没有需要清理的几何" : `已清空 ${items.length} 个几何`,
      };
    },

    geometry_list: async () => {
      const items = geometriesOf(viewer).map((item) => ({
        id: item.id,
        name: item.name,
        type: item.type,
        entities: entityCount(item.dataSource),
        visible: item.tagged.show !== false,
      }));
      return {
        ok: true,
        result: items,
        message: `共 ${items.length} 个已加载几何`,
      };
    },
  };
}
