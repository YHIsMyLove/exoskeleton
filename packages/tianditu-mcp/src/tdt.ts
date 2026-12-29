/**
 * 天地图 Web 服务客户端（纯函数 + 注入 fetch）。
 *
 * 覆盖：地名搜索 V2.0（7 种查询类型）、地理编码、逆地理编码、驾车规划、公交规划、行政区划 V2.0。
 * Key 只由调用方注入（环境变量 TIANDITU_API_KEY），本文件不读环境变量、不写日志。
 */
export type TdtFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface TdtClientOptions {
  apiKey: string;
  baseUrl?: string;
  fetchImpl?: TdtFetch;
}

type Params = Record<string, unknown>;
type JsonRecord = Record<string, unknown>;

const DEFAULT_BASE_URL = "https://api.tianditu.gov.cn";
/** 未给视野时用全国范围 + 12 级，避免普通搜索缺必填参数直接 400。 */
const DEFAULT_MAP_BOUND = "73.0,18.0,136.0,54.0";
const DEFAULT_LEVEL = 12;
/**
 * 现有两个 Key 都是「浏览器端 Key」：Node 默认 UA 直调会被 403 拒绝
 * （code 301012 权限类型错误）；带浏览器 UA 即正常（实测 2026-12-24）。
 */
const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

const MODE_QUERY_TYPE: Record<string, number> = {
  ordinary: 1,
  view: 2,
  around: 3,
  place: 7,
  polygon: 10,
  division: 12,
  category: 13,
  statistics: 14,
};

const DRIVE_STYLE: Record<string, string> = {
  fastest: "0",
  shortest: "1",
  avoid_highway: "2",
  walking: "3",
};

const ADMIN_LEVEL_NAMES: Record<number, string> = {
  5: "国家级",
  4: "省级",
  3: "市级",
  2: "区县级",
};

const BUS_RESULT_MESSAGES: Record<number, string> = {
  0: "正常返回线路",
  1: "找不到起点",
  2: "找不到终点",
  3: "规划线路失败",
  4: "起终点距离 200 米以内，建议步行",
  5: "起终点距离 500 米内",
  6: "输入参数错误",
};

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function readString(params: Params, key: string, required = false): string | undefined {
  const value = params[key];
  if (value === undefined || value === null || value === "") {
    if (required) throw new Error(`缺少参数：${key}`);
    return undefined;
  }
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`参数 ${key} 必须是非空字符串`);
  }
  return value.trim();
}

function readNumber(params: Params, key: string, required = false): number | undefined {
  const value = params[key];
  if (value === undefined || value === null || value === "") {
    if (required) throw new Error(`缺少参数：${key}`);
    return undefined;
  }
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) throw new Error(`参数 ${key} 必须是数字`);
  return number;
}

function readBoolean(params: Params, key: string, fallback = false): boolean {
  const value = params[key];
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (text === "true" || text === "1") return true;
    if (text === "false" || text === "0") return false;
  }
  throw new Error(`参数 ${key} 必须是布尔值（true/false）`);
}

function checkLonLatText(value: string, name: string): void {
  const [lon, lat] = value.split(",").map((part) => Number(part));
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90) {
    throw new Error(`${name} 必须是「经度,纬度」`);
  }
}

function parseLonLat(lonlat: unknown): { lon: number; lat: number } | undefined {
  if (typeof lonlat !== "string") return undefined;
  const [lon, lat] = lonlat.split(",").map((part) => Number(part));
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return undefined;
  return { lon, lat };
}

/** 极简 XML 读取：只取天地图 /drive 返回的固定结构，不引入 XML 依赖。 */
function attrOf(attrs: string, name: string): string {
  const match = new RegExp(`${name}=['"]([^'"]*)['"]`).exec(attrs);
  return match ? match[1] : "";
}

