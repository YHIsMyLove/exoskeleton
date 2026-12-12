import { describe, expect, it } from "vitest";
import type { AdapterContext, BrowserEvent } from "../types.js";
import { createV1Adapter } from "./opencode-v1.js";

/**
 * v1（SDK 1.3.2）样本：形状取自 exoskeleton `apps/map-chat-server/src/events.ts`
 * 里已跑通的线上实现，事件名与取值路径与之一致。
 */

const SID = "ses_abc";
const CTX: AdapterContext = { sessionID: SID };

const ev = (type: string, properties: Record<string, unknown>) => ({
  type,
  properties,
});

describe("opencode-v1 adapter", () => {
  it("正文增量：field=text 且 part 类型未知 → delta", () => {
    const hits = createV1Adapter().translate(
      ev("message.part.delta", { sessionID: SID, messageID: "m1", delta: "你好", field: "text" }),
      CTX,
    );
    expect(hits).toEqual([{ type: "delta", messageID: "m1", delta: "你好" }]);
  });

  it("reasoning 过滤：同 field=text 但 part 类型是 reasoning → reasoning", () => {
    const adapter = createV1Adapter();
    // 先让 adapter 记住这个 part 的类型
    adapter.translate(
      ev("message.part.updated", {
        sessionID: SID,
        part: { id: "pr1", type: "reasoning", sessionID: SID },
      }),
      CTX,
    );
    const hits = adapter.translate(
      ev("message.part.delta", {
        sessionID: SID,
        messageID: "m1",
        delta: "thinking",
        field: "text",
        partID: "pr1",
      }),
      CTX,
    );
    expect(hits).toEqual([{ type: "reasoning", messageID: "m1", delta: "thinking" }]);
  });

  it("非 text 字段的 delta 被丢弃", () => {
    const hits = createV1Adapter().translate(
      ev("message.part.delta", { sessionID: SID, messageID: "m1", delta: "x", field: "other" }),
      CTX,
    );
    expect(hits).toEqual([]);
  });

  it("工具段：part.type=tool → tool 事件", () => {
    const hits = createV1Adapter().translate(
      ev("message.part.updated", {
        sessionID: SID,
        part: {
          id: "p1",
          type: "tool",
          sessionID: SID,
          callID: "call_1",
          tool: "call_capability",
          state: { status: "completed", input: { id: "zoom_in" }, output: "ok" },
        },
      }),
      CTX,
    );
    expect(hits).toHaveLength(1);
    const part = (hits[0] as Extract<BrowserEvent, { type: "tool" }>).part;
    expect(part.callID).toBe("call_1");
    expect(part.tool).toBe("call_capability");
    expect(part.state.status).toBe("completed");
    expect(part.state.input).toEqual({ id: "zoom_in" });
    expect(part.state.output).toBe("ok");
  });

  it("工具段：未知 status 归一成 pending", () => {
    const hits = createV1Adapter().translate(
      ev("message.part.updated", {
        sessionID: SID,
        part: {
          id: "p2",
          type: "tool",
          sessionID: SID,
          callID: "c",
          tool: "x",
          state: { status: "weird" },
        },
      }),
      CTX,
    );
    const part = (hits[0] as Extract<BrowserEvent, { type: "tool" }>).part;
    expect(part.state.status).toBe("pending");
  });

  it("session.status → status，session.idle → done", () => {
    const adapter = createV1Adapter();
    expect(
      adapter.translate(ev("session.status", { sessionID: SID, status: { type: "running" } }), CTX),
    ).toEqual([{ type: "status", status: "running" }]);
    expect(adapter.translate(ev("session.idle", { sessionID: SID }), CTX)).toEqual([
      { type: "done" },
    ]);
  });

  it("session.error → error，取 data.message", () => {
    const hits = createV1Adapter().translate(
      ev("session.error", { sessionID: SID, error: { data: { message: "模型超时" } } }),
      CTX,
    );
    expect(hits).toEqual([{ type: "error", message: "模型超时" }]);
  });

  it("丢弃其它会话的事件", () => {
    const hits = createV1Adapter().translate(ev("session.idle", { sessionID: "ses_other" }), CTX);
    expect(hits).toEqual([]);
  });

  it("part 映射上限不会无限增长", () => {
    const adapter = createV1Adapter();
    for (let i = 0; i < 5100; i++) {
      adapter.translate(
        ev("message.part.updated", {
          sessionID: SID,
          part: { id: `p${i}`, type: "text", sessionID: SID },
        }),
        CTX,
      );
    }
    expect(adapter.trackedParts()).toBeLessThanOrEqual(5000);
  });

  it("畸形输入不抛错", () => {
    const adapter = createV1Adapter();
    expect(adapter.translate(null, CTX)).toEqual([]);
    expect(adapter.translate({}, CTX)).toEqual([]);
  });
});
