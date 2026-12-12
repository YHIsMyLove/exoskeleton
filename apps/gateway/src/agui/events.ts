/**
 * M4：旧 SSE 的 BrowserEvent → AG-UI 1.0 事件（纯状态机，无 IO）。
 *
 * 顺序不变量：
 * - 文本严格嵌套：START → CONTENT* → END；切工具/收尾必须补 END
 * - 工具严格嵌套：START → ARGS* → END →（同 run 或 resume run）RESULT
 * - 需要审批的工具不发 RESULT，改由调用方以 RUN_FINISHED(outcome=interrupt) 收尾
 */
import type { BaseEvent, Interrupt } from "@ag-ui/core";
import type { BrowserEvent, ToolPart } from "@exoskeleton/agent-server";

/** 审批中断携带的上下文：resume 时用它兑换 token，不信任客户端传来的参数。 */
export interface PendingApproval {
  token: string;
  toolCallId: string;
  operation: string;
  level: "write" | "destructive";
  params: Record<string, unknown>;
  receipt?: string;
  message: string;
}

interface ToolCallState {
  started: boolean;
  ended: boolean;
  finished: boolean;
  /** ARGS 只发一次完整快照：旧 SSE 给的是全量对象，无法保证前后是前缀关系。 */
  argsSent: boolean;
}

export interface AguiTranslator {
  /** 喂一条 BrowserEvent，返回应立即下发的事件。 */
  feed(event: BrowserEvent): BaseEvent[];
  /** 本轮收尾：补齐未关闭的文本消息，返回中断列表。 */
  finish(): { events: BaseEvent[]; interrupts: PendingApproval[] };
}

const TOOL_APPROVAL_REASON = "tool_approval";
const MAX_TEXT_MESSAGE_ID = 200;

/** NEEDS_CONFIRM 的 JSON 可能被包在错误前缀里：抓第一个 { 到最后一个 } 再解析。 */
export function extractNeedsConfirm(
  text: string | undefined,
):
  | { confirmToken: string; id?: string; name?: string; level?: string; receipt?: string }
  | undefined {
  if (!text?.includes("NEEDS_CONFIRM")) return undefined;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return undefined;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
    if (parsed.code !== "NEEDS_CONFIRM") return undefined;
    if (typeof parsed.confirmToken !== "string") return undefined;
    return {
      confirmToken: parsed.confirmToken,
      ...(typeof parsed.id === "string" ? { id: parsed.id } : {}),
      ...(typeof parsed.name === "string" ? { name: parsed.name } : {}),
      ...(typeof parsed.level === "string" ? { level: parsed.level } : {}),
      ...(typeof parsed.receipt === "string" ? { receipt: parsed.receipt } : {}),
    };
  } catch {
    return undefined;
  }
}

/** 工具参数里的能力参数：runConfirmed 要求与签发 token 时的 paramsHash 一致。 */
function capabilityParams(input: unknown): Record<string, unknown> {
  const params = (input as { params?: unknown } | undefined)?.params;
  return typeof params === "object" && params !== null && !Array.isArray(params)
    ? (params as Record<string, unknown>)
    : {};
}

export function createAguiTranslator(): AguiTranslator {
  let textMessageId: string | undefined;
  const toolCalls = new Map<string, ToolCallState>();
  const interrupts: PendingApproval[] = [];

  const closeText = (): BaseEvent[] => {
    if (textMessageId === undefined) return [];
    const event = { type: "TEXT_MESSAGE_END", messageId: textMessageId } as BaseEvent;
    textMessageId = undefined;
    return [event];
  };

  function toolEvents(part: ToolPart): BaseEvent[] {
    // 工具出现即结束当前文本气泡，保证事件严格嵌套
    const out: BaseEvent[] = closeText();
    const state = toolCalls.get(part.callID) ?? {
      started: false,
      ended: false,
      finished: false,
      argsSent: false,
    };
    toolCalls.set(part.callID, state);
    if (state.finished) return out;

    if (!state.started) {
      state.started = true;
      out.push({
        type: "TOOL_CALL_START",
        toolCallId: part.callID,
        toolCallName: part.tool,
      } as BaseEvent);
    }

    const input = part.state.input ?? {};
    const status = part.state.status;
    const terminal = status === "completed" || status === "error";
    // 旧 SSE 给的是全量快照，不能安全做前缀差量；只在参数首次出现（或收尾兜底）时发一次完整 ARGS
    if (!state.ended && !state.argsSent && (Object.keys(input).length > 0 || terminal)) {
      out.push({
        type: "TOOL_CALL_ARGS",
        toolCallId: part.callID,
        delta: JSON.stringify(input),
      } as BaseEvent);
      state.argsSent = true;
    }

    if (!terminal) return out;

    if (!state.ended) {
      state.ended = true;
      out.push({ type: "TOOL_CALL_END", toolCallId: part.callID } as BaseEvent);
    }

    const output = part.state.output ?? part.state.error;
    const approval = extractNeedsConfirm(output);
    if (approval) {
      // 审批中断：不发 RESULT，等用户批准后在 resume run 里补
      const level = approval.level === "destructive" ? "destructive" : "write";
      const message = approval.receipt ?? `需要确认：${approval.name ?? approval.id ?? part.tool}`;
      interrupts.push({
        token: approval.confirmToken,
        toolCallId: part.callID,
        operation: approval.id ?? part.tool,
        level,
        params: capabilityParams(input),
        ...(approval.receipt === undefined ? {} : { receipt: approval.receipt }),
        message,
      });
      state.finished = true;
      return out;
    }

    out.push({
      type: "TOOL_CALL_RESULT",
      messageId: `tool-result-${part.callID}`,
      toolCallId: part.callID,
      content: output ?? "",
      role: "tool",
    } as BaseEvent);
    state.finished = true;
    return out;
  }

  return {
    feed(event) {
      switch (event.type) {
        case "delta": {
          const messageId = event.messageID.slice(0, MAX_TEXT_MESSAGE_ID);
          const out: BaseEvent[] = [];
          if (textMessageId !== messageId) {
            out.push(...closeText());
            textMessageId = messageId;
            out.push({
              type: "TEXT_MESSAGE_START",
              messageId,
              role: "assistant",
            } as BaseEvent);
          }
          out.push({
            type: "TEXT_MESSAGE_CONTENT",
            messageId,
            delta: event.delta,
          } as BaseEvent);
          return out;
        }
        case "tool":
          return toolEvents(event.part);
        case "reasoning":
        case "status":
          return [];
        case "done":
          return closeText();
        case "error":
          return closeText();
      }
    },
    finish() {
      return { events: closeText(), interrupts: [...interrupts] };
    },
  };
}

/** 把中断列表转成 AG-UI 的 Interrupt 形状。 */
export function toInterrupts(pending: PendingApproval[]): Interrupt[] {
  return pending.map((item) => ({
    id: item.token,
    reason: TOOL_APPROVAL_REASON,
    message: item.message,
    toolCallId: item.toolCallId,
    // UI 卡片要显示操作名与风险级别；token 之外的上下文只读透出
    metadata: { operation: item.operation, level: item.level },
  }));
}
