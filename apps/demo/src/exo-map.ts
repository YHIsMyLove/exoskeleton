import Feature from "ol/Feature.js";
import Point from "ol/geom/Point.js";
import Draw from "ol/interaction/Draw.js";
import TileLayer from "ol/layer/Tile.js";
import VectorLayer from "ol/layer/Vector.js";
import OlMap from "ol/Map.js";
import { fromLonLat } from "ol/proj.js";
import OSM from "ol/source/OSM.js";
import VectorSource from "ol/source/Vector.js";
import XYZ from "ol/source/XYZ.js";
import CircleStyle from "ol/style/Circle.js";
import Fill from "ol/style/Fill.js";
import Stroke from "ol/style/Stroke.js";
import Style from "ol/style/Style.js";
import View from "ol/View.js";
export interface ExoResult {
  ok: boolean;
  result?: unknown;
  message: string;
}

/** 每个能力只接受一个具名参数对象，与 capabilities.json 的 params 一一对应。 */
export type ExoFn = (args?: Record<string, unknown>) => ExoResult;

/** 键必须与 apps/demo/capabilities/map/capabilities.json 的 id 一致；pnpm check:capabilities 校验。 */
export interface ExoApi {
  zoom_in: ExoFn;
  zoom_out: ExoFn;
  add_layer: ExoFn;
  remove_layer: ExoFn;
  draw_start: ExoFn;
  draw_clear: ExoFn;
  locate: ExoFn;
  switch_basemap: ExoFn;
}

const DEFAULT_CENTER: [number, number] = [116.391, 39.907]; // 北京
// 本机实测：OSM 瓦片超时、CartoDB 要 API key；ArcGIS 免 key 且为 WGS84（与本页坐标一致），
// 高德免 key 但为 GCJ-02（有数百米偏移）。故默认 arcgis，其余仍可切换。
const BASEMAPS = ["arcgis", "gaode", "osm"] as const;
type Basemap = (typeof BASEMAPS)[number];
const DEFAULT_BASEMAP: Basemap = "arcgis";
const LAYER_COLORS = ["#e4572e", "#17bebb", "#ffc914", "#76b041", "#8e6c88", "#2e86ab"];
const DRAW_KINDS: Record<string, "Point" | "LineString" | "Polygon" | undefined> = {
  point: "Point",
  点: "Point",
  line: "LineString",
  线: "LineString",
  polygon: "Polygon",
  面: "Polygon",
};

const num = (value: unknown, fallback: number): number => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

const fail = (message: string): ExoResult => ({ ok: false, message });

const isBasemap = (value: string | undefined): value is Basemap =>
  BASEMAPS.includes(value as Basemap);

const basemapSource = (kind: Basemap) => {
  if (kind === "osm") return new OSM();
  if (kind === "gaode") {
    return new XYZ({
      urls: ["1", "2", "3", "4"].map(
        (s) =>
          `https://webrd0${s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}`,
      ),
      attributions: "© 高德地图（GCJ-02）",
    });
  }
  return new XYZ({
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
    attributions: "Tiles © Esri",
  });
};

