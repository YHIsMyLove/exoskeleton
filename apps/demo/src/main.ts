import "ol/ol.css";
import * as Cesium from "cesium";
import specCesium from "../capabilities/cesium/capabilities.json" with { type: "json" };
import specMap from "../capabilities/map/capabilities.json" with { type: "json" };
import { connectBridge, type HelloCapability } from "./cesium/client.js";
import { createCesiumCapabilities } from "./cesium/exo-cesium.js";
import { createExoApi, createMap } from "./exo-map.js";
import "./style.css";

const runtime = (window as unknown as { __EXO_CONFIG__?: { mapWsUrl?: string } }).__EXO_CONFIG__;
const WS_URL =
  runtime?.mapWsUrl ??
  `${location.protocol === "https:" ? "wss" : "ws"}://${location.host || "localhost:4097"}/bridge`;

const logEl = document.getElementById("log") as HTMLElement;
const logCountEl = document.getElementById("log-count");

const logKind = (text: string): string => {
  if (/fail|失败|错误/i.test(text)) return "error";
  if (text.includes("→ ok")) return "ok";
  if (text.startsWith("[2D")) return "map";
  if (text.startsWith("[3D")) return "cesium";
  return "sys";
};

const log = (text: string): void => {
  const row = document.createElement("div");
  row.className = `log-row log-row--${logKind(text)}`;
  const time = document.createElement("time");
  time.textContent = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  const message = document.createElement("span");
  message.className = "log-msg";
  message.textContent = text;
  row.append(time, message);
  logEl.prepend(row);
  while (logEl.childElementCount > 200) logEl.lastElementChild?.remove();
  if (logCountEl) logCountEl.textContent = String(logEl.childElementCount);
};

document.getElementById("log-clear")?.addEventListener("click", () => {
  logEl.replaceChildren();
  if (logCountEl) logCountEl.textContent = "0";
});

function setStatus(id: string, connected: boolean, label: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  const text = el.querySelector(".status-label");
  if (text) text.textContent = `${label} ${connected ? "已连接" : "未连接"}`;
  el.className = `status ${connected ? "on" : "off"}`;
}

// ---------- 2D：OpenLayers ----------
const map2d = createMap(document.getElementById("map2d") as HTMLElement);
const api2d = createExoApi(map2d);

const invoke2d = (name: string, params?: Record<string, unknown>) => {
  const localName = name.startsWith("map__") ? name.slice("map__".length) : name;
  const fn = api2d[localName as keyof typeof api2d];
  const result = fn ? fn(params) : { ok: false, message: `未知能力: ${name}` };
  const argText = params && Object.keys(params).length > 0 ? JSON.stringify(params) : "";
  log(`[2D] ${name}(${argText}) → ${result.ok ? "ok" : "fail"} ${result.message}`);
  return result;
};

declare global {
  interface Window {
    exoMap: Record<string, (params?: Record<string, unknown>) => ReturnType<typeof invoke2d>>;
  }
}

// 手动调试入口 + check-capabilities 的注册标记，请保留 window.exoMap 赋值形式
window.exoMap = Object.fromEntries(
  Object.keys(api2d).map((key) => [
    key,
    (params?: Record<string, unknown>) => invoke2d(key, params),
  ]),
);

const map2dCaps: HelloCapability[] = specMap.capabilities
  .filter((cap) => cap.id in api2d)
  .map((cap) => ({
    id: cap.id,
    kind: (cap as { kind?: string }).kind ?? "mutation",
  }));

connectBridge({
  url: WS_URL,
  app: "map",
  source: "map",
  capabilities: map2dCaps,
  dispatch: async (name, params) => invoke2d(name, params),
  onStatus: (connected) => setStatus("status-2d", connected, "2D"),
  onLog: (line) => log(`[2D bridge] ${line}`),
});

// ---------- 3D：Cesium ----------
const viewer = new Cesium.Viewer("map3d", {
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
  destination: Cesium.Cartesian3.fromDegrees(116.391, 39.907, 20000),
});

const addImagery = (id: string, name: string, cells: number): void => {
  const layer = viewer.imageryLayers.addImageryProvider(new Cesium.GridImageryProvider({ cells }));
  Object.assign(layer, { exoId: id, exoName: name, exoType: "imagery" });
};
addImagery("img-grid", "网格底图", 4);
addImagery("img-grid-fine", "网格叠加层", 8);

const points = new Cesium.PointPrimitiveCollection();
points.add({
  position: Cesium.Cartesian3.fromDegrees(116.391, 39.907, 0),
  pixelSize: 14,
  color: Cesium.Color.ORANGE,
});
viewer.scene.primitives.add(points);

Object.assign(window, { cesiumViewer: viewer });

const api3d = createCesiumCapabilities(viewer);
const implemented3d = new Set(Object.keys(api3d));
const cesiumCaps: HelloCapability[] = specCesium.capabilities
  .filter((cap) => implemented3d.has(cap.id))
  .map((cap) => ({ id: cap.id, kind: (cap as { kind?: string }).kind ?? "mutation" }));

const dispatch3d = async (name: string, params: Record<string, unknown>) => {
  // bridge 已按来源路由并下发裸 id；这里再兜底剥一次 cesium__ 前缀，兼容直接调试调用
  const localName = name.startsWith("cesium__") ? name.slice("cesium__".length) : name;
  const fn = api3d[localName as keyof typeof api3d];
  if (!fn) return { ok: false, code: "NOT_IMPLEMENTED", message: `未实现的能力: ${name}` };
  const reply = await fn(params);
  const argText = Object.keys(params).length > 0 ? JSON.stringify(params) : "";
  log(`[3D] ${name}(${argText}) → ${reply.ok ? "ok" : "fail"} ${reply.message ?? ""}`);
  return reply;
};

connectBridge({
  url: WS_URL,
  app: "cesium",
  source: "cesium",
  capabilities: cesiumCaps,
  dispatch: dispatch3d,
  onStatus: (connected) => setStatus("status-3d", connected, "3D"),
  onLog: (line) => log(`[3D bridge] ${line}`),
});

// ---------- UI：视图切换 / 快捷能力 / 助手 ----------
const mapsEl = document.querySelector(".maps") as HTMLElement;
for (const button of document.querySelectorAll<HTMLButtonElement>(".modes button")) {
  button.addEventListener("click", () => {
    for (const item of document.querySelectorAll<HTMLButtonElement>(".modes button")) {
      item.classList.remove("active");
      item.setAttribute("aria-pressed", "false");
    }
    button.classList.add("active");
    button.setAttribute("aria-pressed", "true");
    mapsEl.dataset.mode = button.dataset.mode ?? "split";
    requestAnimationFrame(() => {
      map2d.updateSize();
      viewer.resize();
    });
  });
}

document.querySelector(".quick")?.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-cap]");
  if (!button) return;
  const params = JSON.parse(button.dataset.params ?? "{}") as Record<string, unknown>;
  const source = button.dataset.source;
  const cap = button.dataset.cap as string;
  if (source === "map") {
    invoke2d(cap, params);
  } else if (source === "cesium") {
    void dispatch3d(cap, params);
  }
});

log("页面就绪，等待 WS 连接…");
const assistantRoot = document.getElementById("assistant");
if (assistantRoot) {
  void import("./assistant/mount.js")
    .then(({ mountAssistant }) => mountAssistant(assistantRoot))
    .catch((error: unknown) => {
      log(`助手加载失败：${error instanceof Error ? error.message : String(error)}`);
    });
}
