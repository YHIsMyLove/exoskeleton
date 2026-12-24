import type { Viewer } from "cesium";
import {
  createExoCesiumCamera,
  type ExoCesiumCamera,
  type ExoCesiumCameraOptions,
} from "./exo-camera.js";
import { createExoCesiumGeometry, type ExoCesiumGeometry } from "./exo-geometry.js";
import { createExoCesiumLayer, type ExoCesiumLayer } from "./exo-layer.js";
import {
  createExoCesiumTerrain,
  type ExoCesiumTerrain,
  type ExoCesiumTerrainOptions,
} from "./exo-terrain.js";

export type { ExoCesiumCamera, ExoCesiumCameraOptions, HomeView } from "./exo-camera.js";
export type { ExoCesiumGeometry } from "./exo-geometry.js";
export type { ExoCesiumLayer } from "./exo-layer.js";
export type { ExoCesiumTerrain, ExoCesiumTerrainOptions } from "./exo-terrain.js";
export type { CapabilityFn, CapabilityReply } from "./exo-types.js";

/**
 * 通用 Cesium 能力模块入口（单页面 = 单 viewer）：直接持有传入的 viewer，不引入 view 注册表。
 * 系统页面挂载：
 *   import { createCesiumCapabilities } from "<...>/apps/demo/src/cesium/exo-cesium";
 *   const capabilities = createCesiumCapabilities(viewer, { home: { lon, lat, height } });
 * 兼容旧入口名 createExoCesium（同一实现）。
 */
export type CesiumCapabilitiesOptions = ExoCesiumCameraOptions & {
  terrain?: ExoCesiumTerrainOptions;
};

export interface CesiumCapabilities
  extends ExoCesiumCamera,
    ExoCesiumLayer,
    ExoCesiumGeometry,
    ExoCesiumTerrain {}

export function createCesiumCapabilities(
  viewer: Viewer,
  options?: CesiumCapabilitiesOptions,
): CesiumCapabilities {
  return {
    ...createExoCesiumCamera(viewer, options),
    ...createExoCesiumLayer(viewer),
    ...createExoCesiumGeometry(viewer),
    ...createExoCesiumTerrain(viewer, options?.terrain),
  };
}

/** 兼容旧页面调用的别名，新代码请使用 createCesiumCapabilities。 */
export const createExoCesium = createCesiumCapabilities;

export type ExoCesium = CesiumCapabilities;
