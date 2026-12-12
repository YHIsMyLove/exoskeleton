import * as Cesium from "cesium";
import capabilities from "../capabilities.json";
import { type CapabilityReply, connectBridge } from "./client.js";
import { createExoCesium, type ExoCesium, prefetchLayerCatalog } from "./exo-cesium.js";

/** 后端基地址：vite.config.ts 注入；空串＝同源。 */
const BACKEND_BASE = import.meta.env.EXO_BACKEND_BASE ?? "";
const query = new URLSearchParams(location.search);
// 单端口 gateway 下同源 /bridge；?ws=<port> 仍保留给旧联调。
const WS_URL = query.get("ws")
  ? `ws://localhost:${query.get("ws")}`
  : `${location.protocol === "https:" ? "wss" : "ws"}://${location.host || "localhost:4097"}/bridge`;
/** 验收用钩子：?slow=layer_list 给该能力加 500ms 延时，证明页面是 await 回包而不是同步返回。 */
const slowId = query.get("slow");

const statusEl = document.getElementById("status") as HTMLElement;
const setStatus = (connected: boolean): void => {
  statusEl.textContent = connected ? `● 已连接 ${WS_URL}` : `○ 未连接 ${WS_URL}`;
  statusEl.className = connected ? "on" : "off";
};

const viewer = new Cesium.Viewer("map", {
  baseLayer: false,
  baseLayerPicker: false,
  geocoder: false,
  homeButton: false,
  sceneModePicker: false,
  navigationHelpButton: false,
  animation: false,
  timeline: false,
  fullscreenButton: false,
  infoBox: false,
  selectionIndicator: false,
});
viewer.camera.setView({
  destination: Cesium.Cartesian3.fromDegrees(107.638, 35.734, 20000), // 庆阳
});

// 三个测试图层（本地生成，不依赖外部瓦片服务），能力通过 exoId 找到它们。
const addImagery = (id: string, name: string, cells: number): void => {
  const layer = viewer.imageryLayers.addImageryProvider(new Cesium.GridImageryProvider({ cells }));
  Object.assign(layer, { exoId: id, exoName: name });
};
addImagery("img-grid", "网格底图", 4);
addImagery("img-grid-fine", "网格叠加层", 8);

const points = new Cesium.PointPrimitiveCollection();
points.add({
  position: Cesium.Cartesian3.fromDegrees(107.638, 35.734, 0),
  pixelSize: 14,
  color: Cesium.Color.ORANGE,
});
Object.assign(points, { exoId: "point-demo", exoName: "点位图元" });
viewer.scene.primitives.add(points);

// 验收用：脚本要直接断言 viewer.imageryLayers.get(i).show，而不是只信页面回执。
Object.assign(window, { cesiumViewer: viewer });

const api: ExoCesium = createExoCesium(viewer, BACKEND_BASE);
// 启动时预取图层树：只打日志；layer_load 每次调用会重新拉，后端停了立刻报不可达
void prefetchLayerCatalog(BACKEND_BASE);
// kind 取自 capabilities.json（单一真源），hello 只报已实现的这 6 条。
const kinds = new Map(capabilities.capabilities.map((cap) => [cap.id, cap.kind]));
const helloCapabilities = Object.keys(api).map((id) => ({ id, kind: kinds.get(id) ?? "mutation" }));

const dispatch = async (
  name: string,
  params: Record<string, unknown>,
): Promise<CapabilityReply> => {
  // 多来源索引下工具面传 cesium__camera_fly_to；页面只认自己的裸函数键
  const localName = name.startsWith("cesium__") ? name.slice("cesium__".length) : name;
  const fn = api[localName as keyof ExoCesium];
  if (!fn) return { ok: false, code: "NOT_IMPLEMENTED", message: `未实现的能力: ${name}` };
  if (slowId === name) await new Promise((resolve) => setTimeout(resolve, 500));
  const reply = await fn(params);
  console.info(`[cesium] ${name}`, params, reply);
  return reply;
};

setStatus(false);
console.info(`[cesium] 页面就绪，连接 ${WS_URL}`);
connectBridge({
  url: WS_URL,
  app: "cesium",
  source: "cesium",
  capabilities: helloCapabilities,
  dispatch,
  onStatus: setStatus,
  onLog: (line) => {
    console.info(`[cesium] ${line}`);
    if (line.startsWith("hello-ok")) statusEl.textContent = `● ${line}`;
  },
});
