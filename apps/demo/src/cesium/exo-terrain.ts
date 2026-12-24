import type { Viewer } from "cesium";
import * as Cesium from "cesium";
import { fail, ok, readNumber } from "./exo-params.js";
import type { CapabilityFn, CapabilityReply } from "./exo-types.js";

/**
 * 地形域：按经纬度真采样地形高程（米）。
 *
 * 只用 `sampleTerrainMostDetailed`（向当前 viewer 的地形 provider 请求/采样），
 * 采样失败或 provider 缺失明确报 UPSTREAM_UNREACHABLE，不返回 0 冒充地面。
 */
export interface ExoCesiumTerrain {
  terrain_height: CapabilityFn;
}

export interface ExoCesiumTerrainOptions {
  /** 测试注入；缺省用 Cesium.sampleTerrain。 */
  sampleTerrain?: typeof Cesium.sampleTerrain;
  /** 测试注入；provider 有 availability 时缺省用 Cesium.sampleTerrainMostDetailed。 */
  sampleTerrainMostDetailed?: typeof Cesium.sampleTerrainMostDetailed;
}

export function createExoCesiumTerrain(
  viewer: Viewer,
  options: ExoCesiumTerrainOptions = {},
): ExoCesiumTerrain {
  const sampleTerrain = options.sampleTerrain ?? Cesium.sampleTerrain;
  const sampleMostDetailed = options.sampleTerrainMostDetailed ?? Cesium.sampleTerrainMostDetailed;
  return {
    terrain_height: async (params): Promise<CapabilityReply> => {
      const lon = readNumber(params, "lon");
      const lat = readNumber(params, "lat");
      if (!lon.ok || !lat.ok) {
        return fail("INVALID_PARAMS", "lon / lat 必须是数字");
      }
      if (lon.value === undefined || lat.value === undefined) {
        return fail("INVALID_PARAMS", "缺少参数：lon 或 lat");
      }
      if (Math.abs(lon.value) > 180 || Math.abs(lat.value) > 90) {
        return fail("INVALID_PARAMS", "经纬度越界");
      }
      const provider = viewer.terrainProvider;
      if (!provider) {
        return fail("UPSTREAM_UNREACHABLE", "当前 viewer 未配置地形服务提供者，无法采样高程");
      }
      try {
        const cartographic = Cesium.Cartographic.fromDegrees(lon.value, lat.value);
        // 本项目地形 provider（天地图/高程瓦片包装）没有 availability 清单，
        // sampleTerrainMostDetailed 必抛 DeveloperError；有清单才用最详细，否则按
        // provider.maximumLevel 调 sampleTerrain 取样。
        const availability = (provider as { availability?: unknown }).availability;
        const maxLevelRaw = (provider as { maximumLevel?: unknown }).maximumLevel;
        const level =
          typeof maxLevelRaw === "number" && Number.isInteger(maxLevelRaw) && maxLevelRaw > 0
            ? maxLevelRaw
            : 15;
        const sampled =
          availability !== undefined
            ? await sampleMostDetailed(provider, [cartographic], true)
            : await sampleTerrain(provider, level, [cartographic], true);
        const height = Number(sampled?.[0]?.height);
        if (!Number.isFinite(height)) {
          return fail(
            "UPSTREAM_UNREACHABLE",
            `未采样到 (${lon.value}, ${lat.value}) 的地形高程（地形数据缺失或 provider 不支持）`,
          );
        }
        return ok(
          { lon: lon.value, lat: lat.value, height, sampled: true },
          `(${lon.value}, ${lat.value}) 地形高程 ${height.toFixed(2)} 米`,
        );
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        return fail("UPSTREAM_UNREACHABLE", `地形高程采样失败：${message}`);
      }
    },
  };
}
