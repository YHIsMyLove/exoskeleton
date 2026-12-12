import { createExoApi, createMap } from "./exo-map.js";

/**
 * 运行时配置：由页面根目录 config.js 提供，打包后可直接改，不用重新构建。
 * 缺省值用当前访问的主机名，局域网打开也能直连；端口与后端 exo.config.json 一致。
 */
const runtime = (window as unknown as { __EXO_CONFIG__?: { mapWsUrl?: string } }).__EXO_CONFIG__;
// 单端口 gateway 下走同源 /bridge；显式配置 mapWsUrl 仍可指向独立桥。
const WS_URL =
  runtime?.mapWsUrl ??
  `${location.protocol === "https:" ? "wss" : "ws"}://${location.host || "localhost:4097"}/bridge`;

const statusEl = document.getElementById("status") as HTMLElement;
const logEl = document.getElementById("log") as HTMLElement;

const setStatus = (connected: boolean) => {
  statusEl.textContent = connected ? `● 已连接 ${WS_URL}` : `○ 未连接 ${WS_URL}`;
  statusEl.className = connected ? "on" : "off";
};

const log = (text: string) => {
  const line = document.createElement("div");
  const now = new Date().toLocaleTimeString("zh-CN", { hour12: false });
  line.textContent = `[${now}] ${text}`;
  logEl.prepend(line);
  while (logEl.childElementCount > 200) logEl.lastElementChild?.remove();
};

const map = createMap(document.getElementById("map") as HTMLElement);
const api = createExoApi(map);

/** 所有能力调用都走这里：写日志 + 返回统一结果，WS 与手动点击共用。 */
const invoke = (name: string, params?: Record<string, unknown>) => {
  const fn = api[name as keyof typeof api];
  const result = fn ? fn(params) : { ok: false, message: `未知能力: ${name}` };
  const argText = params && Object.keys(params).length > 0 ? JSON.stringify(params) : "";
  log(`${name}(${argText}) → ${result.ok ? "ok" : "fail"} ${result.message}`);
  return result;
};

declare global {
  interface Window {
    exoMap: Record<string, (params?: Record<string, unknown>) => ReturnType<typeof invoke>>;
  }
}

window.exoMap = Object.fromEntries(
  Object.keys(api).map((key) => [key, (params?: Record<string, unknown>) => invoke(key, params)]),
);

interface WsRequest {
  id: string | number;
  name: string;
  params?: Record<string, unknown>;
}

const connect = () => {
  const ws = new WebSocket(WS_URL);
  ws.onopen = () => setStatus(true);
  ws.onclose = () => {
    setStatus(false);
    setTimeout(connect, 2000);
  };
  ws.onerror = () => ws.close();
  ws.onmessage = (event) => {
    let req: WsRequest;
    try {
      req = JSON.parse(String(event.data));
    } catch {
      log("收到非 JSON 消息，已忽略");
      return;
    }
    const { ok, result, message } = invoke(req.name, req.params);
    ws.send(JSON.stringify({ id: req.id, ok, result, message }));
  };
};

document.getElementById("tools")?.addEventListener("click", (event) => {
  const btn = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-cap]");
  if (btn) invoke(btn.dataset.cap as string, JSON.parse(btn.dataset.params ?? "{}"));
});

setStatus(false);
log("页面就绪，等待 WS 连接…");
connect();
