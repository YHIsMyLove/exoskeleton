/**
 * map-chat-server 的 SSE Hub。
 *
 * 原本这里有 152 行：SSE 传输（历史帧/心跳/客户端集合）+ opencode 事件翻译。
 * 两者都已抽到 `@exoskeleton/agent-server`，本文件只负责"把 opencode 的事件流
 * 接到 adapter 再喂给 hub"这一件胶水事。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { type BrowserEvent, createSseHub, createV1Adapter } from "@exoskeleton/agent-server";
import type { OpencodeClient } from "@opencode-ai/sdk";

/** 保留旧导出名，避免调用方改动。 */
export type Out = BrowserEvent;

export type Hub = {
  /** 订阅某个会话的 SSE；返回前先回放历史，页面刷新不丢已渲染内容。 */
  handle: (req: IncomingMessage, res: ServerResponse, sessionID: string) => void;
  /** 后台消费 opencode 全局事件流，按会话分发。 */
  pump: () => Promise<void>;
  clientCount: () => number;
};

/** 工具名 → 中文展示标题（前端卡片用）。 */
const TOOL_TITLES: Record<string, string> = {
  call_capability: "调用页面能力",
  read: "读取能力文档",
};

export function createHub(client: OpencodeClient): Hub {
  const sse = createSseHub();
  const adapter = createV1Adapter();
  /** 当前正在处理的会话上下文；同一时刻只有一个 pump 在跑。 */
  let _current: { sessionID: string } | undefined;

  async function pump(): Promise<void> {
    const sub = await client.event.subscribe({});
    if (!sub.stream) throw new Error("event.subscribe 未返回 stream");
    for await (const event of sub.stream) {
      // adapter 需要知道目标会话；从事件自身取出（v1 的 sessionID 在 properties 里）
      const sessionID = extractSessionID(event);
      if (!sessionID) continue;
      _current = { sessionID };
      const translated = adapter.translate(event, { sessionID, toolTitles: TOOL_TITLES });
      for (const payload of translated) sse.publish(sessionID, payload);
    }
    _current = undefined;
  }

  return {
    handle: (req, res, sessionID) => sse.handle(req, res, sessionID),
    pump,
    clientCount: () => sse.clientCount(),
  };
}

/** v1 事件里 sessionID 的位置随 type 变化，这里统一提取。 */
function extractSessionID(raw: unknown): string | undefined {
  const outer = raw as { payload?: unknown } | undefined;
  const event = (outer?.payload ?? raw) as
    | { properties?: { sessionID?: string; part?: { sessionID?: string } } }
    | undefined;
  return event?.properties?.sessionID ?? event?.properties?.part?.sessionID;
}

/** 暴露给测试：验证 adapter 与 hub 的组合行为。 */
export const __internals = { extractSessionID, TOOL_TITLES };
