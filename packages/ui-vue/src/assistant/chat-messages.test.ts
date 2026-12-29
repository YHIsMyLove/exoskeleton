import type { Message } from "@ag-ui/core";
import { describe, expect, it } from "vitest";
import { buildTranscript, toApprovalCards, toVoiceMessages } from "./chat-messages.js";

const message = (value: Record<string, unknown>): Message => value as unknown as Message;

describe("chat-messages 展示投影", () => {
  it("过滤空 assistant 占位，并把工具结果回填到调用卡片", () => {
    const entries = buildTranscript(
      [
        message({ id: "u1", role: "user", content: "放大" }),
        message({ id: "a-empty", role: "assistant", content: "" }),
        message({
          id: "a1",
          role: "assistant",
          content: "已放大",
          toolCalls: [
            {
              id: "c1",
              type: "function",
              function: { name: "call_capability", arguments: '{"id":"zoom_in"}' },
            },
          ],
        }),
        message({ id: "t1", role: "tool", toolCallId: "c1", content: "ok: zoom_in" }),
      ],
      false,
    );
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "message", "tool"]);
    expect(entries[0]).toMatchObject({ role: "user", content: "放大" });
    expect(entries[2]).toMatchObject({
      id: "c1",
      summary: "zoom_in",
      status: "completed",
      result: "ok: zoom_in",
    });
  });

  it("流式时只把最后一条有文本的 assistant 标为 streaming", () => {
    const entries = buildTranscript(
      [
        message({ id: "u1", role: "user", content: "hi" }),
        message({ id: "a1", role: "assistant", content: "第一段" }),
        message({ id: "a2", role: "assistant", content: "第二段" }),
      ],
      true,
    );
    expect(entries.flatMap((entry) => (entry.kind === "message" ? [entry.streaming] : []))).toEqual(
      [false, false, true],
    );
  });

  it("activity 消息投影为 activity 条目（含未知 activityType），不丢原始内容", () => {
    const entries = buildTranscript(
      [
        message({ id: "u1", role: "user", content: "画个图" }),
        message({
          id: "act-1",
          role: "activity",
          activityType: "standard-ui",
          content: { surfaceId: "s1" },
        }),
        message({
          id: "act-2",
          role: "activity",
          activityType: "mystery",
          content: { ok: true },
        }),
      ],
      false,
    );
    expect(entries.map((entry) => entry.kind)).toEqual(["message", "activity", "activity"]);
    expect(entries[1]).toMatchObject({
      kind: "activity",
      key: "act-1",
      activityType: "standard-ui",
      message: { id: "act-1", content: { surfaceId: "s1" } },
    });
    expect(entries[2]).toMatchObject({ activityType: "mystery", message: { id: "act-2" } });
  });

  it("interrupt metadata 映射审批卡（缺省 write）", () => {
    const cards = toApprovalCards([
      {
        id: "tok-1",
        reason: "tool_approval",
        message: "需要确认：layer.add",
        toolCallId: "c1",
        metadata: { operation: "layer.add", level: "destructive" },
      },
      { id: "tok-2", reason: "tool_approval" },
    ]);
    expect(cards[0]).toMatchObject({
      id: "tok-1",
      operation: "layer.add",
      level: "destructive",
      message: "需要确认：layer.add",
    });
    expect(cards[1]).toMatchObject({
      id: "tok-2",
      level: "write",
      message: "需要人工确认后才会执行",
    });
  });

  it("语音视图只保留非空文本消息", () => {
    const messages = toVoiceMessages(
      [
        message({ id: "u1", role: "user", content: "说一句" }),
        message({ id: "a-empty", role: "assistant", content: "" }),
        message({ id: "a1", role: "assistant", content: "回复" }),
      ],
      true,
    );
    expect(messages).toEqual([
      { id: "u1", role: "user", content: "说一句", status: "done" },
      { id: "a1", role: "assistant", content: "回复", status: "streaming" },
    ]);
  });
});
