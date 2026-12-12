import { randomUUID } from "node:crypto";
import type { AguiEvent } from "./types.js";

/** 现有 map-chat-server SSE 的浏览器事件（apps/map-chat-server/src/events.ts:5）。 */
export type LegacyOut =
  | { type: "delta"; messageID: string; delta: string }
  | {
      type: "tool";
      part: {
        callID?: string;
        tool?: string;
        state?: { status?: string; input?: unknown; output?: string; error?: string };
      };
    }
  | { type: "status"; status: string }
  | { type: "done" }
  | { type: "error"; message: string };

export type AdapterContext = { threadId: string; runId: string };

export type LegacyAdapter = (out: LegacyOut, ctx: AdapterContext) => AguiEvent[];

/**
 * Out → AG-UI 的无状态转换器（内部维持流式句柄）。
 * 只映射已有信息，不编造事件：status 帧丢弃，工具结果只在 opencode 给出 output/error 时发。
 */
export function createLegacyAdapter(): LegacyAdapter {
  let openText: string | null = null;
  const startedTools = new Set<string>();
  const finishedTools = new Set<string>();

  const endText = (): AguiEvent[] => {
    if (openText === null) return [];
    const messageId = openText;
    openText = null;
    return [{ type: "TEXT_MESSAGE_END", messageId }];
  };

  return (out, ctx) => {
    switch (out.type) {
      case "delta": {
        const events: AguiEvent[] = [];
        if (openText !== null && openText !== out.messageID) events.push(...endText());
        if (openText === null) {
          openText = out.messageID;
          events.push({ type: "TEXT_MESSAGE_START", messageId: out.messageID, role: "assistant" });
        }
        events.push({ type: "TEXT_MESSAGE_CONTENT", messageId: out.messageID, delta: out.delta });
        return events;
      }
      case "tool": {
        const callID = out.part.callID;
        if (!callID) return [];
        const events: AguiEvent[] = [];
        if (!startedTools.has(callID)) {
          startedTools.add(callID);
          events.push({
            type: "TOOL_CALL_START",
            toolCallId: callID,
            toolCallName: out.part.tool ?? "unknown",
          });
          events.push({
            type: "TOOL_CALL_ARGS",
            toolCallId: callID,
            delta: JSON.stringify(out.part.state?.input ?? {}),
          });
          events.push({ type: "TOOL_CALL_END", toolCallId: callID });
        }
        const status = out.part.state?.status;
        const content = out.part.state?.output ?? out.part.state?.error;
        if ((status === "completed" || status === "error") && !finishedTools.has(callID)) {
          finishedTools.add(callID);
          events.push({
            type: "TOOL_CALL_RESULT",
            messageId: randomUUID(),
            toolCallId: callID,
            content: content ?? (status === "error" ? "工具执行失败" : ""),
            role: "tool",
          });
        }
        return events;
      }
      case "done":
        return [...endText(), { type: "RUN_FINISHED", ...ctx, outcome: { type: "success" } }];
      case "error":
        return [...endText(), { type: "RUN_ERROR", message: out.message, code: "AGENT_ERROR" }];
      case "status":
        return [];
      default:
        return [];
    }
  };
}
