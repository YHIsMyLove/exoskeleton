/**
 * 语音 ⇄ 聊天端口：语音编排只依赖这一份最小契约。
 * 正式端口迁移（VoiceChatPort 语义与 CopilotKit agent/thread 对齐）由语音卡负责，
 * 这里先提供 useVoiceLoop/ExoVoiceBar 所需的最小形状，避免语音直接耦合聊天壳。
 */
import type { Ref } from "vue";

export type VoiceRunStatus = "idle" | "streaming" | "reconnecting" | "awaiting-approval" | "error";

export type VoiceApprovalStatus = "pending" | "approved" | "rejected";

export interface VoiceApproval {
  /** interrupt id，同时是服务端确认 token。 */
  id: string;
  toolCallId?: string;
  operation?: string;
  /** 服务端 interrupt metadata 透出；缺省按 write 处理。 */
  level: "write" | "destructive";
  message: string;
  status: VoiceApprovalStatus;
}

export interface VoiceMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: "streaming" | "done";
}

export interface VoiceChatState {
  threadId: string;
  status: VoiceRunStatus;
  messages: VoiceMessage[];
  approvals: VoiceApproval[];
  error: { message: string } | null;
  autoApprove: boolean;
}

export interface VoiceChatPort {
  state: Ref<VoiceChatState>;
  send: (text: string) => Promise<void>;
  abort: () => void;
  approve: (interruptId: string) => Promise<void>;
  reject: (interruptId: string) => Promise<void>;
}

export function createVoiceChatState(init: { threadId?: string } = {}): VoiceChatState {
  return {
    threadId: init.threadId ?? "",
    status: "idle",
    messages: [],
    approvals: [],
    error: null,
    autoApprove: false,
  };
}
