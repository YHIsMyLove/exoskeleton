/** spike 用后端内存态替代真实页面：写操作真的改这份状态，结果不是假字符串。 */
export type MapState = {
  zoom: number;
  layers: string[];
  drawn: number;
  basemap: string;
  center: { lon: number; lat: number } | null;
};

export function createMapState(): MapState {
  return { zoom: 10, layers: ["管线", "建筑"], drawn: 0, basemap: "street", center: null };
}

export type ExecResult = { ok: boolean; message: string };

const num = (value: unknown, fallback: number): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

/** 能力执行：未知能力不静默成功，返回 ok:false 让模型/审计都看得见。 */
export function executeCapability(
  state: MapState,
  capabilityId: string,
  params: Record<string, unknown>,
): ExecResult {
  switch (capabilityId) {
    case "zoom_in": {
      state.zoom = Math.min(22, state.zoom + num(params.delta, 1));
      return { ok: true, message: `地图已放大到 ${state.zoom} 级` };
    }
    case "zoom_out": {
      state.zoom = Math.max(0, state.zoom - num(params.delta, 1));
      return { ok: true, message: `地图已缩小到 ${state.zoom} 级` };
    }
    case "add_layer": {
      const name = typeof params.name === "string" && params.name ? params.name : `图层${state.layers.length + 1}`;
      state.layers.push(name);
      return { ok: true, message: `已新增图层「${name}」，当前 ${state.layers.length} 层` };
    }
    case "remove_layer": {
      const name = typeof params.name === "string" && params.name ? params.name : state.layers.at(-1);
      const index = name ? state.layers.indexOf(name) : -1;
      if (index === -1) return { ok: false, message: `未找到图层「${name ?? "（空）"}」` };
      state.layers.splice(index, 1);
      return { ok: true, message: `已删除图层「${name}」，剩余 ${state.layers.length} 层` };
    }
    case "draw_start": {
      state.drawn += 1;
      return { ok: true, message: `已进入绘制模式（${String(params.kind ?? "point")}），当前 ${state.drawn} 个要素` };
    }
    case "draw_clear": {
      const count = state.drawn;
      state.drawn = 0;
      return { ok: true, message: `已清空 ${count} 个绘制要素` };
    }
    case "locate": {
      state.center = { lon: num(params.lon, 116.391), lat: num(params.lat, 39.907) };
      return { ok: true, message: `已定位到 ${state.center.lon},${state.center.lat}` };
    }
    case "switch_basemap": {
      state.basemap = typeof params.basemap === "string" && params.basemap ? params.basemap : "arcgis";
      return { ok: true, message: `底图已切换为 ${state.basemap}` };
    }
    default:
      return { ok: false, message: `未知能力：${capabilityId}` };
  }
}
