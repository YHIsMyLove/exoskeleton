import type { BaseEvent } from "@ag-ui/core";
import { describe, expect, it } from "vitest";
import { reduceEvent } from "./reducer.js";
import { createInitialState, type ExoChatState } from "./types.js";

const event = (value: Record<string, unknown>): BaseEvent => value as unknown as BaseEvent;
const initial = (): ExoChatState => createInitialState({ threadId: "thread-1" });
const reduce = (state: ExoChatState, value: Record<string, unknown>): ExoChatState =>
  reduceEvent(state, event(value), { now: 1 });

describe("AG-UI reducer", () => {
  it("文本增量归并，RUN_FINISHED 收尾为 done + idle", () => {
    let state = reduce(initial(), {
      type: "RUN_STARTED",
      threadId: "thread-1",
      runId: "run-1",
    });
    expect(state.status).toBe("streaming");
    state = reduce(state, { type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" });
    state = reduce(state, { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "正在" });
    state = reduce(state, { type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: "放大" });
    expect(state.messages[0]).toMatchObject({ id: "m1", content: "正在放大", status: "streaming" });

    state = reduce(state, {
      type: "RUN_FINISHED",
      threadId: "thread-1",
      runId: "run-1",
      outcome: { type: "success" },
    });
    expect(state.status).toBe("idle");
    expect(state.messages[0]?.status).toBe("done");
  });

  it("工具卡片按 toolCallId 归并，ARGS 增量拼成合法 JSON", () => {
    let state = reduce(initial(), {
      type: "TOOL_CALL_START",
      toolCallId: "c1",
      toolCallName: "call_capability",
    });
    state = reduce(state, { type: "TOOL_CALL_ARGS", toolCallId: "c1", delta: '{"id":"zoom' });
    state = reduce(state, {
      type: "TOOL_CALL_ARGS",
      toolCallId: "c1",
      delta: '_in","params":{"delta":2}}',
    });
    expect(state.toolCalls[0]?.argsObject).toEqual({ id: "zoom_in", params: { delta: 2 } });
    expect(state.toolCalls[0]?.status).toBe("running");

    state = reduce(state, { type: "TOOL_CALL_END", toolCallId: "c1" });
    state = reduce(state, {
      type: "TOOL_CALL_RESULT",
      messageId: "tool-result-c1",
      toolCallId: "c1",
      content: "ok: zoom_in",
    });
    expect(state.toolCalls[0]).toMatchObject({ status: "completed", result: "ok: zoom_in" });
  });

  it("interrupt 生成审批卡片，metadata 决定 write/destructive", () => {
    const state = reduce(initial(), {
      type: "RUN_FINISHED",
      threadId: "thread-1",
      runId: "run-1",
      outcome: {
        type: "interrupt",
        interrupts: [
          {
            id: "token-1",
            reason: "tool_approval",
            message: "需要确认：删除图层",
            toolCallId: "c1",
            metadata: { operation: "remove_layer", level: "destructive" },
          },
        ],
      },
    });
    expect(state.status).toBe("awaiting-approval");
    expect(state.approvals).toEqual([
      {
        id: "token-1",
        toolCallId: "c1",
        operation: "remove_layer",
        level: "destructive",
        message: "需要确认：删除图层",
        status: "pending",
      },
    ]);
  });

  it("RUN_ERROR 用本地化错误收尾", () => {
    const state = reduce(initial(), {
      type: "RUN_ERROR",
      message: "run 超时",
      code: "AGUI_TIMEOUT",
    });
    expect(state.status).toBe("error");
    expect(state.error?.code).toBe("TIMEOUT");
    expect(state.error?.detail).toBe("run 超时");
  });

  it("未知事件不改状态", () => {
    const state = initial();
    expect(reduce(state, { type: "STEP_STARTED", stepName: "x" })).toBe(state);
  });
});
