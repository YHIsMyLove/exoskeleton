import type { Viewer } from "cesium";
import * as Cesium from "cesium";
import { geometryLinePoints } from "./exo-geometry.js";
import {
  invalid,
  isRecord,
  type LonLat,
  parseBbox,
  parseLonLat,
  readNumber,
  readOptionalString,
} from "./exo-params.js";
import type { CapabilityFn, CapabilityReply } from "./exo-types.js";

/**
 * 相机域 9 条：全部直接操作 `viewer.camera`，不维护影子状态。
 * 参数是模型给的，任何一项不合法都直接 INVALID_PARAMS，绝不"就近取默认值"。
 */

export interface HomeView {
  lon: number;
  lat: number;
  height: number;
  heading?: number;
  pitch?: number;
  roll?: number;
}

export interface ExoCesiumCameraOptions {
  /** 复位视角；缺省用通用默认视角（北京上空 20000 米垂直俯视）。 */
  home?: Partial<HomeView>;
}

const DEFAULT_HOME: HomeView = {
  lon: 116.391,
  lat: 39.907,
  height: 20000,
  heading: 0,
  pitch: -90,
  roll: 0,
};
const DEFAULT_FLY_HEIGHT = 1200;
const MIN_HEIGHT = 50;
const MAX_HEIGHT = 20_000_000;
const TARGET_RE = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/;
const PRESETS: Record<string, { heading: number; pitch: number; roll: number }> = {
  top: { heading: 0, pitch: -90, roll: 0 },
  north: { heading: 0, pitch: -45, roll: 0 },
};

export interface ExoCesiumCamera {
  camera_fly_to: CapabilityFn;
  camera_set_view: CapabilityFn;
  camera_get_view: CapabilityFn;
  camera_orbit: CapabilityFn;
  camera_fly_along_line: CapabilityFn;
  camera_stop: CapabilityFn;
  camera_zoom_in: CapabilityFn;
  camera_zoom_out: CapabilityFn;
  camera_zoom_to_bbox: CapabilityFn;
  camera_reset: CapabilityFn;
}

const toDeg = Cesium.Math.toDegrees;
const toRad = Cesium.Math.toRadians;

const FLIGHT_DEFAULT_SPEED = 60;
const FLIGHT_DEFAULT_HEIGHT = 300;
const FLIGHT_MAX_SPEED = 5000;
/** 沿线飞行时相机固定朝航线前方并略向下俯视；不暴露俯仰参数。 */
const FLIGHT_PITCH_DEG = -35;
const EARTH_RADIUS_M = 6_371_008.8;

interface RouteSegment {
  start: LonLat;
  end: LonLat;
  bearing: number;
  startDistance: number;
  endDistance: number;
}

interface FlightRoute {
  segments: RouteSegment[];
  total: number;
}

const haversineMeters = (a: LonLat, b: LonLat): number => {
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLat = lat2 - lat1;
  const dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
};

/** 航向角（弧度，正北为 0、顺时针为正），与 Cesium heading 口径一致。 */
const bearingRad = (a: LonLat, b: LonLat): number => {
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const dLon = toRad(b.lon - a.lon);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  const bearing = Math.atan2(y, x);
  return bearing < 0 ? bearing + Math.PI * 2 : bearing;
};

function parseLineGeoJson(
  text: string,
): { ok: true; points: LonLat[] } | { ok: false; message: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, message: "line 不是合法 JSON" };
  }
  const geometry =
    isRecord(parsed) && parsed.type === "Feature" ? (parsed.geometry as unknown) : parsed;
  if (
    !isRecord(geometry) ||
    geometry.type !== "LineString" ||
    !Array.isArray(geometry.coordinates)
  ) {
    return { ok: false, message: "line 的 GeoJSON 必须是 LineString（或 Feature/LineString）" };
  }
  const points: LonLat[] = [];
  for (const item of geometry.coordinates) {
    if (!Array.isArray(item) || item.length < 2) {
      return { ok: false, message: "line 的 GeoJSON 坐标点格式非法" };
    }
    const lon = Number(item[0]);
    const lat = Number(item[1]);
    if (
      !Number.isFinite(lon) ||
      !Number.isFinite(lat) ||
      lon < -180 ||
      lon > 180 ||
      lat < -90 ||
      lat > 90
    ) {
      return { ok: false, message: "line 的 GeoJSON 坐标超出经纬度范围" };
    }
    points.push({ lon, lat });
  }
  if (points.length < 2) {
    return { ok: false, message: "line 至少需要 2 个坐标点" };
  }
  return { ok: true, points };
}

