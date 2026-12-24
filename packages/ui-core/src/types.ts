/**
 * ui-core 的公共状态模型：只描述 UI 需要的事实，不依赖任何框架。
 *
 * 消息（气泡）与工具卡片、审批卡片分开存：
 * - 文本按 messageId 增量归并；
 * - 工具按 toolCallId 归并，参数是 AG-UI 的 JSON 增量拼接结果；
 * - 审批来自 RUN_FINISHED(outcome=interrupt)，resume 时按 interrupt id 回填状态。
 */

export type Locale = "zh-CN" | "en";

export type RunStatus = "idle" | "streaming" | "reconnecting" | "awaiting-approval" | "error";

export type MessageStatus = "streaming" | "done";

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: MessageStatus;
  createdAt: number;
}

export type ToolStatus = "running" | "completed" | "error";

export interface ToolCard {
  /** AG-UI toolCallId。 */
  id: string;
  name: string;
  /** 原始 JSON 增量拼接后的字符串；解析失败时保留原文供排障。 */
  args: string;
  /** args 能解析成对象时的结果；用于展示 id/params。 */
  argsObject: Record<string, unknown> | null;
  status: ToolStatus;
  result?: string;
}

export type ApprovalStatus = "pending" | "approved" | "rejected";

export interface ApprovalCard {
  /** interrupt id，同时是服务端确认 token。 */
  id: string;
  toolCallId?: string;
  operation?: string;
  /** 服务端 interrupt metadata 透出；缺省按 write 处理。 */
  level: "write" | "destructive";
  message: string;
  status: ApprovalStatus;
}

export type ErrorCode =
  | "AGUI_DISABLED"
  | "SERVER_NOT_READY"
  | "AUTH"
  | "RATE_LIMITED"
  | "TIMEOUT"
  | "NETWORK"
  | "SERVER_ERROR"
  | "RUN_ERROR"
  | "STREAM_INCOMPLETE"
  | "UNKNOWN";

export interface ChatError {
  code: ErrorCode;
  /** 已本地化的用户可读文案。 */
  message: string;
  /** 原始错误文本，仅用于调试展示，不参与本地化。 */
  detail?: string;
}

export interface ExoChatState {
  threadId: string;
  locale: Locale;
  status: RunStatus;
  messages: ChatMessage[];
  toolCalls: ToolCard[];
  approvals: ApprovalCard[];
  error: ChatError | null;
  /** 最近一次发给模型的用户原话，重试用。 */
  lastUserText: string | null;
  runId: string | null;
  /** UI「跳过确认」模式：写操作由宿主播主跳过人工确认；默认关闭。 */
  autoApprove: boolean;
}

export interface ExoChatInit {
  threadId: string;
  locale?: Locale;
}

export function createInitialState(init: ExoChatInit): ExoChatState {
  return {
    threadId: init.threadId,
    locale: init.locale ?? "zh-CN",
    status: "idle",
    messages: [],
    toolCalls: [],
    approvals: [],
    error: null,
    lastUserText: null,
    runId: null,
    autoApprove: false,
  };
}

/** 是否有未处理的审批；UI 用它禁用输入框。 */
export function hasPendingApproval(state: ExoChatState): boolean {
  return state.approvals.some((approval) => approval.status === "pending");
}
