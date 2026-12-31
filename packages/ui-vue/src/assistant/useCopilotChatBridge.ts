/**
 * CopilotKit Vue headless 内盒 → 自研外壳/语音端口的桥接。
 *
 * 单一事实来源：
 * - 线程：CopilotChatConfigurationProvider（CopilotKit config store，startNewThread）；
 * - 消息/运行状态：useAgent（CopilotKit registry 里的 exo agent）；
 * - 工具/审批：agent.messages / useInterrupt（标准 interrupt 协议，resume 由 CopilotKit 发出）。
 * 本文件只做投影与命令转发，不维护第二份聊天状态。
 */
import type { AbstractAgent, Interrupt } from "@ag-ui/client";
import type { Message } from "@ag-ui/core";
import {
  useAgent,
  useCopilotChatConfiguration,
  useCopilotKit,
  useInterrupt,
} from "@copilotkit/vue";
import {
  type ComputedRef,
  computed,
  getCurrentScope,
  onScopeDispose,
  type Ref,
  ref,
  type ShallowRef,
  shallowRef,
  watch,
  watchEffect,
} from "vue";
import {
  createVoiceChatState,
  type VoiceApproval,
  type VoiceApprovalStatus,
  type VoiceChatPort,
  type VoiceChatState,
} from "../voice/port.js";
import { toVoiceApprovals, toVoiceMessages } from "./chat-messages.js";

export interface UseCopilotChatBridgeOptions {
  agentId: string;
}

export interface CopilotChatBridge {
  agent: ShallowRef<AbstractAgent | null>;
  isReady: ShallowRef<boolean>;
  messages: ComputedRef<readonly Message[]>;
  isRunning: ComputedRef<boolean>;
  threadId: ComputedRef<string>;
  approvals: ComputedRef<readonly VoiceApproval[]>;
  isAwaitingApproval: ComputedRef<boolean>;
  error: Ref<string | null>;
  autoApprove: Ref<boolean>;
  send: (text: string) => Promise<void>;
  stop: () => void;
  newThread: () => void;
  setAutoApprove: (enabled: boolean) => void;
  approve: (interruptId: string) => Promise<void>;
  reject: (interruptId: string) => Promise<void>;
  voicePort: VoiceChatPort;
}

