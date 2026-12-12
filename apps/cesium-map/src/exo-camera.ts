import type { Viewer } from "cesium";
import * as Cesium from "cesium";
import type { CapabilityFn, CapabilityReply } from "./client.js";

/**
 * 相机域 6 条：全部直接操作 `viewer.camera`，不维护影子状态。
 * 参数是模型给的，任何一项不合法都直接 INVALID_PARAMS，绝不"就近取默认值"。
 */

const HOME = { lon: 107.638, lat: 35.734, height: 20000 };
const DEFAULT_FLY_HEIGHT = 1200;
const MIN_HEIGHT = 50;
const MAX_HEIGHT = 20_000_000;
/** 只接受纯数字的「经度,纬度」，带空格/地名/多段一律拒绝。 */
const TARGET_RE = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/;
const PRESETS: Record<string, { heading: number; pitch: number; roll: number }> = {
  top: { heading: 0, pitch: -90, roll: 0 },
  north: { heading: 0, pitch: -45, roll: 0 },
};

export interface ExoCesiumCamera {
  camera_fly_to: CapabilityFn;
  camera_set_view: CapabilityFn;
  camera_zoom_in: CapabilityFn;
  camera_zoom_out: CapabilityFn;
  camera_get_view: CapabilityFn;
  camera_reset: CapabilityFn;
}

const invalid = (message: string): CapabilityReply => ({
  ok: false,
  code: "INVALID_PARAMS",
  message,
});

type NumberParam = { ok: true; value?: number } | { ok: false };

/** 可选数字参数：缺省 ok+undefined，给了但不是有限数字则整条拒绝。 */
function readNumber(params: Record<string, unknown>, name: string): NumberParam {
  const raw = params[name];
  if (raw === undefined || raw === null) return { ok: true };
  return typeof raw === "number" && Number.isFinite(raw) ? { ok: true, value: raw } : { ok: false };
}

/** 回执与断言都用这份真实相机状态：经纬度/高度/姿态全部取自 viewer.camera。 */
function cameraState(viewer: Viewer): Record<string, number> {
  const carto = viewer.camera.positionCartographic;
  const deg = Cesium.Math.toDegrees;
  // heading/roll 归一到 [0,360)，避免 2π 精度导致回执出现 360
  const norm = (value: number): number => Number((((value % 360) + 360) % 360).toFixed(2));
  return {
    lon: Number(deg(carto.longitude).toFixed(6)),
    lat: Number(deg(carto.latitude).toFixed(6)),
    height: Math.round(carto.height),
    heading: norm(deg(viewer.camera.heading)),
    pitch: Number(deg(viewer.camera.pitch).toFixed(2)),
    roll: norm(deg(viewer.camera.roll)),
  };
}

function currentOrientation(viewer: Viewer): Cesium.HeadingPitchRoll {
  const { heading, pitch, roll } = viewer.camera;
  return new Cesium.HeadingPitchRoll(heading, pitch, roll);
}

/** duration=0 直接 setView（立刻可断言）；否则等飞行动画真正结束再回执。 */
function move(
  viewer: Viewer,
  destination: Cesium.Cartesian3 | undefined,
  orientation: Cesium.HeadingPitchRoll,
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

const toDeg = Cesium.Math.toDegrees;
const toRad = Cesium.Math.toRadians;

export function createExoCesiumCamera(viewer: Viewer): ExoCesiumCamera {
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

  return {
    camera_fly_to: async (params) => {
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
        Cesium.Cartesian3.fromDegrees(lon, lat, Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, h))),
        orientation.hpr,
        orientation.duration ?? 1,
      );
      return { ok: true, result: cameraState(viewer), message: `已飞到 ${target}，高度 ${h} 米` };
    },

    camera_set_view: async (params) => {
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

    camera_zoom_in: async (params) => {
      const step = readNumber(params, "step");
      if (!step.ok || (step.value !== undefined && step.value <= 0)) {
        return invalid("step 必须是正数");
      }
      const factor = 1 / (1 + Math.min(10, step.value ?? 1));
      return zoomBy(viewer, factor, "拉近");
    },

    camera_zoom_out: async () => zoomBy(viewer, 2, "拉远"),

    camera_get_view: async () => ({
      ok: true,
      result: cameraState(viewer),
      message: "当前相机状态",
    }),

    camera_reset: async () => {
      await move(
        viewer,
        Cesium.Cartesian3.fromDegrees(HOME.lon, HOME.lat, HOME.height),
        new Cesium.HeadingPitchRoll(0, toRad(-90), 0),
        1,
      );
      return { ok: true, result: cameraState(viewer), message: "已复位到初始视角" };
    },
  };
}

/** 只改高度，保持当前朝向；高度夹在 50m ~ 2 万公里，避免穿地或飞出太阳系。 */
async function zoomBy(viewer: Viewer, factor: number, label: string): Promise<CapabilityReply> {
  const carto = viewer.camera.positionCartographic;
  const height = Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, carto.height * factor));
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
}