function parseLineText(
  raw: string,
): { ok: true; points: LonLat[] } | { ok: false; message: string } {
  const text = raw.trim();
  if (text.startsWith("{")) return parseLineGeoJson(text);
  const parts = text
    .split(/[;\n\r]+/)
    .map((part) => part.trim())
    .filter((part) => part !== "");
  if (parts.length < 2) {
    return {
      ok: false,
      message: "line 必须是「lon,lat;lon,lat」坐标串（至少 2 点）或 GeoJSON LineString 字符串",
    };
  }
  const points: LonLat[] = [];
  for (const part of parts) {
    const point = parseLonLat(part);
    if (!point) return { ok: false, message: `line 含非法坐标：${part}` };
    points.push(point);
  }
  return { ok: true, points };
}

/** 去掉连续重复点，避免零长度线段导致航向 NaN。 */
function normalizeRoute(points: LonLat[]): LonLat[] {
  const result: LonLat[] = [];
  for (const point of points) {
    const last = result[result.length - 1];
    if (last && Math.abs(last.lon - point.lon) < 1e-9 && Math.abs(last.lat - point.lat) < 1e-9) {
      continue;
    }
    result.push(point);
  }
  return result;
}

function buildFlightRoute(points: LonLat[]): FlightRoute | null {
  const segments: RouteSegment[] = [];
  let total = 0;
  for (let index = 0; index < points.length - 1; index += 1) {
    const start = points[index];
    const end = points[index + 1];
    const length = haversineMeters(start, end);
    if (length <= 1e-6) continue;
    segments.push({
      start,
      end,
      bearing: bearingRad(start, end),
      startDistance: total,
      endDistance: total + length,
    });
    total += length;
  }
  return segments.length === 0 ? null : { segments, total };
}

/** 按已飞行距离取位置与航向：线性插值经纬度，航向取所在路段方位角。 */
function sampleRoute(route: FlightRoute, distance: number): { position: LonLat; heading: number } {
  let segment = route.segments[route.segments.length - 1];
  for (const candidate of route.segments) {
    if (distance <= candidate.endDistance) {
      segment = candidate;
      break;
    }
  }
  const span = segment.endDistance - segment.startDistance;
  const ratio = span <= 0 ? 1 : Math.min(1, Math.max(0, (distance - segment.startDistance) / span));
  return {
    position: {
      lon: segment.start.lon + (segment.end.lon - segment.start.lon) * ratio,
      lat: segment.start.lat + (segment.end.lat - segment.start.lat) * ratio,
    },
    heading: segment.bearing,
  };
}

/** 回执与断言都用这份真实相机状态：经纬度/高度/姿态全部取自 viewer.camera。 */
function cameraState(viewer: Viewer): Record<string, number> {
  const carto = viewer.camera.positionCartographic;
  // heading/roll 归一到 [0,360)，避免 2π 精度导致回执出现 360
  const norm = (value: number): number => Number((((value % 360) + 360) % 360).toFixed(2));
  return {
    lon: Number(toDeg(carto.longitude).toFixed(6)),
    lat: Number(toDeg(carto.latitude).toFixed(6)),
    height: Math.round(carto.height),
    heading: norm(toDeg(viewer.camera.heading)),
    pitch: Number(toDeg(viewer.camera.pitch).toFixed(2)),
    roll: norm(toDeg(viewer.camera.roll)),
  };
}

function currentOrientation(viewer: Viewer): Cesium.HeadingPitchRoll {
  const { heading, pitch, roll } = viewer.camera;
  return new Cesium.HeadingPitchRoll(heading, pitch, roll);
}

function clampHeight(height: number): number {
  return Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, height));
}

/** duration=0 直接 setView（立刻可断言）；否则等飞行动画真正结束再回执。 */
function move(
  viewer: Viewer,
  destination: Cesium.Cartesian3 | Cesium.Rectangle | undefined,
  orientation: Cesium.HeadingPitchRoll | undefined,
  duration: number,
): Promise<void> {
  if (duration <= 0) {
    viewer.camera.setView({ destination, orientation });
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    viewer.camera.flyTo({
      destination: destination ?? viewer.camera.position,
      orientation,
      duration,
      complete: () => resolve(),
      cancel: () => resolve(),
    });
  });
}

