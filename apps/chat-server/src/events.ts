/**
 * chat-server 的 SSE Hub。
 *
 * 改动说明（2026-12-06）：原实现只有 139 行、且**缺少 reasoning 过滤**——
 * opencode 对思考内容也发 `field:"text"`，导致模型的英文思考漏进正文气泡。
 * map-chat-server 那份修了但没回传给这里。
 *
 * 现在统一走 `@exoskeleton/agent-server` 的 v1 adapter，两处行为一致，
 * 且后续修 adapter 即同时修好两个 app。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { type BrowserEvent, createSseHub, createV1Adapter } from "@exoskeleton/agent-server";
import type { OpencodeClient } from "@opencode-ai/sdk";

export type Out = BrowserEvent;

export type Hub = {
  handle: (req: IncomingMessage, res: ServerResponse, sessionID: string) => void;
  pump: () => Promise<void>;
  clientCount: () => number;
};

/** 工具名 → 中文展示标题。chat-server 只读演示，工具是 call_api。 */
const TOOL_TITLES: Record<string, string> = {
  call_api: "调用接口",
  read: "读取接口文档",
};

export function createHub(client: OpencodeClient): Hub {
  const sse = createSseHub();
  const adapter = createV1Adapter();

  async function pump(): Promise<void> {
    const sub = await client.event.subscribe({});
    if (!sub.stream) throw new Error("event.subscribe 未返回 stream");
    for await (const event of sub.stream) {
      const sessionID = extractSessionID(event);
      if (!sessionID) continue;
      for (const payload of adapter.translate(event, { sessionID, toolTitles: TOOL_TITLES })) {
        sse.publish(sessionID, payload);
      }
    }
  }

  return {
    handle: (req, res, sessionID) => sse.handle(req, res, sessionID),
    pump,
    clientCount: () => sse.clientCount(),
  };
}

function extractSessionID(raw: unknown): string | undefined {
  const outer = raw as { payload?: unknown } | undefined;
  const event = (outer?.payload ?? raw) as
    | { properties?: { sessionID?: string; part?: { sessionID?: string } } }
    | undefined;
  return event?.properties?.sessionID ?? event?.properties?.part?.sessionID;
}
