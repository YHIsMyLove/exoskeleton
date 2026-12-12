/**
 * M4：BrowserEvent → AG-UI 纯翻译器单测（无 IO）。
 * 重点锁顺序不变量与审批中断：文本/工具严格嵌套、NEEDS_CONFIRM 不发 RESULT。
 */
import type { BaseEvent } from "@ag-ui/core";
import type { ToolPart } from "@exoskeleton/agent-server";
import { describe, expect, it } from "vitest";
import { createAguiTranslator, extractNeedsConfirm, toInterrupts } from "./events.js";

const delta = (
  messageID: string,
  text: string,
): { type: "delta"; messageID: string; delta: string } => ({
  type: "delta",
  messageID,
  delta: text,
});

const tool = (
  callID: string,
  state: ToolPart["state"],
  toolName = "call_capability",
): { type: "tool"; part: ToolPart } => ({
  type: "tool",
  part: { callID, tool: toolName, state },
});

const types = (events: BaseEvent[]): string[] => events.map((event) => event.type);

describe("AG-UI 翻译器", () => {
  it("文本与工具严格嵌套：工具开始前补 TEXT_MESSAGE_END", () => {
    const translator = createAguiTranslator();
    expect(types(translator.feed(delta("m1", "正在")))).toEqual([
      "TEXT_MESSAGE_START",
      "TEXT_MESSAGE_CONTENT",
    ]);
    expect(types(translator.feed(delta("m1", "定位")))).toEqual(["TEXT_MESSAGE_CONTENT"]);
    expect(
      types(translator.feed(tool("c1", { status: "running", input: { id: "zoom_in" } }))),
    ).toEqual(["TEXT_MESSAGE_END", "TOOL_CALL_START", "TOOL_CALL_ARGS"]);
  });

  it("参数首次出现时发一次完整快照，完成后补 END + RESULT", () => {
    const translator = createAguiTranslator();
    const started = translator.feed(tool("c1", { status: "running", input: { id: "zoom_in" } }));
    expect(types(started)).toEqual(["TOOL_CALL_START", "TOOL_CALL_ARGS"]);
    expect((started[1] as { delta?: string }).delta).toBe('{"id":"zoom_in"}');

    // 全量快照不是前缀关系，后续变化不再追加 ARGS（追加会拼出坏 JSON）
    const second = translator.feed(
      tool("c1", { status: "running", input: { id: "zoom_in", params: { delta: 2 } } }),
    );
    expect(second).toEqual([]);

    const done = translator.feed(
      tool("c1", {
        status: "completed",
        input: { id: "zoom_in", params: { delta: 2 } },
        output: "ok: zoom_in",
      }),
    );
    expect(types(done)).toEqual(["TOOL_CALL_END", "TOOL_CALL_RESULT"]);
    expect((done[1] as { messageId?: string }).messageId).toBe("tool-result-c1");
  });

  it("NEEDS_CONFIRM：只中断不执行，params 只留能力参数", () => {
    const translator = createAguiTranslator();
    const payload = {
      code: "NEEDS_CONFIRM",
      level: "write",
      name: "放大",
      id: "zoom_in",
      paramsHash: "hash",
      confirmToken: "token-1",
      expiresAt: Date.now() + 8000,
    };
    const events = translator.feed(
      tool("c1", {
        status: "completed",
        input: { id: "zoom_in", params: { delta: 2 } },
        output: JSON.stringify(payload),
      }),
    );
    expect(types(events)).toEqual(["TOOL_CALL_START", "TOOL_CALL_ARGS", "TOOL_CALL_END"]);
    expect(types(events)).not.toContain("TOOL_CALL_RESULT");

    const closing = translator.finish();
    expect(closing.interrupts).toEqual([
      {
        token: "token-1",
        toolCallId: "c1",
        operation: "zoom_in",
        level: "write",
        params: { delta: 2 },
        message: "需要确认：放大",
      },
    ]);
    expect(toInterrupts(closing.interrupts)).toEqual([
      {
        id: "token-1",
        reason: "tool_approval",
        message: "需要确认：放大",
        toolCallId: "c1",
        metadata: { operation: "zoom_in", level: "write" },
      },
    ]);
  });

  it("finish 会关闭未收尾的文本气泡", () => {
    const translator = createAguiTranslator();
    translator.feed(delta("m1", "半句"));
    expect(types(translator.finish().events)).toEqual(["TEXT_MESSAGE_END"]);
    expect(types(translator.finish().events)).toEqual([]);
  });
});

describe("extractNeedsConfirm", () => {
  it("容忍 JSON 前的错误前缀", () => {
    const text =
      'NEEDS_CONFIRM: 需要用户确认后才能执行。{"code":"NEEDS_CONFIRM","confirmToken":"t","id":"zoom_in"}';
    expect(extractNeedsConfirm(text)).toEqual({ confirmToken: "t", id: "zoom_in" });
  });

  it("非 NEEDS_CONFIRM、坏 JSON、缺 token 都返回 undefined", () => {
    expect(extractNeedsConfirm("ok: zoom_in")).toBeUndefined();
    expect(extractNeedsConfirm("{bad json")).toBeUndefined();
    expect(extractNeedsConfirm('{"code":"NEEDS_CONFIRM"}')).toBeUndefined();
    expect(extractNeedsConfirm(undefined)).toBeUndefined();
  });
});