function resolveHome(options?: ExoCesiumCameraOptions): HomeView {
  const custom = options?.home;
  if (!custom) return DEFAULT_HOME;
  return {
    lon: custom.lon ?? DEFAULT_HOME.lon,
    lat: custom.lat ?? DEFAULT_HOME.lat,
    height: custom.height ?? DEFAULT_HOME.height,
    heading: custom.heading ?? DEFAULT_HOME.heading,
    pitch: custom.pitch ?? DEFAULT_HOME.pitch,
    roll: custom.roll ?? DEFAULT_HOME.roll,
  };
}

interface OrbitParams {
  target: string;
  lon: number;
  lat: number;
  radius: number;
  height: number;
  pitch: number;
  seconds: number;
  turns: number;
  direction: "cw" | "ccw";
}

function readOrbitParams(
  params: Record<string, unknown>,
): { ok: true; value: OrbitParams } | { ok: false; message: string } {
  const target = typeof params.target === "string" ? params.target.trim() : "";
  const match = TARGET_RE.exec(target);
  if (!match) return { ok: false, message: 'target 必须是「经度,纬度」，例如 "108.94,34.27"' };
  const lon = Number(match[1]);
  const lat = Number(match[2]);
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90) {
    return { ok: false, message: `target 超出经纬度范围：${target}（经度 ±180，纬度 ±90）` };
  }
  const radius = readNumber(params, "radius");
  const height = readNumber(params, "height");
  const pitch = readNumber(params, "pitch");
  const seconds = readNumber(params, "seconds");
  const turns = readNumber(params, "turns");
  if (!radius.ok || !height.ok || !pitch.ok || !seconds.ok || !turns.ok) {
    return { ok: false, message: "radius/height/pitch/seconds/turns 必须是数字" };
  }
  if (radius.value !== undefined && radius.value <= 0)
    return { ok: false, message: "radius 必须为正数（米）" };
  if (seconds.value !== undefined && seconds.value <= 0)
    return { ok: false, message: "seconds 必须为正数（秒）" };
  if (turns.value !== undefined && turns.value <= 0)
    return { ok: false, message: "turns 必须为正数" };
  if (pitch.value !== undefined && (pitch.value < -90 || pitch.value > 90)) {
    return { ok: false, message: "pitch 必须在 -90 ~ 90 度之间" };
  }
  const rawDirection = params.direction;
  let direction: "cw" | "ccw" = "cw";
  if (rawDirection !== undefined && rawDirection !== null) {
    if (rawDirection !== "cw" && rawDirection !== "ccw") {
      return { ok: false, message: "direction 只能是 cw 或 ccw" };
    }
    direction = rawDirection;
  }
  return {
    ok: true,
    value: {
      target,
      lon,
      lat,
      radius: radius.value ?? 1000,
      height: height.value ?? 0,
      pitch: pitch.value ?? -35,
      seconds: seconds.value ?? 20,
      turns: turns.value ?? 1,
      direction,
    },
  };
}

interface OrbitSchedule {
  cancel: () => void;
}

/** 优先 requestAnimationFrame；无 rAF 环境（如测试）退回 setTimeout 调度。 */
function scheduleFrame(callback: () => void): OrbitSchedule {
  const raf = (globalThis as { requestAnimationFrame?: (cb: FrameRequestCallback) => number })
    .requestAnimationFrame;
  if (typeof raf === "function") {
    const id = raf(() => callback());
    return {
      cancel: () => {
        const caf = (globalThis as { cancelAnimationFrame?: (id: number) => void })
          .cancelAnimationFrame;
        if (typeof caf === "function") caf(id);
      },
    };
  }
  const id = setTimeout(callback, 16);
  return { cancel: () => clearTimeout(id) };
}

const nowMs = (): number =>
  typeof globalThis.performance?.now === "function" ? globalThis.performance.now() : Date.now();