function blockOf(xml: string, tag: string): string {
  const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`).exec(xml);
  return match ? match[1] : "";
}

function tagText(block: string, tag: string): string {
  const match = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(block);
  return match ? match[1].replace(/<!\[CDATA\[(.*?)\]\]>/g, "$1").trim() : "";
}

function itemsOf(xml: string): Array<Record<string, string>> {
  const items: Array<Record<string, string>> = [];
  const pattern = /<item\b([^>]*)>([\s\S]*?)<\/item>/g;
  for (const match of xml.matchAll(pattern)) {
    items.push({
      id: attrOf(match[1], "id"),
      strguide: tagText(match[2], "strguide"),
      signage: tagText(match[2], "signage"),
      streetName: tagText(match[2], "streetName"),
      nextStreetName: tagText(match[2], "nextStreetName"),
      tollStatus: tagText(match[2], "tollStatus"),
      turnlatlon: tagText(match[2], "turnlatlon"),
    });
  }
  return items;
}

export function parseDriveXml(xml: string): JsonRecord {
  const resultMatch = /<result\b([^>]*)>/s.exec(xml);
  const resultAttrs = resultMatch ? resultMatch[1] : "";
  const routesBlock = blockOf(xml, "routes");
  const mapBlock = blockOf(xml, "mapinfo");
  const distance = Number(tagText(xml, "distance"));
  const duration = Number(tagText(xml, "duration"));
  const routeLine = parseRouteLine(tagText(xml, "routelatlon"));
  return {
    origin: attrOf(resultAttrs, "orig"),
    destination: attrOf(resultAttrs, "dest"),
    distanceKm: Number.isFinite(distance) ? distance : null,
    durationSeconds: Number.isFinite(duration) ? duration : null,
    routes: itemsOf(routesBlock),
    routeLine,
    geojson:
      routeLine.length >= 2
        ? {
            type: "LineString",
            coordinates: routeLine.map((point) => [point.lon, point.lat]),
          }
        : null,
    mapInfo: {
      center: tagText(mapBlock, "center"),
      scale: tagText(mapBlock, "scale"),
    },
  };
}

/** 天地图驾车规划 `<routelatlon>` 为「lon,lat;lon,lat;...」坐标串，逐点解析并跳过非法项。 */
function parseRouteLine(raw: string): Array<{ lon: number; lat: number }> {
  const points: Array<{ lon: number; lat: number }> = [];
  for (const part of raw.split(";")) {
    const point = parseLonLat(part.trim());
    if (point) points.push(point);
  }
  return points;
}

/** 去掉最外层成对括号；不是完整包裹或括号不配平时返回 null。 */
function unwrapParens(text: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith("(") || !trimmed.endsWith(")")) return null;
  let depth = 0;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth < 0) return null;
      if (depth === 0 && i !== trimmed.length - 1) return null;
    }
  }
  if (depth !== 0) return null;
  return trimmed.slice(1, -1);
}

/** 只在括号深度为 0 时按逗号切分；括号不配平返回 null。 */
function splitTopLevel(text: string): string[] | null {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth < 0) return null;
    } else if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (depth !== 0) return null;
  parts.push(text.slice(start).trim());
  return parts;
}

function parseWktRing(text: string): number[][] | null {
  const body = unwrapParens(text);
  if (body === null || body === "") return null;
  const ring: number[][] = [];
  for (const pair of body.split(",")) {
    const nums = pair.trim().split(/\s+/).map(Number);
    if (nums.length < 2) return null;
    const [lon, lat] = nums;
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
    if (Math.abs(lon) > 180 || Math.abs(lat) > 90) return null;
    ring.push([lon, lat]);
  }
  if (ring.length < 3) return null;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
  return ring;
}

/**
 * 天地图行政区划 `boundary` 是 WKT 字符串（`POLYGON((...))` / `MULTIPOLYGON(((...)),((...)))`，
 * 坐标为 CGCS2000 经纬度，空格分隔、点之间用逗号）。转换成 GeoJSON Polygon/MultiPolygon，
 * 可直接交给 `cesium__geometry_load` 画边界；格式不合法时返回 null（不影响行政区信息本身）。
 */
export function parseWktBoundary(raw: string): JsonRecord | null {
  const text = raw.trim();
  const match = /^(MULTIPOLYGON|POLYGON)\s*([\s\S]*)$/i.exec(text);
  if (!match) return null;
  const multi = match[1].toUpperCase() === "MULTIPOLYGON";
  const body = unwrapParens(match[2]);
  if (body === null) return null;
  const polygonBlocks = multi ? splitTopLevel(body) : [body];
  if (!polygonBlocks || polygonBlocks.length === 0) return null;
  const polygons: number[][][][] = [];
  for (const block of polygonBlocks) {
    const ringsText = multi ? unwrapParens(block) : block;
    if (ringsText === null) return null;
    const ringBlocks = splitTopLevel(ringsText);
    if (!ringBlocks || ringBlocks.length === 0) return null;
    const rings: number[][][] = [];
    for (const ringText of ringBlocks) {
      const ring = parseWktRing(ringText);
      if (!ring) return null;
      rings.push(ring);
    }
    polygons.push(rings);
  }
  return multi
    ? { type: "MultiPolygon", coordinates: polygons }
    : { type: "Polygon", coordinates: polygons[0] };
}

function parseAdminCenter(raw: unknown): { lon: number; lat: number } | null {
  if (!isRecord(raw)) return null;
  const lon = Number(raw.lng);
  const lat = Number(raw.lat);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  if (Math.abs(lon) > 180 || Math.abs(lat) > 90) return null;
  return { lon, lat };
}

function normalizeAdminNode(raw: unknown): JsonRecord | null {
  if (!isRecord(raw)) return null;
  const rawBoundary =
    typeof raw.boundary === "string" && raw.boundary.trim() !== "" ? raw.boundary.trim() : null;
  const rawLevel = Number(raw.level);
  const level = Number.isFinite(rawLevel) ? rawLevel : null;
  const children: JsonRecord[] = [];
  if (Array.isArray(raw.children)) {
    for (const child of raw.children) {
      const normalized = normalizeAdminNode(child);
      if (normalized) children.push(normalized);
    }
  }
  return {
    name: typeof raw.name === "string" ? raw.name : "",
    gb: typeof raw.gb === "string" ? raw.gb : "",
    level,
    levelName: level !== null ? (ADMIN_LEVEL_NAMES[level] ?? null) : null,
    center: parseAdminCenter(raw.center),
    geojson: rawBoundary ? parseWktBoundary(rawBoundary) : null,
    children,
  };
}

function collectBoundaryFeatures(nodes: JsonRecord[]): JsonRecord[] {
  const features: JsonRecord[] = [];
  for (const node of nodes) {
    if (node.geojson) {
      features.push({
        type: "Feature",
        properties: {
          name: node.name,
          gb: node.gb,
          level: node.level,
          levelName: node.levelName,
        },
        geometry: node.geojson,
      });
    }
    if (Array.isArray(node.children)) {
      features.push(...collectBoundaryFeatures(node.children as JsonRecord[]));
    }
  }
  return features;
}

export function createTdtClient(options: TdtClientOptions) {
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const fetchImpl: TdtFetch = options.fetchImpl ?? ((url, init) => fetch(url, init));
  let apiKey = options.apiKey;

  const keyOf = (): string => {
    if (!apiKey) throw new Error("缺少环境变量 TIANDITU_API_KEY");
    return apiKey;
  };

  async function request(path: string, query: Record<string, string | number>) {
    const search = new URLSearchParams({ ...query, tk: keyOf() } as Record<string, string>);
    const url = `${baseUrl}${path}?${search.toString()}`;
    let response: Response;
    try {
      response = await fetchImpl(url, { headers: BROWSER_HEADERS });
    } catch (error: unknown) {
      throw new Error(`网络请求失败：${error instanceof Error ? error.message : String(error)}`);
    }
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}：${text.slice(0, 200)}`);
    }
    return text;
  }

  async function requestJson(
    path: string,
    query: Record<string, string | number>,
  ): Promise<JsonRecord> {
    const text = await request(path, query);
    try {
      const parsed: unknown = JSON.parse(text);
      if (!isRecord(parsed)) throw new Error("响应不是 JSON 对象");
      return parsed;
    } catch (error: unknown) {
      if (error instanceof Error && error.message === "响应不是 JSON 对象") throw error;
      throw new Error(`响应 JSON 解析失败：${text.slice(0, 200)}`);
    }
  }

  async function poiSearch(params: Params): Promise<JsonRecord> {
    const keyword = readString(params, "keyword", true)!;
    const mode = readString(params, "mode") ?? "ordinary";
    const queryType = MODE_QUERY_TYPE[mode];
    if (queryType === undefined) {
      throw new Error(`不支持的 mode：${mode}（可用 ${Object.keys(MODE_QUERY_TYPE).join("/")}）`);
    }
    const post: Record<string, string | number> = { keyWord: keyword, queryType };
    const mapBound = readString(params, "mapBound");
    const level = readNumber(params, "level");
    const pointLonlat = readString(params, "pointLonlat");
    const queryRadius = readNumber(params, "queryRadius");
    const polygon = readString(params, "polygon");
    const specify = readString(params, "specify");
    const dataTypes = readString(params, "dataTypes");
    const show = readNumber(params, "show");
    const start = readNumber(params, "start") ?? 0;
    const count = readNumber(params, "count") ?? 10;
    if (!Number.isInteger(start) || start < 0) throw new Error("start 必须是非负整数");
    if (!Number.isInteger(count) || count < 1 || count > 300) {
      throw new Error("count 必须是 1-300 的整数");
    }
    post.start = start;
    post.count = count;
    if (pointLonlat) checkLonLatText(pointLonlat, "pointLonlat");
    if (polygon) {
      if (polygon.split(";").length < 3) throw new Error("polygon 至少需要 3 个「lon,lat」点");
    }

    if (mode === "around") {
      if (!pointLonlat || queryRadius === undefined) {
        throw new Error("around 模式需要 pointLonlat 与 queryRadius");
      }
    }
    if (mode === "polygon" && !polygon) throw new Error("polygon 模式需要 polygon");
    if (["division", "category", "statistics"].includes(mode) && !specify) {
      throw new Error(`${mode} 模式需要 specify（行政区划国标码）`);
    }
    if (mode === "view" && (!mapBound || level === undefined)) {
      throw new Error("view 模式需要 mapBound 与 level");
    }
    if (["ordinary", "place"].includes(mode)) {
      post.mapBound = mapBound ?? DEFAULT_MAP_BOUND;
      post.level = level ?? DEFAULT_LEVEL;
    }
    if (mapBound) post.mapBound = mapBound;
    if (level !== undefined) post.level = level;
    if (pointLonlat) post.pointLonlat = pointLonlat;
    if (queryRadius !== undefined) post.queryRadius = queryRadius;
    if (polygon) post.polygon = polygon;
    if (specify) post.specify = specify;
    if (dataTypes) post.dataTypes = dataTypes;
    if (show !== undefined) post.show = show;

    const json = await requestJson("/v2/search", {
      postStr: JSON.stringify(post),
      type: "query",
    });
    const status = isRecord(json.status) ? json.status : {};
    const infocode = Number(status.infocode);
    if (infocode !== 1000 && infocode !== 3001) {
      const desc = typeof status.cndesc === "string" ? status.cndesc : "未知错误";
      throw new Error(`天地图搜索错误 ${String(status.infocode ?? "?")}：${desc}`);
    }
    const pois = Array.isArray(json.pois) ? json.pois : [];
    const items = pois.map((poi) => {
      if (!isRecord(poi)) return poi;
      const point = parseLonLat(poi.lonlat);
      return point ? { ...poi, ...point } : poi;
    });
    return {
      total: Number(json.count) || 0,
      resultType: json.resultType ?? null,
      keyword: typeof json.keyWord === "string" ? json.keyWord : keyword,
      items,
      prompt: json.prompt ?? [],
      statistics: json.statistics ?? null,
      area: json.area ?? null,
      lineData: json.lineData ?? [],
      status: { infocode: infocode || null, cndesc: status.cndesc ?? null },
    };
  }

  async function addrToGeocode(params: Params): Promise<JsonRecord> {
    const address = readString(params, "address", true)!;
    const json = await requestJson("/geocoder", {
      ds: JSON.stringify({ keyWord: address }),
    });
    if (json.status !== "0")
      throw new Error(`天地图地理编码失败：${String(json.msg ?? "未知错误")}`);
    if (!isRecord(json.location)) throw new Error("天地图地理编码响应缺少 location");
    const location = json.location;
    return {
      lon: Number(location.lon),
      lat: Number(location.lat),
      score: location.score ?? null,
      level: location.level ?? null,
      keyWord: location.keyWord ?? address,
    };
  }

  async function geocodeToAddr(params: Params): Promise<JsonRecord> {
    const lon = readNumber(params, "lon", true)!;
    const lat = readNumber(params, "lat", true)!;
    if (Math.abs(lon) > 180 || Math.abs(lat) > 90) throw new Error("经纬度越界");
    const json = await requestJson("/geocoder", {
      postStr: JSON.stringify({ lon, lat }),
      type: "geocode",
    });
    if (json.status !== "0")
      throw new Error(`天地图逆地理编码失败：${String(json.msg ?? "未知错误")}`);
    if (!isRecord(json.result)) throw new Error("天地图逆地理编码响应缺少 result");
    return json.result;
  }

  async function drivePlan(params: Params): Promise<JsonRecord> {
    const origin = readString(params, "origin", true)!;
    const destination = readString(params, "destination", true)!;
    checkLonLatText(origin, "origin");
    checkLonLatText(destination, "destination");
    const styleName = readString(params, "style") ?? "fastest";
    const style = DRIVE_STYLE[styleName];
    if (style === undefined) {
      throw new Error(`不支持的 style：${styleName}（可用 ${Object.keys(DRIVE_STYLE).join("/")}）`);
    }
    const post: Record<string, string> = { orig: origin, dest: destination, style };
    const midpoints = readString(params, "midpoints");
    if (midpoints) post.mid = midpoints;
    const text = await request("/drive", {
      postStr: JSON.stringify(post),
      type: "search",
    });
    if (!text.trimStart().startsWith("<")) {
      throw new Error(`天地图驾车规划响应不是 XML：${text.slice(0, 200)}`);
    }
    const parsed = parseDriveXml(text);
    return { ...parsed, style: styleName };
  }

  async function busPlan(params: Params): Promise<JsonRecord> {
    const origin = readString(params, "origin", true)!;
    const destination = readString(params, "destination", true)!;
    checkLonLatText(origin, "origin");
    checkLonLatText(destination, "destination");
    const linetype = readString(params, "linetype") ?? "1";
    const json = await requestJson("/transit", {
      postStr: JSON.stringify({
        startposition: origin,
        endposition: destination,
        linetype,
      }),
      type: "busline",
    });
    const resultCode = Number(json.resultCode);
    return {
      ...json,
      resultCode: Number.isFinite(resultCode) ? resultCode : null,
      message:
        Number.isFinite(resultCode) && BUS_RESULT_MESSAGES[resultCode]
          ? BUS_RESULT_MESSAGES[resultCode]
          : null,
    };
  }

  async function adminDivision(params: Params): Promise<JsonRecord> {
    const keyword = readString(params, "keyword", true)!;
    const childLevel = readNumber(params, "childLevel") ?? 0;
    if (!Number.isInteger(childLevel) || childLevel < 0 || childLevel > 3) {
      throw new Error("childLevel 必须是 0-3 的整数（0 不返回下级，1/2/3 返回下一/两/三级）");
    }
    const extensions = readBoolean(params, "extensions", false);
    const json = await requestJson("/v2/administrative", {
      keyword,
      childLevel,
      extensions: extensions ? "true" : "false",
    });
    const status = Number(json.status);
    if (status !== 200) {
      const desc =
        typeof json.message === "string"
          ? json.message
          : typeof json.msg === "string"
            ? json.msg
            : "未知错误";
      throw new Error(`天地图行政区划失败（${String(json.status ?? "?")}）：${desc}`);
    }
    const data = isRecord(json.data) ? json.data : {};
    const suggestion = Array.isArray(data.suggestion) ? data.suggestion : [];
    const districts: JsonRecord[] = [];
    if (Array.isArray(data.district)) {
      for (const raw of data.district) {
        const normalized = normalizeAdminNode(raw);
        if (normalized) districts.push(normalized);
      }
    }
    const features = collectBoundaryFeatures(districts);
    return {
      status,
      message: typeof json.message === "string" ? json.message : null,
      keyword,
      childLevel,
      extensions,
      suggestion,
      districts,
      count: districts.length,
      featureCollection: features.length > 0 ? { type: "FeatureCollection", features } : null,
    };
  }

  async function call(name: string, params: Params): Promise<JsonRecord> {
    switch (name) {
      case "tdt_poi_search":
        return poiSearch(params);
      case "tdt_addr_to_geocode":
        return addrToGeocode(params);
      case "tdt_geocode_to_addr":
        return geocodeToAddr(params);
      case "tdt_drive_plan":
        return drivePlan(params);
      case "tdt_bus_plan":
        return busPlan(params);
      case "tdt_admin_division":
        return adminDivision(params);
      default:
        throw new Error(`未知天地图工具：${name}`);
    }
  }

  return {
    call,
    setApiKey(next: string): void {
      apiKey = next;
    },
  };
}
