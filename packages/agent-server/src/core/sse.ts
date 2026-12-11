/**
 * SSE 传输层：与具体 agent 协议无关。
 *
 * 负责三件与协议无关的事：
 *  1. 写正确的 SSE 响应头（含防 Nginx 缓冲）
 *  2. 按 Last-Event-ID 补发历史帧（断线重连不重复渲染）
 *  3. 心跳保活 + 客户端集合管理
 *
 * 事件内容由调用方 publish，本模块不理解 BrowserEvent 的语义。
 */

export interface SseFrame {
  seq: number;
  raw: string;
}

export interface SseHubOptions {
  /** 单会话历史帧上限，超出丢最旧的。默认 2000。 */
  historyLimit?: number;
  /** 心跳间隔（毫秒）。默认 15000。 */
  pingMs?: number;
}

export interface SseHub {
  /** 向某会话所有订阅者广播一个事件，并写入历史。 */
  publish: (sessionID: string, payload: unknown) => void;
  /** 处理一个 SSE 请求（接管响应流）。 */
  handle: (req: SseRequest, res: SseResponse, sessionID: string) => void;
  /** 当前订阅者总数。 */
  clientCount: () => number;
  /** 清空所有订阅与历史（关闭时调用）。 */
  close: () => void;
}

/** 只依赖最小必要接口，便于测试时注入假对象。 */
export interface SseRequest {
  headers: Record<string, string | string[] | undefined>;
  on(event: "close", listener: () => void): void;
}

export interface SseResponse {
  writeHead(status: number, headers: Record<string, string>): void;
  write(chunk: string): unknown;
}

const DEFAULT_HISTORY_LIMIT = 2000;
const DEFAULT_PING_MS = 15000;

export function createSseHub(options: SseHubOptions = {}): SseHub {
  const historyLimit = options.historyLimit ?? DEFAULT_HISTORY_LIMIT;
  const pingMs = options.pingMs ?? DEFAULT_PING_MS;

  const clients = new Map<string, Set<SseResponse>>();
  const history = new Map<string, SseFrame[]>();
  const timers = new Map<SseResponse, ReturnType<typeof setInterval>>();
  let seq = 0;

  function publish(sessionID: string, payload: unknown): void {
    seq += 1;
    const raw = `id: ${seq}\ndata: ${JSON.stringify(payload)}\n\n`;
    const frames = history.get(sessionID) ?? [];
    frames.push({ seq, raw });
    if (frames.length > historyLimit) frames.shift();
    history.set(sessionID, frames);
    for (const res of clients.get(sessionID) ?? []) res.write(raw);
  }

  function handle(req: SseRequest, res: SseResponse, sessionID: string): void {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      // Nginx 默认会缓冲响应，SSE 会变成"一次性吐出"
      "x-accel-buffering": "no",
    });

    // Last-Event-ID：EventSource 重连时只补断点之后的事件
    const header = req.headers["last-event-id"];
    const lastID = Number(Array.isArray(header) ? header[0] : header) || 0;
    for (const frame of history.get(sessionID) ?? []) {
      if (frame.seq > lastID) res.write(frame.raw);
    }

    const set = clients.get(sessionID) ?? new Set<SseResponse>();
    set.add(res);
    clients.set(sessionID, set);
    res.write(": connected\n\n");

    const ping = setInterval(() => res.write(": ping\n\n"), pingMs);
    // 不阻塞进程退出
    if (typeof ping === "object" && "unref" in ping && typeof ping.unref === "function") {
      ping.unref();
    }
    timers.set(res, ping);

    req.on("close", () => {
      const timer = timers.get(res);
      if (timer) {
        clearInterval(timer);
        timers.delete(res);
      }
      set.delete(res);
      if (set.size === 0) clients.delete(sessionID);
    });
  }

  function clientCount(): number {
    let n = 0;
    for (const set of clients.values()) n += set.size;
    return n;
  }

  function close(): void {
    for (const timer of timers.values()) clearInterval(timer);
    timers.clear();
    clients.clear();
    history.clear();
  }

  return { publish, handle, clientCount, close };
}