function newId(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") return globalThis.crypto.randomUUID();
  return `m-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function errorMessageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function useCopilotChatBridge(options: UseCopilotChatBridgeOptions): CopilotChatBridge {
  const { agent, isReady } = useAgent({ agentId: options.agentId });
  const { copilotkit } = useCopilotKit();
  const config = useCopilotChatConfiguration();
  const interrupt = useInterrupt({});
  const error = ref<string | null>(null);
  const autoApprove = ref(false);
  const staleInterrupts = ref(false);
  const autoAttempted = new Set<string>();
  /** 本批 interrupt 里用户已逐项答复的项：多审批在全部答复前仍保留批次，UI 据此标已决/剩余数量。 */
  const decided = ref<Record<string, VoiceApprovalStatus>>({});

  const threadId = computed(() => config.value?.threadId ?? agent.value?.threadId ?? "");
  const messages = computed<readonly Message[]>(() => agent.value?.messages ?? []);
  const isRunning = computed(() => agent.value?.isRunning === true);
  const rawInterrupts = computed<readonly Interrupt[]>(
    () => interrupt.slotProps.value?.interrupts ?? [],
  );
  const interrupts = computed<readonly Interrupt[]>(() =>
    staleInterrupts.value ? [] : rawInterrupts.value,
  );
  const approvals = computed<readonly VoiceApproval[]>(() =>
    toVoiceApprovals(interrupts.value).map((approval) => {
      const status = decided.value[approval.id];
      return status === undefined ? approval : { ...approval, status };
    }),
  );
  const isAwaitingApproval = computed(() => interrupts.value.length > 0);

  /** latest-wins：放弃旧的待审批 interrupt（本地立即隐藏，旧 run 由 stopAgent/新 run 顶掉）。 */
  const abandonPendingInterrupts = (current: AbstractAgent): void => {
    const pending = [...(current.pendingInterrupts ?? [])];
    const answered = new Set(
      current.messages
        .filter((message) => message.role === "tool")
        .map((message) => message.toolCallId),
    );
    for (const item of pending) {
      if (!item.toolCallId || answered.has(item.toolCallId)) continue;
      answered.add(item.toolCallId);
      // 旧工具调用不会再有服务端结果：补一条中断结果，避免卡片一直停在「执行中」。
      current.addMessage({
        id: newId(),
        role: "tool",
        toolCallId: item.toolCallId,
        content: "ABORTED: 已中断，未执行",
      });
    }
    if (pending.length) current.pendingInterrupts = [];
    if (interrupts.value.length > 0 || rawInterrupts.value.length > 0) staleInterrupts.value = true;
  };

  const resetThreadView = (): void => {
    const current = agent.value;
    if (current) {
      copilotkit.value.stopAgent({ agent: current });
      current.setMessages([]);
      current.setState({});
      current.pendingInterrupts = [];
    }
    error.value = null;
    autoAttempted.clear();
    decided.value = {};
  };

  // CopilotKit 的 useAgent 只在显式 threadId 时才写 agent.threadId；本地新会话的
  // thread 由 config store 拥有，这里把它同步到共享 agent（与 CopilotChat 的 ChatConnection 同义）。
  watch(
    [agent, threadId],
    ([current, nextThread]) => {
      if (current && nextThread !== "" && current.threadId !== nextThread) {
        current.threadId = nextThread;
      }
    },
    { immediate: true },
  );

  watch(threadId, (next, previous) => {
    if (next === previous) return;
    resetThreadView();
    const current = agent.value;
    if (current && next !== "") current.threadId = next;
    staleInterrupts.value = rawInterrupts.value.length > 0;
  });
  watch(rawInterrupts, (next) => {
    if (next.length === 0) staleInterrupts.value = false;
  });
  watch(interrupts, (list) => {
    const ids = new Set(list.map((item) => item.id));
    const kept = Object.entries(decided.value).filter(([id]) => ids.has(id));
    if (kept.length !== Object.keys(decided.value).length) {
      decided.value = Object.fromEntries(kept);
    }
  });

  const markDecided = (interruptId: string, status: VoiceApprovalStatus): void => {
    if (!interrupts.value.some((item) => item.id === interruptId)) return;
    decided.value = { ...decided.value, [interruptId]: status };
  };

  const coreSubscription = copilotkit.value.subscribe({
    onError: (event) => {
      error.value = errorMessageOf(event.error ?? "对话失败");
    },
  });
  if (getCurrentScope()) {
    onScopeDispose(() => {
      coreSubscription.unsubscribe();
    });
  }

  const send = async (text: string): Promise<void> => {
    const content = text.trim();
    if (content === "") return;
    const current = agent.value;
    if (!current || !isReady.value) {
      error.value = "助手尚未就绪，请稍后再试";
      return;
    }
    // latest-wins：等待审批/自动 resume 竞态/执行中收到新指令 → 先中止旧 run 并清掉 agent 上
    // 残留的 pendingInterrupts 与审批快照，再立即提交新话；无条件对齐避免旧 interrupt 卡住 runAgent。
    abandonPendingInterrupts(current);
    if (isRunning.value) copilotkit.value.stopAgent({ agent: current });
    error.value = null;
    current.addMessage({ id: newId(), role: "user", content });
    try {
      await copilotkit.value.runAgent({ agent: current });
    } catch (cause) {
      error.value = errorMessageOf(cause);
    }
  };

  const stop = (): void => {
    const current = agent.value;
    if (!current) return;
    abandonPendingInterrupts(current);
    copilotkit.value.stopAgent({ agent: current });
  };

  const newThread = (): void => {
    error.value = null;
    const activeConfig = config.value;
    if (activeConfig) {
      activeConfig.startNewThread();
      return;
    }
    const current = agent.value;
    if (!current) return;
    resetThreadView();
    current.threadId = newId();
  };

  const setAutoApprove = (enabled: boolean): void => {
    autoApprove.value = enabled;
  };

  const approve = async (interruptId: string): Promise<void> => {
    try {
      await interrupt.resolve({ approved: true }, interruptId);
      markDecided(interruptId, "approved");
    } catch (cause) {
      error.value = errorMessageOf(cause);
    }
  };

  const reject = async (interruptId: string): Promise<void> => {
    try {
      await interrupt.cancel(interruptId);
      markDecided(interruptId, "rejected");
    } catch (cause) {
      error.value = errorMessageOf(cause);
    }
  };

  watch([autoApprove, interrupts], ([enabled, list]) => {
    if (!enabled) return;
    for (const item of list) {
      if (autoAttempted.has(item.id)) continue;
      if (decided.value[item.id] !== undefined) continue;
      autoAttempted.add(item.id);
      void interrupt
        .resolve({ approved: true, auto: true }, item.id)
        .then(() => {
          markDecided(item.id, "approved");
        })
        .catch((cause) => {
          error.value = errorMessageOf(cause);
        });
    }
  });

  const voiceState = shallowRef<VoiceChatState>(createVoiceChatState());
  const buildVoiceState = (): VoiceChatState => ({
    ...createVoiceChatState({ threadId: threadId.value }),
    status: !isReady.value
      ? "reconnecting"
      : isAwaitingApproval.value
        ? "awaiting-approval"
        : isRunning.value
          ? "streaming"
          : error.value !== null
            ? "error"
            : "idle",
    messages: toVoiceMessages(messages.value, isRunning.value),
    approvals: [...approvals.value],
    error: error.value === null ? null : { message: error.value },
    autoApprove: autoApprove.value,
  });
  voiceState.value = buildVoiceState();
  watchEffect(() => {
    voiceState.value = buildVoiceState();
  });

  const stopMotion = (): void | Promise<void> => {
    const hook = (globalThis as { __EXO_STOP_MOTION__?: () => void | Promise<void> })
      .__EXO_STOP_MOTION__;
    return hook?.();
  };

  // 语音端口：与文本壳共享同一个 CopilotKit agent/thread（useAgent + runAgent/stopAgent），
  // 线程切换时由上面的 threadId watch 统一清理 agent 视图与待审批 interrupt。
  const voicePort: VoiceChatPort = {
    state: voiceState,
    threadId,
    isRunning,
    run: send,
    stop,
    stopMotion,
    approve,
    reject,
  };

  return {
    agent,
    isReady,
    messages,
    isRunning,
    threadId,
    approvals,
    isAwaitingApproval,
    error,
    autoApprove,
    send,
    stop,
    newThread,
    setAutoApprove,
    approve,
    reject,
    voicePort,
  };
}
