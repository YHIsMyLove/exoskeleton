/**
 * 语音 ⇄ 聊天端口：语音编排只依赖这一份最小契约。
 * 实现方是 CopilotKit 侧（useAgent/useCopilotKit runAgent/stopAgent），
 * 语音与文本共享同一个 agent / thread；端口自身不保存第二份聊天状态。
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
  /** 聊天/审批状态投影（只读、派生自 CopilotKit agent）。 */
  state: Readonly<Ref<VoiceChatState>>;
  /** 当前线程 id：切换即变化，语音侧据此停播报/清队列/推进 speechEpoch。 */
  threadId: Readonly<Ref<string>>;
  /** 共享 agent 是否正在运行（语音侧据此判断忙碌/排队）。 */
  isRunning: Readonly<Ref<boolean>>;
  /**
   * 发一条用户文本并驱动同一个 CopilotKit agent/thread。
   * latest-wins：执行中或等待审批时调用会先中止旧 run、放弃旧审批，再提交新话。
   */
  run: (text: string) => Promise<void>;
  /** 停止当前 run 并放弃未决审批（对应 useCopilotKit().stopAgent）。 */
  stop: () => void;
  /** 可选：抢占/打断时停止页面持续运动（如相机/漫游，对应能力 camera_stop）。 */
  stopMotion?: () => void | Promise<void>;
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
