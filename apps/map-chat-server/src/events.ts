import type { IncomingMessage, ServerResponse } from "node:http";
import type { OpencodeClient } from "@opencode-ai/sdk";

/** 浏览器侧事件（走 SSE 默认 message 事件，前端按 type 分发）。 */
export type Out =
  | { type: "delta"; messageID: string; delta: string }
  | { type: "tool"; part: Record<string, unknown> }
  | { type: "status"; status: string }
  | { type: "done" }
  | { type: "error"; message: string };

/** 每会话历史帧上限：一轮对话几十帧，2000 够回放，超了丢最旧的。 */
const HISTORY_LIMIT = 2000;
const PING_MS = 15000;

export type Hub = {
  /** 订阅某个会话的 SSE；返回前先回放历史，页面刷新不丢已渲染内容。 */
  handle: (req: IncomingMessage, res: ServerResponse, sessionID: string) => void;
  /** 后台消费 opencode 全局事件流，按会话分发。 */
  pump: () => Promise<void>;
  clientCount: () => number;
};

function describeError(error: unknown): string {
  if (!error) return "未知错误";
  if (typeof error === "string") return error;
  const e = error as { name?: string; data?: { message?: string } };
  return e.data?.message ?? e.name ?? JSON.stringify(error);
}

export function createHub(client: OpencodeClient): Hub {
  const clients = new Map<string, Set<ServerResponse>>();
  const history = new Map<string, { seq: number; raw: string }[]>();
  /** partID → part.type：opencode 对 reasoning 也发 field:"text"，只能按 part 类型过滤 */
  const partTypes = new Map<string, string>();
  const MAX_PARTS = 5000;
  let seq = 0;

  function publish(sessionID: string, payload: Out): void {
    seq += 1;
    const raw = `id: ${seq}\ndata: ${JSON.stringify(payload)}\n\n`;
    const frames = history.get(sessionID) ?? [];
    frames.push({ seq, raw });
    if (frames.length > HISTORY_LIMIT) frames.shift();
    history.set(sessionID, frames);
    for (const res of clients.get(sessionID) ?? []) res.write(raw);
  }

  /** opencode 事件 → 浏览器事件；未识别的类型丢弃，不把内部实现泄到页面。 */
  function route(raw: unknown): void {
    const event = asEvent(raw);
    const props = event?.properties;
    const type = event?.type;
    if (!props || !type) return;
    const sessionID = props.sessionID ?? props.part?.sessionID ?? props.info?.sessionID;
    if (!sessionID) return;

    switch (type) {
      case "message.part.delta": {
        // 只转发正文增量。opencode 1.19 对 reasoning 也发 field:"text"（只是 partID 指向
        // 一个 type=reasoning 的 part），所以单看 field 会把模型的英文思考漏进气泡。
        const { messageID, delta, partID } = props;
        const kind = partID ? partTypes.get(partID) : undefined;
        if (props.field === "text" && messageID && delta && kind !== "reasoning") {
          publish(sessionID, { type: "delta", messageID, delta });
        }
        return;
      }
      case "message.part.updated": {
        const part = props.part;
        if (part?.id && part.type) {
          partTypes.set(part.id, part.type);
          const oldest = partTypes.keys().next().value;
          if (partTypes.size > MAX_PARTS && oldest !== undefined) partTypes.delete(oldest);
        }
        // 只转发工具段落；文本靠 delta 增量渲染，不再重复发整段快照。
        if (part?.type === "tool") publish(sessionID, { type: "tool", part: part as unknown as Record<string, unknown> });
        return;
      }
      case "session.status":
        publish(sessionID, { type: "status", status: props.status?.type ?? "unknown" });
        return;
      case "session.idle":
        publish(sessionID, { type: "done" });
        return;
      case "session.error":
        publish(sessionID, { type: "error", message: describeError(props.error) });
        return;
      default:
        return;
    }
  }

  async function pump(): Promise<void> {
    const sub = await client.event.subscribe({});
    if (!sub.stream) throw new Error("event.subscribe 未返回 stream");
    for await (const event of sub.stream) route(event);
  }

  function handle(req: IncomingMessage, res: ServerResponse, sessionID: string): void {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });

    // Last-Event-ID：EventSource 自动重连时只补断点之后的事件，不重复渲染。
    const lastID = Number(req.headers["last-event-id"] ?? 0) || 0;
    for (const frame of history.get(sessionID) ?? []) {
      if (frame.seq > lastID) res.write(frame.raw);
    }

    const set = clients.get(sessionID) ?? new Set<ServerResponse>();
    set.add(res);
    clients.set(sessionID, set);
    res.write(": connected\n\n");

    const ping = setInterval(() => res.write(": ping\n\n"), PING_MS);
    req.on("close", () => {
      clearInterval(ping);
      set.delete(res);
      if (set.size === 0) clients.delete(sessionID);
    });
  }

  return {
    handle,
    pump,
    clientCount: () => [...clients.values()].reduce((n, set) => n + set.size, 0),
  };
}

type WireEvent = { type?: string; properties?: WireProps };

/** 事件 properties 的形状随 type 变化，SDK 类型没收录 message.part.delta 等运行时事件，按结构取字段。 */
type WireProps = {
  sessionID?: string;
  messageID?: string;
  partID?: string;
  delta?: string;
  field?: string;
  status?: { type?: string };
  error?: unknown;
  part?: { id?: string; type?: string; sessionID?: string };
  info?: { id?: string; role?: string; sessionID?: string };
};

/** SDK 的 event 流是 GlobalEvent（外层包 payload），统一取内层。 */
function asEvent(raw: unknown): WireEvent | undefined {
  return ((raw as { payload?: WireEvent })?.payload ?? raw) as WireEvent | undefined;
}
