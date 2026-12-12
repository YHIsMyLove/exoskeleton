import { describe, expect, it } from "vitest";
import type { AdapterContext, BrowserEvent } from "../types.js";
import { createV2Adapter } from "./opencode-v2.js";

/**
 * 样本全部来自 2026-12-06 真机抓包（opencode 2.4.5 `GET /api/event`），
 * 只裁掉与断言无关的字段。改 adapter 时这些样本是回归基线。
 */

const SID = "ses_dbb9439f7ffeCyz0pH6KoCMUgj";
const MID = "msg_2446ea921001gcUQ3Jjz3WGC0z";
const CTX: AdapterContext = { sessionID: SID, toolTitles: { read: "读取文件" } };

const ev = (type: string, data: Record<string, unknown>) => ({
  id: "evt_1",
  created: 1796444437360,
  type,
  data,
  durable: { aggregateID: SID, seq: 1, version: 1 },
});

describe("opencode-v2 adapter", () => {
  it("正文增量翻译成 delta", () => {
    const hits = createV2Adapter().translate(
      ev("session.text.delta", {
        sessionID: SID,
        assistantMessageID: MID,
        ordinal: 0,
        delta: "好",
      }),
      CTX,
    );
    expect(hits).toEqual([{ type: "delta", messageID: MID, delta: "好" }]);
  });

  it("思考增量翻译成 reasoning，不混进 delta（v1 那个坑在 v2 天然不存在）", () => {
    const hits = createV2Adapter().translate(
      ev("session.reasoning.delta", {
        sessionID: SID,
        assistantMessageID: MID,
        ordinal: 0,
        delta: "thinking",
      }),
      CTX,
    );
    expect(hits).toEqual([{ type: "reasoning", messageID: MID, delta: "thinking" }]);
  });

  it("丢弃其它会话的事件", () => {
    const hits = createV2Adapter().translate(
      ev("session.text.delta", { sessionID: "ses_other", assistantMessageID: MID, delta: "x" }),
      CTX,
    );
    expect(hits).toEqual([]);
  });

  it("丢弃无 sessionID 的全局事件", () => {
    const hits = createV2Adapter().translate({ id: "evt", type: "project.updated", data: {} }, CTX);
    expect(hits).toEqual([]);
  });

  it("工具：input.started → running，并带上展示标题", () => {
    const adapter = createV2Adapter();
    const hits = adapter.translate(
      ev("session.tool.input.started", {
        sessionID: SID,
        assistantMessageID: MID,
        id: "call_915",
        name: "read",
      }),
      CTX,
    );
    expect(hits).toHaveLength(1);
    const part = (hits[0] as Extract<BrowserEvent, { type: "tool" }>).part;
    expect(part.callID).toBe("call_915");
    expect(part.tool).toBe("read");
    expect(part.state.status).toBe("running");
    expect(part.state.title).toBe("读取文件");
  });

  it("工具：called 带 input，同名 callID 归并", () => {
    const adapter = createV2Adapter();
    adapter.translate(
      ev("session.tool.input.started", {
        sessionID: SID,
        assistantMessageID: MID,
        id: "c1",
        name: "read",
      }),
      CTX,
    );
    const hits = adapter.translate(
      ev("session.tool.called", {
        sessionID: SID,
        assistantMessageID: MID,
        id: "c1",
        input: { path: "a.txt" },
      }),
      CTX,
    );
    const part = (hits[0] as Extract<BrowserEvent, { type: "tool" }>).part;
    expect(part.tool).toBe("read");
    expect(part.state.input).toEqual({ path: "a.txt" });
  });

  it("工具：input.ended 的 JSON 文本能解析成 input", () => {
    const adapter = createV2Adapter();
    adapter.translate(
      ev("session.tool.input.started", { sessionID: SID, id: "c1", name: "read" }),
      CTX,
    );
    const hits = adapter.translate(
      ev("session.tool.input.ended", { sessionID: SID, id: "c1", text: '{"path":"b.txt"}' }),
      CTX,
    );
    const part = (hits[0] as Extract<BrowserEvent, { type: "tool" }>).part;
    expect(part.state.input).toEqual({ path: "b.txt" });
  });

  it("工具：input.ended 的非法 JSON 不抛错、不写入 input", () => {
    const adapter = createV2Adapter();
    adapter.translate(
      ev("session.tool.input.started", { sessionID: SID, id: "c1", name: "read" }),
      CTX,
    );
    const hits = adapter.translate(
      ev("session.tool.input.ended", { sessionID: SID, id: "c1", text: "{broken" }),
      CTX,
    );
    const part = (hits[0] as Extract<BrowserEvent, { type: "tool" }>).part;
    expect(part.state.input).toBeUndefined();
  });

  it("工具：success → completed，content 数组压成文本", () => {
    const adapter = createV2Adapter();
    adapter.translate(
      ev("session.tool.input.started", { sessionID: SID, id: "c1", name: "read" }),
      CTX,
    );
    const hits = adapter.translate(
      ev("session.tool.success", {
        sessionID: SID,
        id: "c1",
        content: [
          { type: "text", text: "第一行" },
          { type: "text", text: "第二行" },
        ],
      }),
      CTX,
    );
    const part = (hits[0] as Extract<BrowserEvent, { type: "tool" }>).part;
    expect(part.state.status).toBe("completed");
    expect(part.state.output).toBe("第一行\n第二行");
  });

  it("工具：failed → error，取出 error.message", () => {
    const adapter = createV2Adapter();
    const hits = adapter.translate(
      ev("session.tool.failed", {
        sessionID: SID,
        id: "c9",
        error: { message: "权限不足" },
        executed: false,
      }),
      CTX,
    );
    const part = (hits[0] as Extract<BrowserEvent, { type: "tool" }>).part;
    expect(part.state.status).toBe("error");
    expect(part.state.error).toBe("权限不足");
  });

  it("结束信号：execution.succeeded / failed 都发 done", () => {
    for (const type of ["session.execution.succeeded", "session.execution.failed"]) {
      const hits = createV2Adapter().translate(ev(type, { sessionID: SID }), CTX);
      expect(hits).toEqual([{ type: "done" }]);
    }
  });

  it("中断：先报错再 done，不能静默当成功", () => {
    const hits = createV2Adapter().translate(
      ev("session.execution.interrupted", { sessionID: SID }),
      CTX,
    );
    expect(hits.map((h) => h.type)).toEqual(["error", "done"]);
  });

  it("未识别事件返回空数组而不是抛错", () => {
    const hits = createV2Adapter().translate(ev("session.usage.updated", { sessionID: SID }), CTX);
    expect(hits).toEqual([]);
  });

  it("畸形输入不抛错", () => {
    const adapter = createV2Adapter();
    expect(adapter.translate(null, CTX)).toEqual([]);
    expect(adapter.translate(undefined, CTX)).toEqual([]);
    expect(adapter.translate({ type: "session.text.delta" }, CTX)).toEqual([]);
  });
});
