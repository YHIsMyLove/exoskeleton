import { type RawData, WebSocket, WebSocketServer } from "ws";

/** 页面回执：apps/map 的 `{id, ok, result, message}`。 */
export interface PageReply {
  ok: boolean;
  result?: unknown;
  message?: string;
}

export interface Bridge {
  /** 实际监听端口（传 0 时由系统分配，测试用）。 */
  port: number;
  /** 把一次能力调用转给已连接的页面，等它的回执；任何异常都折成 ok:false。 */
  call(name: string, params: Record<string, unknown>): Promise<PageReply>;
  close(): Promise<void>;
}

const NO_PAGE = "地图页面未连接，请确认 apps/map 已打开";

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
export async function startBridge(port: number, timeoutMs: number): Promise<Bridge> {
  const wss = new WebSocketServer({ port });
  await new Promise<void>((resolve, reject) => {
    wss.once("listening", resolve);
    wss.once("error", reject);
  });

  let page: WebSocket | undefined;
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
    // 最后连上的接管：新标签页一开就覆盖旧页面
    page = socket;
    socket.on("message", (raw) => {
      let reply: { id?: unknown; ok?: unknown; result?: unknown; message?: unknown };
      try {
        reply = JSON.parse(rawText(raw));
      } catch {
        return;
      }
      settle(String(reply.id), {
        ok: reply.ok === true,
        result: reply.result,
        message: typeof reply.message === "string" ? reply.message : undefined,
      });
    });
    socket.on("close", () => {
      // 旧连接断开不影响当前目标；只有当它正是当前目标时才清空
      if (page !== socket) return;
      page = undefined;
      failPending("地图页面已断开，请重新打开 apps/map");
    });
  });

  const address = wss.address();
  const boundPort = address !== null && typeof address === "object" ? address.port : port;
  return {
    port: boundPort,
    call: async (name, params) => {
      const target = page;
      if (!target || target.readyState !== WebSocket.OPEN) return { ok: false, message: NO_PAGE };
      const msgId = `c${++seq}`;
      return new Promise<PageReply>((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(msgId);
          resolve({ ok: false, message: `等待页面回执超时（${timeoutMs}ms）` });
        }, timeoutMs);
        pending.set(msgId, { resolve, timer });
        try {
          target.send(JSON.stringify({ id: msgId, name, params }));
        } catch (error: unknown) {
          settle(msgId, {
            ok: false,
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