export function createExoApi(map: OlMap): ExoApi {
  const drawSource = new VectorSource();
  const drawLayer = new VectorLayer({
    source: drawSource,
    style: new Style({
      stroke: new Stroke({ color: "#ff2d55", width: 3 }),
      fill: new Fill({ color: "rgba(255,45,85,0.15)" }),
      image: new CircleStyle({ radius: 6, fill: new Fill({ color: "#ff2d55" }) }),
    }),
  });
  map.addLayer(drawLayer);

  // locate 的标记独立成层，否则 draw_clear 会把定位点一起擦掉。
  const markerSource = new VectorSource();
  map.addLayer(
    new VectorLayer({
      source: markerSource,
      style: new Style({
        image: new CircleStyle({
          radius: 7,
          fill: new Fill({ color: "#0b6bcb" }),
          stroke: new Stroke({ color: "#ffffff", width: 2 }),
        }),
      }),
    }),
  );

  const tempLayers = new Map<string, VectorLayer<VectorSource>>();
  let layerSeq = 0;
  let draw: Draw | undefined;
  let basemap: Basemap = DEFAULT_BASEMAP;

  const zoomBy = (delta: number, label: string): ExoResult => {
    const view = map.getView();
    const current = view.getZoom();
    if (current === undefined) return fail("地图视图尚未就绪");
    const next = current + delta;
    view.animate({ zoom: next, duration: 250 });
    return {
      ok: true,
      result: { zoom: next },
      message: `${label} ${Math.abs(delta)} 级，当前 ${current} → ${next}`,
    };
  };

  const removeDrawInteraction = () => {
    if (draw) map.removeInteraction(draw);
    draw = undefined;
  };

  return {
    zoom_in: (args) => zoomBy(Math.abs(num(args?.delta, 1)), "放大"),
    zoom_out: (args) => zoomBy(-Math.abs(num(args?.delta, 1)), "缩小"),

    add_layer: (args) => {
      layerSeq += 1;
      const name = str(args?.name) ?? `临时图层${layerSeq}`;
      if (tempLayers.has(name)) return fail(`图层已存在: ${name}`);
      const color = LAYER_COLORS[tempLayers.size % LAYER_COLORS.length];
      const layer = new VectorLayer({
        source: new VectorSource(),
        style: new Style({
          stroke: new Stroke({ color, width: 2 }),
          fill: new Fill({ color: `${color}26` }),
          image: new CircleStyle({ radius: 5, fill: new Fill({ color }) }),
        }),
      });
      map.addLayer(layer);
      tempLayers.set(name, layer);
      return { ok: true, result: { name, color }, message: `新增图层 ${name}（${color}）` };
    },

    remove_layer: (args) => {
      const name = str(args?.name) ?? [...tempLayers.keys()].at(-1);
      if (!name) return fail("当前没有可删除的临时图层");
      const layer = tempLayers.get(name);
      if (!layer) return fail(`图层不存在: ${name}`);
      map.removeLayer(layer);
      tempLayers.delete(name);
      return { ok: true, result: { name }, message: `删除图层 ${name}` };
    },

    draw_start: (args) => {
      const raw = str(args?.kind) ?? "point";
      const kind = DRAW_KINDS[raw];
      if (!kind) return fail(`不支持的绘制类型: ${raw}（可选 point/line/polygon）`);
      removeDrawInteraction();
      draw = new Draw({ source: drawSource, type: kind });
      map.addInteraction(draw);
      draw.on("drawend", () => removeDrawInteraction());
      return { ok: true, result: { kind }, message: `开始绘制 ${kind}，画完一个自动结束` };
    },

    draw_clear: () => {
      removeDrawInteraction();
      const count = drawSource.getFeatures().length;
      drawSource.clear();
      map.render();
      return { ok: true, result: { removed: count }, message: `清空绘制，移除 ${count} 个要素` };
    },

    locate: (args) => {
      const lon = num(args?.lon, DEFAULT_CENTER[0]);
      const lat = num(args?.lat, DEFAULT_CENTER[1]);
      if (Math.abs(lon) > 180 || Math.abs(lat) > 90) return fail(`坐标越界: ${lon}, ${lat}`);
      const view = map.getView();
      view.animate({ center: fromLonLat([lon, lat]), zoom: 11, duration: 400 });
      const marker = new Feature({ geometry: new Point(fromLonLat([lon, lat])) });
      markerSource.clear();
      markerSource.addFeature(marker);
      return { ok: true, result: { lon, lat }, message: `定位到 ${lon}, ${lat}` };
    },

    switch_basemap: (args) => {
      const wanted = str(args?.basemap);
      if (wanted && !isBasemap(wanted)) {
        return fail(`不支持的底图: ${wanted}（可选 ${BASEMAPS.join("/")}）`);
      }
      basemap = isBasemap(wanted)
        ? wanted
        : BASEMAPS[(BASEMAPS.indexOf(basemap) + 1) % BASEMAPS.length];
      const tile = map.getLayers().item(0);
      if (!(tile instanceof TileLayer)) return fail("底图层丢失");
      tile.setSource(basemapSource(basemap));
      return { ok: true, result: { basemap }, message: `底图切换为 ${basemap}` };
    },
  };
}

export function createMap(target: HTMLElement): OlMap {
  return new OlMap({
    target,
    layers: [new TileLayer({ source: basemapSource(DEFAULT_BASEMAP) })],
    view: new View({ center: fromLonLat(DEFAULT_CENTER), zoom: 4 }),
  });
}
