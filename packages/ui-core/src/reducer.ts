/**
 * AG-UI 事件 → ExoChatState 的纯 reducer。
 *
 * 只认协议里对 UI 有意义的字段；未知事件（STEP、STATE_*、ACTIVITY…）原样忽略。
 * 顺序不变量由服务端保证：RUN_STARTED 首帧、RUN_FINISHED/ERROR 唯一收尾；
 * 这里额外做兜底（缺 END 的文本在收尾时补 done），避免 UI 永远显示“正在输入”。
 */
import type { BaseEvent } from "@ag-ui/core";
import { mapRunError } from "./errors.js";
import type {
  ApprovalCard,
  ChatMessage,
  ExoChatState,
  Locale,
  ToolCard,
  ToolStatus,
} from "./types.js";

interface InterruptLike {
  id?: unknown;
  message?: unknown;
  toolCallId?: unknown;
  metadata?: { level?: unknown; operation?: unknown };
}

function finishStreamingMessages(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((message) =>
    message.status === "streaming" ? { ...message, status: "done" } : message,
  );
}

function upsertMessage(
  messages: ChatMessage[],
  id: string,
  now: number,
): { messages: ChatMessage[]; index: number } {
  const index = messages.findIndex((message) => message.id === id);
  if (index >= 0) return { messages, index };
  const created: ChatMessage = {
    id,
    role: "assistant",
    content: "",
    status: "streaming",
    createdAt: now,
  };
  return { messages: [...messages, created], index: messages.length };
}

function appendToolArgs(card: ToolCard, delta: string): ToolCard {
  const args = card.args + delta;
  let argsObject: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(args) as unknown;
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      argsObject = parsed as Record<string, unknown>;
    }
  } catch {
    argsObject = null;
  }
  return { ...card, args, argsObject };
}

function setToolStatus(toolCalls: ToolCard[], id: string, status: ToolStatus): ToolCard[] {
  return toolCalls.map((card) => (card.id === id ? { ...card, status } : card));
}

function approvalOf(interrupt: InterruptLike, fallbackMessage: string): ApprovalCard | null {
  if (typeof interrupt.id !== "string" || interrupt.id === "") return null;
  const metadata = interrupt.metadata ?? {};
  const level = metadata.level === "destructive" ? "destructive" : "write";
  return {
    id: interrupt.id,
    ...(typeof interrupt.toolCallId === "string" ? { toolCallId: interrupt.toolCallId } : {}),
    ...(typeof metadata.operation === "string" ? { operation: metadata.operation } : {}),
    level,
    message: typeof interrupt.message === "string" ? interrupt.message : fallbackMessage,
    status: "pending",
  };
}

/**
 * 单事件归约。now 与 locale 由调用方注入，保证 reducer 可测试、无隐含时钟。
 */
export function reduceEvent(
  state: ExoChatState,
  event: BaseEvent,
  options: { now: number; locale?: Locale },
): ExoChatState {
  const now = options.now;
  const locale = options.locale ?? state.locale;
  const raw = event as unknown as Record<string, unknown>;
  const type = raw.type;

  switch (type) {
    case "RUN_STARTED": {
      return {
        ...state,
        status: "streaming",
        error: null,
        runId: typeof raw.runId === "string" ? raw.runId : state.runId,
        threadId:
          typeof raw.threadId === "string" && raw.threadId !== "" ? raw.threadId : state.threadId,
      };
    }

    case "TEXT_MESSAGE_START": {
      const messageId = raw.messageId;
      if (typeof messageId !== "string") return state;
      const { messages } = upsertMessage(state.messages, messageId, now);
      return { ...state, messages };
    }

    case "TEXT_MESSAGE_CONTENT": {
      const messageId = raw.messageId;
      const delta = raw.delta;
      if (typeof messageId !== "string" || typeof delta !== "string") return state;
      const { messages, index } = upsertMessage(state.messages, messageId, now);
      const current = messages[index] as ChatMessage;
      const next = [...messages];
      next[index] = { ...current, content: current.content + delta, status: "streaming" };
      return { ...state, messages: next };
    }

    case "TEXT_MESSAGE_END": {
      const messageId = raw.messageId;
      if (typeof messageId !== "string") return state;
      return {
        ...state,
        messages: state.messages.map((message) =>
          message.id === messageId ? { ...message, status: "done" } : message,
        ),
      };
    }

    case "TOOL_CALL_START": {
      const id = raw.toolCallId;
      if (typeof id !== "string") return state;
      if (state.toolCalls.some((card) => card.id === id)) return state;
      const card: ToolCard = {
        id,
        name: typeof raw.toolCallName === "string" ? raw.toolCallName : "tool",
        args: "",
        argsObject: null,
        status: "running",
      };
      return { ...state, toolCalls: [...state.toolCalls, card] };
    }

    case "TOOL_CALL_ARGS": {
      const id = raw.toolCallId;
      const delta = raw.delta;
      if (typeof id !== "string" || typeof delta !== "string") return state;
      return {
        ...state,
        toolCalls: state.toolCalls.map((card) =>
          card.id === id ? appendToolArgs(card, delta) : card,
        ),
      };
    }

    case "TOOL_CALL_END": {
      const id = raw.toolCallId;
      if (typeof id !== "string") return state;
      return { ...state, toolCalls: setToolStatus(state.toolCalls, id, "completed") };
    }

    case "TOOL_CALL_RESULT": {
      const id = raw.toolCallId;
      if (typeof id !== "string") return state;
      const content = typeof raw.content === "string" ? raw.content : "";
      const exists = state.toolCalls.some((card) => card.id === id);
      const toolCalls = exists
        ? state.toolCalls.map((card) =>
            card.id === id ? { ...card, result: content, status: "completed" as const } : card,
          )
        : [
            ...state.toolCalls,
            {
              id,
              name: "tool",
              args: "",
              argsObject: null,
              status: "completed" as const,
              result: content,
            },
          ];
      return { ...state, toolCalls };
    }

    case "RUN_FINISHED": {
      const outcome = (raw.outcome ?? { type: "success" }) as {
        type?: string;
        interrupts?: InterruptLike[];
      };
      const messages = finishStreamingMessages(state.messages);
      if (outcome.type === "interrupt") {
        const existing = new Set(state.approvals.map((approval) => approval.id));
        const added = (outcome.interrupts ?? [])
          .map((interrupt) => approvalOf(interrupt, ""))
          .filter((approval): approval is ApprovalCard => approval !== null)
          .filter((approval) => !existing.has(approval.id));
        return {
          ...state,
          messages,
          approvals: [...state.approvals, ...added],
          status: "awaiting-approval",
        };
      }
      return {
        ...state,
        messages,
        toolCalls: state.toolCalls.map((card) =>
          card.status === "running" ? { ...card, status: "completed" as const } : card,
        ),
        status: "idle",
      };
    }

    case "RUN_ERROR": {
      const message = typeof raw.message === "string" ? raw.message : "run failed";
      const code = typeof raw.code === "string" ? raw.code : undefined;
      return {
        ...state,
        messages: finishStreamingMessages(state.messages),
        status: "error",
        error: mapRunError(code, message, locale),
      };
    }

    default:
      return state;
  }
}
