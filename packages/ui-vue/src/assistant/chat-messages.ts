/**
 * 纯展示适配：把 CopilotKit/AG-UI 的 agent.messages、interrupt 投影成壳层视图模型。
 * 不持有状态、不发请求；聊天/线程事实来源始终是 CopilotKit agent/thread。
 */
import type { Interrupt } from "@ag-ui/client";
import type { ActivityMessage, Message, ToolCall } from "@ag-ui/core";
import type { VoiceApproval, VoiceMessage } from "../voice/port.js";

export interface TranscriptMessage {
  kind: "message";
  key: string;
  id: string;
  role: "user" | "assistant";
  content: string;
  streaming: boolean;
}

export interface TranscriptTool {
  kind: "tool";
  key: string;
  id: string;
  name: string;
  summary: string;
  args: string;
  status: "running" | "completed" | "error";
  result?: string;
}

export interface TranscriptActivity {
  kind: "activity";
  key: string;
  activityType: string;
  message: ActivityMessage;
}

export type TranscriptEntry = TranscriptMessage | TranscriptTool | TranscriptActivity;

export interface ApprovalCardView {
  id: string;
  toolCallId?: string;
  operation?: string;
  level: "write" | "destructive";
  message: string;
}

/** 兼容纯文本与多模态 parts 的文本抽取。 */
export function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part !== null && typeof part === "object") {
        const typed = part as { type?: unknown; text?: unknown };
        if (typed.type === "text" && typeof typed.text === "string") return typed.text;
      }
      return "";
    })
    .join("");
}

function toolSummary(name: string, args: string): string {
  try {
    const parsed = JSON.parse(args) as { id?: unknown } | null;
    if (parsed !== null && typeof parsed === "object" && typeof parsed.id === "string") {
      const id = parsed.id.trim();
      if (id !== "") return id;
    }
  } catch {
    // 参数不是完整 JSON：保留工具名兜底
  }
  return name;
}

function toolEntry(
  messageId: string,
  call: Pick<ToolCall, "id"> & { function: { name: string; arguments: string } },
  result: { content: string; error?: string } | undefined,
): TranscriptTool {
  const args = call.function.arguments ?? "";
  const status = result ? (result.error ? "error" : "completed") : "running";
  const output = result
    ? [result.content, result.error].filter((item) => item !== undefined && item !== "").join("\n")
    : undefined;
  return {
    kind: "tool",
    key: `${messageId}:${call.id}`,
    id: call.id,
    name: call.function.name,
    summary: toolSummary(call.function.name, args),
    args,
    status,
    ...(output === undefined || output === "" ? {} : { result: output }),
  };
}

/**
 * 文本气泡与工具卡片的展示序列：
 * - 空 assistant 占位（latest-wins supersede 残留）直接过滤；
 * - 工具结果按 toolCallId 回填到调用卡片，孤立结果也单独成卡；
 * - activity 消息交给渲染器的 activity 注册表（生成式 UI / 降级卡）；
 * - tool/reasoning/system 等非对话消息不单独成气泡。
 */
export function buildTranscript(
  messages: readonly Message[],
  isRunning: boolean,
): TranscriptEntry[] {
  const toolResults = new Map<string, { content: string; error?: string }>();
  const knownCalls = new Set<string>();
  for (const message of messages) {
    if (message.role === "tool") {
      toolResults.set(message.toolCallId, {
        content: messageText(message.content),
        ...(message.error === undefined ? {} : { error: message.error }),
      });
    } else if (message.role === "assistant") {
      for (const call of message.toolCalls ?? []) knownCalls.add(call.id);
    }
  }

  let lastAssistantTextIndex = -1;
  messages.forEach((message, index) => {
    if (message.role === "assistant" && messageText(message.content).trim() !== "") {
      lastAssistantTextIndex = index;
    }
  });

  const entries: TranscriptEntry[] = [];
  messages.forEach((message, index) => {
    if (message.role === "user") {
      const content = messageText(message.content);
      if (content.trim() === "") return;
      entries.push({
        kind: "message",
        key: message.id,
        id: message.id,
        role: "user",
        content,
        streaming: false,
      });
      return;
    }
    if (message.role === "activity") {
      const activity = message as ActivityMessage;
      entries.push({
        kind: "activity",
        key: activity.id,
        activityType: activity.activityType,
        message: activity,
      });
      return;
    }
    if (message.role === "assistant") {
      const content = messageText(message.content);
      if (content.trim() !== "") {
        entries.push({
          kind: "message",
          key: message.id,
          id: message.id,
          role: "assistant",
          content,
          streaming: isRunning && index === lastAssistantTextIndex,
        });
      }
      for (const call of message.toolCalls ?? []) {
        entries.push(toolEntry(message.id, call, toolResults.get(call.id)));
      }
      return;
    }
    if (message.role === "tool" && !knownCalls.has(message.toolCallId)) {
      const content = messageText(message.content);
      entries.push({
        kind: "tool",
        key: `tool:${message.id}`,
        id: message.toolCallId,
        name: "tool",
        summary: message.toolCallId,
        args: "",
        status: message.error ? "error" : "completed",
        result: [content, message.error]
          .filter((item) => item !== undefined && item !== "")
          .join("\n"),
      });
    }
  });
  return entries;
}

/** CopilotKit interrupt → 审批卡视图（与 gateway toInterrupts 的 metadata 口径一致）。 */
export function toApprovalCards(interrupts: readonly Interrupt[]): ApprovalCardView[] {
  return interrupts.map((item) => {
    const metadata =
      item.metadata !== null && typeof item.metadata === "object"
        ? (item.metadata as Record<string, unknown>)
        : {};
    const level = metadata.level === "destructive" ? "destructive" : "write";
    const operation = typeof metadata.operation === "string" ? metadata.operation : undefined;
    const message =
      typeof item.message === "string" && item.message.trim() !== ""
        ? item.message
        : operation
          ? `需要确认：${operation}`
          : "需要人工确认后才会执行";
    return {
      id: item.id,
      ...(item.toolCallId === undefined ? {} : { toolCallId: item.toolCallId }),
      ...(operation === undefined ? {} : { operation }),
      level,
      message,
    };
  });
}

/** 语音端口视图：只取文本气泡，过滤空 assistant 占位。 */
export function toVoiceMessages(messages: readonly Message[], isRunning: boolean): VoiceMessage[] {
  let lastAssistantWithText = -1;
  messages.forEach((message, index) => {
    if (message.role === "assistant" && messageText(message.content).trim() !== "") {
      lastAssistantWithText = index;
    }
  });
  const result: VoiceMessage[] = [];
  messages.forEach((message, index) => {
    if (message.role !== "user" && message.role !== "assistant") return;
    const content = messageText(message.content);
    if (content.trim() === "") return;
    result.push({
      id: message.id,
      role: message.role,
      content,
      status:
        isRunning && index === lastAssistantWithText && message.role === "assistant"
          ? "streaming"
          : "done",
    });
  });
  return result;
}

export function toVoiceApprovals(interrupts: readonly Interrupt[]): VoiceApproval[] {
  return toApprovalCards(interrupts).map((card) => ({
    id: card.id,
    level: card.level,
    message: card.message,
    status: "pending",
    ...(card.toolCallId === undefined ? {} : { toolCallId: card.toolCallId }),
    ...(card.operation === undefined ? {} : { operation: card.operation }),
  }));
}
