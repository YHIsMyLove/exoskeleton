import type { CapabilityReply } from "./exo-types.js";

/** 纯参数解析与回执构造：不碰 viewer / DOM，方便单测与复用。 */

export const ok = (result: unknown, message: string): CapabilityReply => ({
  ok: true,
  result,
  message,
});

export const fail = (code: string, message: string): CapabilityReply => ({
  ok: false,
  code,
  message,
});

export const invalid = (message: string): CapabilityReply => fail("INVALID_PARAMS", message);

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const asTagged = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;

export function readOptionalString(
  params: Record<string, unknown>,
  ...names: string[]
): string | undefined {
  for (const name of names) {
    const value = params[name];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return undefined;
}

export function readRequiredString(
  params: Record<string, unknown>,
  ...names: string[]
): string | undefined {
  return readOptionalString(params, ...names);
}

type NumberParam = { ok: true; value?: number } | { ok: false };

/** 可选数字参数：缺省 ok+undefined，给了但不是有限数字则整条拒绝。 */
export function readNumber(params: Record<string, unknown>, name: string): NumberParam {
  const raw = params[name];
  if (raw === undefined || raw === null) return { ok: true };
  return typeof raw === "number" && Number.isFinite(raw) ? { ok: true, value: raw } : { ok: false };
}

type JsonObjectResult =
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; message: string };

/** options 允许对象或 JSON 字符串，缺省空对象；数组/标量/坏 JSON 一律拒绝。 */
export function parseJsonObject(value: unknown, label: string): JsonObjectResult {
  if (value === undefined || value === null) return { ok: true, value: {} };
  if (isRecord(value)) return { ok: true, value };
  if (typeof value === "string") {
    const text = value.trim();
    if (text === "") return { ok: true, value: {} };
    try {
      const parsed: unknown = JSON.parse(text);
      return isRecord(parsed)
        ? { ok: true, value: parsed }
        : { ok: false, message: `${label} 必须是 JSON 对象` };
    } catch {
      return { ok: false, message: `${label} 不是合法 JSON` };
    }
  }
  return { ok: false, message: `${label} 必须是对象或 JSON 字符串` };
}

export interface LonLat {
  lon: number;
  lat: number;
}

const PAIR_RE = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/;

export function parseLonLat(raw: string): LonLat | undefined {
  const match = PAIR_RE.exec(raw.trim());
  if (!match) return undefined;
  const lon = Number(match[1]);
  const lat = Number(match[2]);
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return undefined;
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90) return undefined;
  return { lon, lat };
}

export interface Bbox {
  west: number;
  south: number;
  east: number;
  north: number;
}

/** bbox 严格为「west,south,east,north」，四至都要在经纬度范围内且不能反序。 */
export function parseBbox(raw: string): Bbox | undefined {
  const parts = raw.split(",");
  if (parts.length !== 4) return undefined;
  const nums = parts.map((part) => part.trim());
  if (nums.some((part) => !/^-?\d+(?:\.\d+)?$/.test(part))) return undefined;
  const [west, south, east, north] = nums.map(Number);
  if (![west, south, east, north].every(Number.isFinite)) return undefined;
  if (west < -180 || east > 180 || south < -90 || north > 90) return undefined;
  if (west >= east || south >= north) return undefined;
  return { west, south, east, north };
}

export type LayerType = "imagery" | "wms" | "3dtiles" | "geojson";

const LAYER_TYPES: Record<string, LayerType> = {
  imagery: "imagery",
  image: "imagery",
  wms: "wms",
  "3dtiles": "3dtiles",
  "3dtile": "3dtiles",
  "3d-tiles": "3dtiles",
  tileset: "3dtiles",
  geojson: "geojson",
  "geo-json": "geojson",
};

export function parseLayerType(raw: unknown): LayerType | undefined {
  if (typeof raw !== "string") return undefined;
  return LAYER_TYPES[raw.trim().toLowerCase()];
}
