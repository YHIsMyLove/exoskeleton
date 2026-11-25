import { type RawData, WebSocket, WebSocketServer } from "ws";
import type { CapabilityIndex } from "./capability-index.js";
import { type KindTimeouts, DEFAULT_KIND_TIMEOUTS, DEFAULT_MAX_CALL_TIMEOUT_MS } from "./config.js";

/** 页面回执：apps/map 的 `{id, ok, result, message}`；新版页面可带标准错误码。 */
export interface PageReply {
  ok: boolean;
  result?: unknown;
  /** 页面回什么就透传什么：NOT_FOUND / NOT_IMPLEMENTED / INVALID_PARAMS / BUSY / TIMEOUT / INTERNAL。 */
  code?: string;
  message?: string;
}

/** 页面 hello 自报的信息；老页面不发 hello → legacy=true、capabilities 为空。 */
export interface PageInfo {
  app: string | undefined;
  legacy: boolean;
  /** id → kind（页面自报）；index 有该 id 时以 index 为准，这里只兜底。 */
  capabilities: Map<string, string>;
}

export interface BridgeOptions {
  /** 能力索引：提供 kind / timeoutMs；hello-ok 的 accepted 也按它过滤。 */
  index?: CapabilityIndex;
  /** kind → 毫秒；缺省用 config.ts 的内置表。 */
  kindTimeouts?: KindTimeouts;
  /** 单次调用硬顶；缺省 110000（chat-proxy 整轮上限 120s）。 */
  maxCallTimeoutMs?: number;
}

export interface Bridge {
  /** 实际监听端口（传 0 时由系统分配，测试用）。 */
  port: number;
  /** 把一次能力调用转给已连接的页面，等它的回执；任何异常都折成 ok:false。 */
  call(name: string, params: Record<string, unknown>): Promise<PageReply>;
  close(): Promise<void>;
}

/** 真实 bridge 额外暴露的查询面；测试里的假 bridge 只需实现 Bridge 三件套。 */
export type LiveBridge = Bridge & {
  /** 当前页面（最后连上的那个）的 hello 信息；未连接时 undefined。 */
  page(): PageInfo | undefined;
  /** 该能力实际生效的超时，测试与排查用。 */
  timeoutFor(name: string): number;
};

const NO_PAGE = "地图页面未连接，请确认 apps/map 已打开";