export function createExoCesiumCamera(
  viewer: Viewer,
  options?: ExoCesiumCameraOptions,
): ExoCesiumCamera {
  const home = resolveHome(options);
  let stopOrbit: (() => void) | undefined;
  let stopFlight: (() => void) | undefined;

  /** 任何会改相机的操作前先停掉上一次环绕/沿线飞行动画，避免逐帧 setView 或 lookAt 变换互相污染。 */
  const cancelMotion = (): void => {
    const stopOrbitNow = stopOrbit;
    stopOrbit = undefined;
    stopOrbitNow?.();
    const stopFlightNow = stopFlight;
    stopFlight = undefined;
    stopFlightNow?.();
  };

  /** 读 heading/pitch/roll/duration；任何一项非法就整条拒绝，不执行部分动作。 */
  const readOrientation = (
    params: Record<string, unknown>,
    base: { heading: number; pitch: number; roll: number },
  ):
    | { ok: true; hpr: Cesium.HeadingPitchRoll; duration?: number }
    | { ok: false; message: string } => {
    const heading = readNumber(params, "heading");
    const pitch = readNumber(params, "pitch");
    const roll = readNumber(params, "roll");
    const duration = readNumber(params, "duration");
    if (!heading.ok || !pitch.ok || !roll.ok || !duration.ok) {
      return {
        ok: false,
        message: "heading/pitch/roll/duration 必须是数字（角度制，duration 为秒）",
      };
    }
    if (duration.value !== undefined && duration.value < 0) {
      return { ok: false, message: "duration 不能为负数" };
    }
    return {
      ok: true,
      hpr: new Cesium.HeadingPitchRoll(
        toRad(heading.value ?? base.heading),
        toRad(pitch.value ?? base.pitch),
        toRad(roll.value ?? base.roll),
      ),
      duration: duration.value,
    };
  };

  const zoomBy = async (factor: number, label: string): Promise<CapabilityReply> => {
    cancelMotion();
    const carto = viewer.camera.positionCartographic;
    const height = clampHeight(carto.height * factor);
    await move(
      viewer,
      Cesium.Cartesian3.fromDegrees(toDeg(carto.longitude), toDeg(carto.latitude), height),
      currentOrientation(viewer),
      0.5,
    );
    return {
      ok: true,
      result: cameraState(viewer),
      message: `已${label}，高度 ${Math.round(height)} 米`,
    };
  };

  return {
    camera_fly_to: async (params) => {
      cancelMotion();
      const target = typeof params.target === "string" ? params.target.trim() : "";
      const match = TARGET_RE.exec(target);
      if (!match) return invalid('target 必须是「经度,纬度」，例如 "108.94,34.27"');
      const lon = Number(match[1]);
      const lat = Number(match[2]);
      if (lon < -180 || lon > 180 || lat < -90 || lat > 90) {
        return invalid(`target 超出经纬度范围：${target}（经度 ±180，纬度 ±90）`);
      }
      const height = readNumber(params, "height");
      if (!height.ok || (height.value !== undefined && height.value <= 0)) {
        return invalid("height 必须是正数（米）");
      }
      const orientation = readOrientation(params, { heading: 0, pitch: -90, roll: 0 });
      if (!orientation.ok) return invalid(orientation.message);

      const h = height.value ?? DEFAULT_FLY_HEIGHT;
      await move(
        viewer,
        Cesium.Cartesian3.fromDegrees(lon, lat, clampHeight(h)),
        orientation.hpr,
        orientation.duration ?? 1,
      );
      return { ok: true, result: cameraState(viewer), message: `已飞到 ${target}，高度 ${h} 米` };
    },

    camera_set_view: async (params) => {
      cancelMotion();
      const rawView = params.view;
      if (rawView !== undefined && typeof rawView !== "string") {
        return invalid("view 必须是字符串预设名");
      }
      const view = typeof rawView === "string" ? rawView.trim().toLowerCase() : undefined;
      const preset = view === undefined ? null : PRESETS[view];
      if (view !== undefined && preset === undefined) {
        return invalid(`未知预设视角：${view}；可用：${Object.keys(PRESETS).join(" / ")}`);
      }
      const hasExplicit = ["heading", "pitch", "roll"].some((key) => params[key] !== undefined);
      if (view === undefined && !hasExplicit) {
        return invalid("至少给 view 预设，或显式 heading/pitch/roll");
      }
      const base = preset ?? {
        heading: toDeg(viewer.camera.heading),
        pitch: toDeg(viewer.camera.pitch),
        roll: toDeg(viewer.camera.roll),
      };
      const orientation = readOrientation(params, base);
      if (!orientation.ok) return invalid(orientation.message);

      // set_view 不指定 destination：保留当前观察中心，只改姿态
      await move(viewer, undefined, orientation.hpr, orientation.duration ?? 0);
      return {
        ok: true,
        result: { view: view ?? null, ...cameraState(viewer) },
        message: view === undefined ? "已按显式参数调整相机" : `已切换视角：${view}`,
      };
    },

    camera_get_view: async () => ({
      ok: true,
      result: cameraState(viewer),
      message: "当前相机状态",
    }),

    camera_orbit: async (params) => {
      const parsed = readOrbitParams(params);
      if (!parsed.ok) return invalid(parsed.message);
      const spec = parsed.value;
      cancelMotion();
      viewer.camera.cancelFlight();

      const center = Cesium.Cartesian3.fromDegrees(spec.lon, spec.lat, spec.height);
      const pitchRad = toRad(spec.pitch);
      const totalAngle = spec.turns * Math.PI * 2 * (spec.direction === "cw" ? 1 : -1);
      const durationMs = spec.seconds * 1000;
      const startedAt = nowMs();

      let cancelled = false;
      let frame: OrbitSchedule | undefined;
      const stopThis = (): void => {
        if (cancelled) return;
        cancelled = true;
        frame?.cancel();
        frame = undefined;
        viewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
        if (stopOrbit === stopThis) stopOrbit = undefined;
      };
      stopOrbit = stopThis;

      const applyHeading = (heading: number): void => {
        viewer.camera.lookAt(center, new Cesium.HeadingPitchRange(heading, pitchRad, spec.radius));
      };

      // 立即摆到起点，再逐帧推进；seconds 写正数，保证动画可见且可被 camera_stop 中断
      applyHeading(0);
      const tick = (): void => {
        if (cancelled) return;
        const elapsed = nowMs() - startedAt;
        const progress = Math.min(1, elapsed / durationMs);
        applyHeading(totalAngle * progress);
        if (progress >= 1) {
          stopThis();
          return;
        }
        frame = scheduleFrame(tick);
      };
      frame = scheduleFrame(tick);

      return {
        ok: true,
        result: {
          orbiting: true,
          target: spec.target,
          radius: spec.radius,
          height: spec.height,
          pitch: spec.pitch,
          seconds: spec.seconds,
          turns: spec.turns,
          direction: spec.direction,
        },
        message: `开始环绕 ${spec.target}：半径 ${spec.radius} 米，${spec.turns} 圈 / ${spec.seconds} 秒`,
      };
    },

    camera_fly_along_line: async (params) => {
      const speed = readNumber(params, "speed");
      if (
        !speed.ok ||
        (speed.value !== undefined && (speed.value <= 0 || speed.value > FLIGHT_MAX_SPEED))
      ) {
        return invalid(`speed 必须是 0~${FLIGHT_MAX_SPEED} 之间的正数（米/秒）`);
      }
      const height = readNumber(params, "height");
      if (
        !height.ok ||
        (height.value !== undefined && (height.value <= 0 || height.value > MAX_HEIGHT))
      ) {
        return invalid(`height 必须是正数（米，不超过 ${MAX_HEIGHT}）`);
      }
      const geometryId = readOptionalString(params, "geometryId");
      const rawLine = params.line;
      if (rawLine !== undefined && rawLine !== null && typeof rawLine !== "string") {
        return invalid("line 必须是字符串（「lon,lat;lon,lat」坐标串或 GeoJSON LineString）");
      }
      const lineText = typeof rawLine === "string" ? rawLine.trim() : "";
      if (geometryId && lineText !== "") {
        return invalid("geometryId 与 line 只能二选一");
      }
      if (!geometryId && lineText === "") {
        return invalid("需要 geometryId（已加载线几何）或 line（坐标串 / GeoJSON LineString）");
      }

      let sourcePoints: LonLat[];
      let source: string;
      if (geometryId) {
        const line = geometryLinePoints(viewer, geometryId);
        if (!line.ok) return invalid(line.message);
        sourcePoints = line.points;
        source = `geometry:${geometryId}`;
      } else {
        const parsedLine = parseLineText(lineText);
        if (!parsedLine.ok) return invalid(parsedLine.message);
        sourcePoints = parsedLine.points;
        source = "line";
      }
      const route = buildFlightRoute(normalizeRoute(sourcePoints));
      if (!route) return invalid("路线至少需要 2 个不同的坐标点");

      const spec = {
        speed: speed.value ?? FLIGHT_DEFAULT_SPEED,
        height: height.value ?? FLIGHT_DEFAULT_HEIGHT,
      };
      cancelMotion();
      viewer.camera.cancelFlight();

      const startedAt = nowMs();
      const pitchRad = toRad(FLIGHT_PITCH_DEG);
      let cancelled = false;
      let frame: OrbitSchedule | undefined;
      const stopThis = (): void => {
        if (cancelled) return;
        cancelled = true;
        frame?.cancel();
        frame = undefined;
        if (stopFlight === stopThis) stopFlight = undefined;
      };
      stopFlight = stopThis;

      const place = (position: LonLat, heading: number): void => {
        viewer.camera.setView({
          destination: Cesium.Cartesian3.fromDegrees(position.lon, position.lat, spec.height),
          orientation: new Cesium.HeadingPitchRoll(heading, pitchRad, 0),
        });
      };

      // 立即摆到航线起点并朝向下一段，再按速度逐帧推进；全程锁定在航线上、可被 camera_stop 中断
      const first = sampleRoute(route, 0);
      place(first.position, first.heading);
      const tick = (): void => {
        if (cancelled) return;
        const elapsed = nowMs() - startedAt;
        const distance = Math.min(route.total, (elapsed / 1000) * spec.speed);
        const sample = sampleRoute(route, distance);
        place(sample.position, sample.heading);
        if (distance >= route.total) {
          stopThis();
          return;
        }
        frame = scheduleFrame(tick);
      };
      frame = scheduleFrame(tick);

      const pointsCount = route.segments.length + 1;
      const durationSeconds = Math.round((route.total / spec.speed) * 10) / 10;
      return {
        ok: true,
        result: {
          flying: true,
          source,
          points: pointsCount,
          lengthMeters: Math.round(route.total),
          speed: spec.speed,
          height: spec.height,
          durationSeconds,
        },
        message: `开始沿线飞行：${pointsCount} 个点，约 ${Math.round(route.total)} 米，速度 ${spec.speed} 米/秒，高度 ${spec.height} 米`,
      };
    },

    camera_stop: async () => {
      cancelMotion();
      viewer.camera.cancelFlight();
      return {
        ok: true,
        result: { stopped: true, ...cameraState(viewer) },
        message: "已停止相机运动",
      };
    },

    camera_zoom_in: async (params) => {
      const step = readNumber(params, "step");
      if (!step.ok || (step.value !== undefined && step.value <= 0)) {
        return invalid("step 必须是正数");
      }
      const factor = 1 / (1 + Math.min(10, step.value ?? 1));
      return zoomBy(factor, "拉近");
    },

    camera_zoom_out: async () => zoomBy(2, "拉远"),

    camera_zoom_to_bbox: async (params) => {
      cancelMotion();
      const raw = typeof params.bbox === "string" ? params.bbox.trim() : "";
      const parsedBbox = parseBbox(raw);
      if (!parsedBbox) {
        return invalid('bbox 必须是「west,south,east,north」四至，例如 "107.5,35.6,107.8,35.9"');
      }
      const { west, south, east, north } = parsedBbox;
      const duration = readNumber(params, "duration");
      if (!duration.ok || (duration.value !== undefined && duration.value < 0)) {
        return invalid("duration 必须是非负数字（秒）");
      }
      const rect = Cesium.Rectangle.fromDegrees(west, south, east, north);
      await move(viewer, rect, undefined, duration.value ?? 1);
      return {
        ok: true,
        result: { bbox: `${west},${south},${east},${north}`, ...cameraState(viewer) },
        message: `已缩放到范围 ${west},${south},${east},${north}`,
      };
    },

    camera_reset: async () => {
      cancelMotion();
      await move(
        viewer,
        Cesium.Cartesian3.fromDegrees(home.lon, home.lat, home.height),
        new Cesium.HeadingPitchRoll(
          toRad(home.heading ?? 0),
          toRad(home.pitch ?? -90),
          toRad(home.roll ?? 0),
        ),
        1,
      );
      return { ok: true, result: cameraState(viewer), message: "已复位到初始视角" };
    },
  };
}
