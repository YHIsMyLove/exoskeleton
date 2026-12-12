import spec from "../capabilities.json" with { type: "json" };
import { createExoApi, createMap } from "./exo-map.js";

/** M2：页面自报来源；多来源索引里能力 key 为 map__<id>。 */
const SOURCE_ID = "map";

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
  // 多来源索引下工具面传 map__zoom_in；页面只认自己的裸函数键
  const localName = name.startsWith(`${SOURCE_ID}__`) ? name.slice(SOURCE_ID.length + 2) : name;
  const fn = api[localName as keyof typeof api];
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
  ws.onopen = () => {
    setStatus(true);
    // M2：自报来源与已实现能力；bridge 用 hello ∩ index 过滤 accepted（老页面不发也兼容）
    const kinds = new Map<string, string | undefined>(
      spec.capabilities.map((cap) => [cap.id, (cap as { kind?: string }).kind]),
    );
    ws.send(
      JSON.stringify({
        type: "hello",
        role: "page",
        app: "map",
        source: SOURCE_ID,
        capabilities: Object.keys(api).map((id) => ({ id, kind: kinds.get(id) })),
      }),
    );
  };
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

/**
 * M5：助手是独立 chunk，首次点击才下载 Vue/ui-vue/CopilotKit 样式层。
 * 挂载失败只写操作日志，不影响地图与 WS 能力调用。
 */
const assistantButton = document.getElementById("assistant-toggle") as HTMLButtonElement | null;
const assistantRoot = document.getElementById("assistant");
assistantButton?.addEventListener("click", () => {
  if (!assistantRoot) return;
  if (assistantButton.dataset.loaded === "1") {
    assistantRoot.hidden = !assistantRoot.hidden;
    assistantButton.textContent = assistantRoot.hidden ? "打开助手" : "收起助手";
    return;
  }
  assistantButton.dataset.loaded = "1";
  assistantButton.disabled = true;
  void import("./assistant/mount.js")
    .then(({ mountAssistant }) => {
      mountAssistant(assistantRoot);
      assistantButton.textContent = "收起助手";
      assistantButton.disabled = false;
    })
    .catch((error: unknown) => {
      assistantButton.dataset.loaded = "0";
      assistantButton.disabled = false;
      log(`助手加载失败：${error instanceof Error ? error.message : String(error)}`);
    });
});