/** 页面 hello：`{type:"hello",role:"page",app?,capabilities:[{id,kind?}]}`；不合格的帧按普通回执处理。 */
interface PageHello {
  app: string | undefined;
  capabilities: Array<{ id: string; kind: string | undefined }>;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function readHello(message: Record<string, unknown>): PageHello | undefined {
  if (message.type !== "hello" || message.role !== "page" || !Array.isArray(message.capabilities)) {
    return undefined;
  }
  const capabilities = message.capabilities
    .filter(isRecord)
    .filter(
      (cap): cap is { id: string; kind?: unknown } => typeof cap.id === "string" && cap.id !== "",
    )
    .map((cap) => ({ id: cap.id, kind: typeof cap.kind === "string" ? cap.kind : undefined }));
  return { app: typeof message.app === "string" ? message.app : undefined, capabilities };
}

interface TimeoutPolicy {
  /** 未声明 kind 时的兜底（旧 EXO_WS_TIMEOUT_MS）。 */
  fallbackMs: number;
  kindTimeouts: KindTimeouts;
  maxCallTimeoutMs: number;
  index?: CapabilityIndex;
}

/**
 * 能力级 timeoutMs 优先，否则按 kind 查表（都没有走旧全局值），最后压硬顶。
 * 例：readonly 10s / mutation 30s / long_running 300s，硬顶默认 110s。
 */
export function resolveTimeout(
  name: string,
  page: PageInfo | undefined,
  policy: TimeoutPolicy,
): number {
  const entry = policy.index?.byId.get(name);
  // index 有该能力就只信 index（含 kind 缺失）：页面自报只给 index 没有的 id 兜底
  const kind = entry ? entry.kind : page?.capabilities.get(name);
  const kindMs = (kind === undefined ? undefined : policy.kindTimeouts[kind]) ?? policy.fallbackMs;
  return Math.min(entry?.timeoutMs ?? kindMs, policy.maxCallTimeoutMs);
}

/** ws 的 RawData → utf8 文本；只处理文本帧（页面永远发 JSON 字符串）。 */
const rawText = (raw: RawData): string =>
  Array.isArray(raw)
    ? Buffer.concat(raw).toString("utf8")
    : Buffer.from(raw as ArrayBuffer).toString("utf8");

/**
 * 在 `port` 上起 WS server；页面连上来后把 call() 的请求转发过去，按 msgId 等回执。
 * 单页面场景：只用**最后**连上的客户端——旧标签页占着端口时，新标签一开就接管，
 * 否则用户的调用会被派发到看不见的旧页面。
 */
export async function startBridge(
  port: number,
  timeoutMs: number,
  options: BridgeOptions = {},
): Promise<LiveBridge> {
  const policy: TimeoutPolicy = {
    fallbackMs: timeoutMs,
    kindTimeouts: options.kindTimeouts ?? DEFAULT_KIND_TIMEOUTS,
    maxCallTimeoutMs: options.maxCallTimeoutMs ?? DEFAULT_MAX_CALL_TIMEOUT_MS,
    index: options.index,
  };
  const wss = new WebSocketServer({ port });
  await new Promise<void>((resolve, reject) => {
    wss.once("listening", resolve);
    wss.once("error", reject);
  });

  let page: WebSocket | undefined;
  let info: PageInfo | undefined;
  let seq = 0;
  const pending = new Map<string, { resolve: (reply: PageReply) => void; timer: NodeJS.Timeout }>();

  const settle = (msgId: string, reply: PageReply): void => {
    const entry = pending.get(msgId);
    if (!entry) return;
    pending.delete(msgId);
    clearTimeout(entry.timer);
    entry.resolve(reply);
  };
  const failPending = (message: string): void => {
    for (const msgId of [...pending.keys()]) settle(msgId, { ok: false, message });
  };

  wss.on("connection", (socket) => {
    // 最后连上的接管：新标签页一开就覆盖旧页面；不发 hello 的老页面按 legacy 处理
    page = socket;
    info = { app: undefined, legacy: true, capabilities: new Map() };
    socket.on("message", (raw) => {
      let message: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(rawText(raw));
        if (!isRecord(parsed)) return;
        message = parsed;
      } catch {
        return;
      }
      const hello = readHello(message);
      if (hello) {
        // last-wins 语义不变：hello 只记录当前页面的自报，不抢接管
        if (socket !== page) return;
        // index 有该能力时忽略页面自报的 kind（冲突要留痕）；只有 index 无该条目才兜底
        const kinds = new Map<string, string>();
        for (const cap of hello.capabilities) {
          if (cap.kind === undefined) continue;
          const indexed = policy.index?.byId.get(cap.id);
          if (indexed) {
            if (indexed.kind !== cap.kind) {
              process.stderr.write(
                `[exo-cap-mcp] 能力 ${cap.id} 页面自报 kind=${cap.kind} 与 index kind=${indexed.kind ?? "(缺失)"} 冲突，以 index 为准\n`,
              );
            }
            continue;
          }
          kinds.set(cap.id, cap.kind);
        }
        info = { app: hello.app, legacy: false, capabilities: kinds };
        socket.send(
          JSON.stringify({
            type: "hello-ok",
            app: hello.app ?? "unknown",
            accepted: hello.capabilities
              .map((cap) => cap.id)
              .filter((id) => policy.index === undefined || policy.index.byId.has(id)),
            ts: Date.now(),
          }),
        );
        return;
      }
      settle(String(message.id), {
        ok: message.ok === true,
        result: message.result,
        code: typeof message.code === "string" ? message.code : undefined,
        message: typeof message.message === "string" ? message.message : undefined,
      });
    });
    socket.on("close", () => {
      // 旧连接断开不影响当前目标；只有当它正是当前目标时才清空
      if (page !== socket) return;
      page = undefined;
      info = undefined;
      failPending("地图页面已断开，请重新打开 apps/map");
    });
  });

  const address = wss.address();
  const boundPort = address !== null && typeof address === "object" ? address.port : port;
  return {
    port: boundPort,
    page: () => info,
    timeoutFor: (name) => resolveTimeout(name, info, policy),
    call: async (name, params) => {
      const target = page;
      if (!target || target.readyState !== WebSocket.OPEN) return { ok: false, message: NO_PAGE };
      const msgId = `c${++seq}`;
      const budget = resolveTimeout(name, info, policy);
      return new Promise<PageReply>((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(msgId);
          resolve({ ok: false, code: "TIMEOUT", message: `等待页面回执超时（${budget}ms）` });
        }, budget);
        pending.set(msgId, { resolve, timer });
        try {
          target.send(JSON.stringify({ id: msgId, name, params }));
        } catch (error: unknown) {
          settle(msgId, {
            ok: false,
            code: "INTERNAL",
            message: `发送失败：${error instanceof Error ? error.message : String(error)}`,
          });
        }
      });
    },
    close: async () => {
      failPending("服务正在关闭");
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}
