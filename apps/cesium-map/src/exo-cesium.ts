import type { Viewer } from "cesium";
import type { CapabilityFn, CapabilityReply } from "./client.js";
import { createExoCesiumCamera, type ExoCesiumCamera } from "./exo-camera.js";
import { createExoCesiumIo, type ExoCesiumIo, prefetchLayerCatalog } from "./exo-io.js";

export { prefetchLayerCatalog };

/**
 * 能力域名各占一个模块：图层域 6 条 + 相机域 6 条 + 外部 IO 3 条。
 * 对象按挂在 Cesium 对象上的 `exoId` 查找，不另建注册表；
 * 查找范围是 viewer.imageryLayers + viewer.scene.primitives 顶层。
 */
interface Tagged {
  exoId?: string;
  exoName?: string;
  show?: boolean;
  alpha?: number;
}

interface FoundLayer {
  id: string;
  name: string;
  object: Tagged;
}

export interface ExoCesium extends ExoCesiumCamera, ExoCesiumIo {
  layer_list: CapabilityFn;
  layer_show: CapabilityFn;
  layer_hide: CapabilityFn;
  layer_toggle: CapabilityFn;
  layer_set_opacity: CapabilityFn;
  layer_get_visible: CapabilityFn;
}

const MISSING: CapabilityReply = {
  ok: false,
  code: "INVALID_PARAMS",
  message: "图层不存在或未加载",
};

const asTagged = (value: unknown): Tagged | undefined =>
  typeof value === "object" && value !== null ? (value as Tagged) : undefined;

function layersOf(viewer: Viewer): FoundLayer[] {
  const found: FoundLayer[] = [];
  const push = (value: unknown): void => {
    const tagged = asTagged(value);
    if (!tagged?.exoId) return;
    found.push({ id: tagged.exoId, name: tagged.exoName ?? tagged.exoId, object: tagged });
  };
  for (let i = 0; i < viewer.imageryLayers.length; i += 1) push(viewer.imageryLayers.get(i));
  for (let i = 0; i < viewer.scene.primitives.length; i += 1) push(viewer.scene.primitives.get(i));
  return found;
}

export function createExoCesium(viewer: Viewer, backendBase = ""): ExoCesium {
  /** 共同的取图层与参数校验；找不到时统一 INVALID_PARAMS，绝不假成功。 */
  const withLayer = (
    params: Record<string, unknown>,
    action: (layer: FoundLayer) => CapabilityReply,
  ): CapabilityReply => {
    const id = typeof params.layerId === "string" ? params.layerId.trim() : "";
    if (id === "") return { ok: false, code: "INVALID_PARAMS", message: "缺少参数：layerId" };
    const layer = layersOf(viewer).find((item) => item.id === id);
    return layer ? action(layer) : MISSING;
  };

  const setVisible =
    (visible: boolean): CapabilityFn =>
    async (params) =>
      withLayer(params, ({ id, object }) => {
        object.show = visible;
        return {
          ok: true,
          result: { id, visible },
          message: `图层 ${id} ${visible ? "已显示" : "已隐藏"}`,
        };
      });

  return {
    ...createExoCesiumCamera(viewer),
    ...createExoCesiumIo(viewer, backendBase),

    layer_list: async () => {
      const layers = layersOf(viewer).map(({ id, name, object }) => ({
        id,
        name,
        visible: object.show === true,
        alpha: typeof object.alpha === "number" ? object.alpha : undefined,
      }));
      return { ok: true, result: layers, message: `共 ${layers.length} 个已加载图层` };
    },

    layer_show: setVisible(true),

    layer_hide: setVisible(false),

    layer_toggle: async (params) =>
      withLayer(params, ({ id, object }) => {
        object.show = object.show !== true;
        return {
          ok: true,
          result: { id, visible: object.show },
          message: `图层 ${id} 已${object.show ? "显示" : "隐藏"}`,
        };
      }),

    layer_set_opacity: async (params) => {
      const opacity = Number(params.opacity);
      const valid = Number.isFinite(opacity) && opacity >= 0 && opacity <= 1;
      return withLayer(params, ({ id, object }) => {
        if (!valid) {
          return { ok: false, code: "INVALID_PARAMS", message: "opacity 必须是 0~1 的数字" };
        }
        if (typeof object.alpha !== "number") {
          return { ok: false, code: "INVALID_PARAMS", message: "该图层不支持透明度" };
        }
        object.alpha = opacity;
        return { ok: true, result: { id, opacity }, message: `图层 ${id} 透明度设为 ${opacity}` };
      });
    },

    layer_get_visible: async (params) =>
      withLayer(params, ({ id, object }) => ({
        ok: true,
        result: { id, visible: object.show === true },
        message: `图层 ${id} 当前${object.show === true ? "可见" : "不可见"}`,
      })),
  };
}
