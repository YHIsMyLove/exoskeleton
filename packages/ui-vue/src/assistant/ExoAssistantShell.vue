<script setup lang="ts">
/**
 * 自研外壳：布局/主题/审批/语音条。状态与动作全部经 useCopilotChatBridge 取自 CopilotKit。
 */
import type { AssistantMessage, Message } from "@ag-ui/core";
import { CopilotChatToolCallsView, useDefaultRenderTool, useRenderTool } from "@copilotkit/vue";
import { MarkdownSurfaces } from "@copilotkit/vue/generative-ui";
import { computed, h, nextTick, ref, watch } from "vue";
import ExoVoiceBar from "../ExoVoiceBar.vue";
import { buildTranscript, type TranscriptTool } from "./chat-messages.js";
import ExoActivityCard from "./ExoActivityCard.vue";
import ExoToolCard from "./ExoToolCard.vue";
import { useCopilotChatBridge } from "./useCopilotChatBridge.js";

const props = withDefaults(
  defineProps<{
    agentId?: string;
    title?: string;
    wsUrl?: string;
    tts?: boolean;
    showVoiceBar?: boolean;
  }>(),
  {
    agentId: "exo",
    title: "外骨骼助手",
    tts: true,
    showVoiceBar: true,
  },
);

const {
  isReady,
  messages,
  isRunning,
  approvals,
  isAwaitingApproval,
  error,
  autoApprove,
  threadId,
  send,
  stop,
  newThread,
  setAutoApprove,
  approve,
  reject,
  voicePort,
} = useCopilotChatBridge({ agentId: props.agentId });

const draft = ref("");
const transcriptEl = ref<HTMLElement | null>(null);
const entries = computed(() => buildTranscript(messages.value, isRunning.value));
const rawMessages = computed<Message[]>(() => [...messages.value]);
const pendingApprovalCount = computed(
  () => approvals.value.filter((approval) => approval.status === "pending").length,
);
const composerDisabled = computed(() => !isReady.value || isAwaitingApproval.value);
const newThreadDisabled = computed(() => !isReady.value || isRunning.value);

const statusText = computed(() => {
  if (!isReady.value) return "连接中…";
  if (isAwaitingApproval.value) return "等待确认";
  if (isRunning.value) return "正在回复…";
  if (error.value !== null) return "出错了";
  return "";
});

const CAPABILITY_TOOL_NAME = "call_capability";
/**
 * MCP 前缀/别名 → call_capability。CopilotKit 的 useRenderTool 只做精确名匹配，
 * 因此为每个已知别名注册同一套能力卡 renderer；用精确别名表而非宽泛后缀，避免误伤无关工具。
 */
const CAPABILITY_TOOL_ALIASES = ["exo-cap_call_capability"] as const;
const CAPABILITY_TOOL_NAMES = [CAPABILITY_TOOL_NAME, ...CAPABILITY_TOOL_ALIASES] as const;
const CAPABILITY_ERROR_CODE =
  /^(?:ABORTED|NOT_ALLOWED|NEEDS_CONFIRM|INVALID_TOKEN|INVALID_RECEIPT|INVALID_PARAMS|RATE_LIMITED|APPROVAL_DENIED|AUDIT_UNAVAILABLE|INTERNAL|REJECTED|UNAVAILABLE):/;

interface ToolRenderInput {
  name: string;
  toolCallId: string;
  parameters?: unknown;
  status: "inProgress" | "executing" | "complete";
  result?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isToolError = (result: string | undefined): boolean =>
  result !== undefined && CAPABILITY_ERROR_CODE.test(result.trim());

/** call_capability 参数 schema（Standard Schema 形状）：只做对象兜底，不丢原始参数。 */
const capabilityArgsSchema = {
  "~standard": {
    version: 1 as const,
    vendor: "exoskeleton",
    validate: (value: unknown) => ({ value: isRecord(value) ? value : {} }),
  },
};

const paramsOfCapabilityCall = (args: Record<string, unknown>): unknown => {
  if (args.params !== undefined) return args.params;
  const { id: _id, ...rest } = args;
  return Object.keys(rest).length > 0 ? rest : undefined;
};

const capabilityCardProps = (input: ToolRenderInput) => {
  const args = isRecord(input.parameters) ? input.parameters : {};
  const capabilityId =
    typeof args.id === "string" && args.id.trim() !== "" ? args.id.trim() : undefined;
  const params = paramsOfCapabilityCall(args);
  return {
    toolCallId: input.toolCallId,
    name: input.name,
    ...(capabilityId === undefined ? {} : { capabilityId }),
    ...(params === undefined ? {} : { params }),
    ...(input.result === undefined ? {} : { result: input.result }),
    status: input.status,
    error: isToolError(input.result),
    fallback: false,
  };
};

const unknownToolCardProps = (input: ToolRenderInput) => ({
  toolCallId: input.toolCallId,
  name: input.name,
  ...(input.parameters === undefined ? {} : { params: input.parameters }),
  ...(input.result === undefined ? {} : { result: input.result }),
  status: input.status,
  error: isToolError(input.result),
  fallback: true,
});

for (const toolName of CAPABILITY_TOOL_NAMES) {
  useRenderTool({
    name: toolName,
    parameters: capabilityArgsSchema,
    render: (renderProps: ToolRenderInput) => h(ExoToolCard, capabilityCardProps(renderProps)),
  });
}

// 未知工具优雅降级：未注册具名 renderer 的调用统一落到默认工具卡。
useDefaultRenderTool({
  render: (renderProps: ToolRenderInput) => h(ExoToolCard, unknownToolCardProps(renderProps)),
});

/** 单条工具调用投影成 AssistantMessage，交给官方 CopilotChatToolCallsView 解析 renderer。 */
const toolCallMessage = (entry: TranscriptTool): AssistantMessage => ({
  id: `tool-entry:${entry.key}`,
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id: entry.id,
      type: "function",
      function: { name: entry.name, arguments: entry.args },
    },
  ],
});

const approvalLevelLabel = (level: "write" | "destructive"): string =>
  level === "destructive" ? "不可撤销操作" : "写操作";

const approvalStatusLabel = (status: "pending" | "approved" | "rejected"): string => {
  switch (status) {
    case "approved":
      return "已批准";
    case "rejected":
      return "已拒绝";
    default:
      return "待确认";
  }
};

const submit = (): void => {
  if (composerDisabled.value) return;
  const text = draft.value.trim();
  if (text === "") return;
  draft.value = "";
  void send(text);
};

const onKeydown = (event: KeyboardEvent): void => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  submit();
};

watch(
  () => messages.value.length,
  async () => {
    await nextTick();
    const element = transcriptEl.value;
    if (element) element.scrollTop = element.scrollHeight;
  },
);
</script>

<template>
  <section
    class="exo-assistant"
    data-testid="exo-assistant"
    :data-thread-id="threadId"
  >
    <header class="exo-assistant__header">
      <slot name="header" :title="props.title || '外骨骼助手'" :status="statusText">
        <h2 class="exo-assistant__title">{{ props.title || "外骨骼助手" }}</h2>
        <span v-if="statusText" class="exo-assistant__status" data-testid="status">{{
          statusText
        }}</span>
        <button
          type="button"
          class="exo-assistant__ghost exo-assistant__auto"
          :class="{ 'is-on': autoApprove }"
          data-testid="auto-approve"
          :aria-pressed="autoApprove"
          :title="autoApprove ? '跳过确认：开' : '跳过确认'"
          @click="setAutoApprove(!autoApprove)"
        >
          {{ autoApprove ? "跳过确认：开" : "跳过确认" }}
        </button>
        <button
          type="button"
          class="exo-assistant__ghost"
          data-testid="new-thread"
          :disabled="newThreadDisabled"
          @click="newThread()"
        >
          新会话
        </button>
      </slot>
    </header>

    <div ref="transcriptEl" class="exo-assistant__transcript" data-testid="transcript">
      <p
        v-if="entries.length === 0 && approvals.length === 0"
        class="exo-assistant__empty"
        data-testid="empty"
      >
        例如：放大地图、定位到上海、加载图层
      </p>

      <template v-for="entry in entries" :key="entry.key">
        <article
          v-if="entry.kind === 'message'"
          class="exo-assistant__message"
          :class="`exo-assistant__message--${entry.role}`"
          :data-testid="`message-${entry.role}`"
        >
          <div
            class="exo-assistant__bubble"
            :class="{ 'exo-assistant__bubble--rich': entry.role === 'assistant' }"
          >
            <MarkdownSurfaces
              v-if="entry.role === 'assistant'"
              :content="entry.content"
              :message-id="entry.id"
              :is-streaming="entry.streaming"
            />
            <template v-else>{{ entry.content }}</template>
            <span v-if="entry.streaming" class="exo-assistant__caret">▍</span>
          </div>
        </article>
        <CopilotChatToolCallsView
          v-else-if="entry.kind === 'tool'"
          :message="toolCallMessage(entry)"
          :messages="rawMessages"
          display="separate"
        />
        <ExoActivityCard v-else :message="entry.message" />
      </template>

      <div
        v-if="approvals.length > 0"
        class="exo-assistant__approval-summary"
        data-testid="approval-summary"
        :data-remaining="pendingApprovalCount"
      >
        共 {{ approvals.length }} 项待确认，剩余 {{ pendingApprovalCount }} 项
      </div>

      <article
        v-for="approval in approvals"
        :key="approval.id"
        class="exo-assistant__approval"
        :class="`exo-assistant__approval--${approval.level}`"
        data-testid="approval-card"
        :data-interrupt-id="approval.id"
        :data-status="approval.status"
      >
        <div class="exo-assistant__approval-head">
          <strong>需要确认</strong>
          <span class="exo-assistant__badge" :class="`exo-assistant__badge--${approval.level}`">
            {{ approvalLevelLabel(approval.level) }}
          </span>
          <span
            v-if="approval.status !== 'pending'"
            class="exo-assistant__badge exo-assistant__approval-status"
            :class="`exo-assistant__badge--${approval.status}`"
            data-testid="approval-status"
          >
            {{ approvalStatusLabel(approval.status) }}
          </span>
        </div>
        <p class="exo-assistant__approval-message" data-testid="approval-message">
          {{ approval.message }}
        </p>
        <code v-if="approval.operation" class="exo-assistant__operation">{{
          approval.operation
        }}</code>
        <div class="exo-assistant__actions">
          <button
            type="button"
            class="exo-assistant__primary"
            data-testid="approve"
            :disabled="isRunning || approval.status !== 'pending'"
            @click="approve(approval.id)"
          >
            批准并执行
          </button>
          <button
            type="button"
            class="exo-assistant__ghost"
            data-testid="reject"
            :disabled="isRunning || approval.status !== 'pending'"
            @click="reject(approval.id)"
          >
            拒绝
          </button>
        </div>
      </article>
    </div>

    <div v-if="error" class="exo-assistant__error" data-testid="error-banner">
      <p>{{ error }}</p>
    </div>

    <div v-if="props.showVoiceBar || $slots.toolbar" class="exo-assistant__toolbar">
      <ExoVoiceBar v-if="props.showVoiceBar" :chat="voicePort" :ws-url="props.wsUrl" :tts="props.tts" />
      <slot name="toolbar" :voice="voicePort" />
    </div>

    <form class="exo-assistant__composer" @submit.prevent="submit">
      <textarea
        v-model="draft"
        class="exo-assistant__input"
        data-testid="composer"
        rows="2"
        :placeholder="isAwaitingApproval ? '请先处理待审批操作' : '说说你想在地图上做什么…'"
        :disabled="composerDisabled"
        @keydown="onKeydown"
      />
      <button
        v-if="isRunning"
        type="button"
        class="exo-assistant__ghost exo-assistant__stop"
        data-testid="stop"
        @click="stop()"
      >
        停止
      </button>
      <button
        type="submit"
        class="exo-assistant__primary exo-assistant__send"
        data-testid="send"
        :disabled="composerDisabled || draft.trim() === ''"
      >
        发送
      </button>
    </form>
  </section>
</template>

<style scoped>
.exo-assistant {
  display: flex;
  flex-direction: column;
  gap: var(--exo-gap);
  height: 100%;
  min-height: 0;
  padding: var(--exo-padding);
  color: var(--exo-color-text);
  font-family: var(--exo-font-family);
  font-size: var(--exo-font-size);
  background: var(--exo-color-bg);
  border: 1px solid var(--exo-color-border);
  border-radius: var(--exo-radius);
  box-shadow: var(--exo-shadow);
}

.exo-assistant__header {
  display: flex;
  align-items: center;
  gap: var(--exo-gap);
  min-height: 28px;
}

.exo-assistant__title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 13px;
  font-weight: 650;
  letter-spacing: 0.01em;
}

.exo-assistant__title::before {
  width: 8px;
  height: 8px;
  content: "";
  background: var(--exo-color-primary);
  border-radius: 50%;
  box-shadow: 0 0 0 3px var(--exo-color-warning-bg);
}

.exo-assistant__status {
  color: var(--exo-color-primary);
  font-size: 11px;
}

.exo-assistant__ghost,
.exo-assistant__primary {
  padding: 0.4rem 0.75rem;
  color: var(--exo-color-text);
  font: inherit;
  font-size: 12px;
  font-weight: 550;
  cursor: pointer;
  background: var(--exo-color-ghost-bg);
  border: 1px solid var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}

.exo-assistant__ghost:hover:not(:disabled) {
  background: var(--exo-color-ghost-bg-hover);
  border-color: var(--exo-color-border-strong);
}

.exo-assistant__ghost:focus-visible,
.exo-assistant__primary:focus-visible,
.exo-assistant__input:focus-visible {
  outline: 2px solid var(--exo-color-primary);
  outline-offset: 1px;
}

.exo-assistant__ghost {
  margin-left: auto;
}

.exo-assistant__auto {
  color: var(--exo-color-muted);
}

.exo-assistant__auto.is-on {
  color: var(--exo-color-primary);
  background: var(--exo-color-warning-bg);
  border-color: var(--exo-color-primary);
}

.exo-assistant__auto + .exo-assistant__ghost {
  margin-left: 0;
}

.exo-assistant__primary {
  color: var(--exo-color-primary-text);
  font-weight: 650;
  background: var(--exo-color-primary);
  border-color: var(--exo-color-primary);
}

.exo-assistant__primary:hover:not(:disabled) {
  background: var(--exo-color-primary-hover);
  border-color: var(--exo-color-primary-hover);
}

.exo-assistant__ghost:disabled,
.exo-assistant__primary:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.exo-assistant__transcript {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: var(--exo-gap);
  min-height: 140px;
  max-height: var(--exo-transcript-max-height);
  padding: var(--exo-gap);
  overflow-y: auto;
  background: var(--exo-color-surface);
  border: 1px solid var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
  scrollbar-color: var(--exo-color-border-strong) transparent;
  scrollbar-width: thin;
}

.exo-assistant__empty {
  padding: 10px 14px;
  margin: auto;
  color: var(--exo-color-faint);
  font-size: 12px;
  text-align: center;
  background: var(--exo-color-bg);
  border: 1px dashed var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
}

.exo-assistant__message {
  display: flex;
}

.exo-assistant__message--user {
  justify-content: flex-end;
}

.exo-assistant__bubble {
  max-width: 86%;
  padding: 0.5rem 0.75rem;
  margin: 0;
  color: var(--exo-bubble-assistant-text);
  font-size: var(--exo-font-size);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  background: var(--exo-bubble-assistant-bg);
  border: 1px solid var(--exo-color-border);
  border-radius: var(--exo-radius-bubble);
  border-bottom-left-radius: 4px;
}

.exo-assistant__bubble--rich {
  white-space: normal;
}

.exo-assistant__bubble--rich :deep(p) {
  margin: 0;
}

.exo-assistant__message--user .exo-assistant__bubble {
  color: var(--exo-bubble-user-text);
  background: var(--exo-bubble-user-bg);
  border-color: transparent;
  border-bottom-right-radius: 4px;
  border-bottom-left-radius: var(--exo-radius-bubble);
}

.exo-assistant__caret {
  opacity: 0.6;
}

.exo-assistant__approval {
  padding: 0.6rem 0.75rem;
  background: var(--exo-color-warning-bg);
  border: 1px solid var(--exo-color-warning);
  border-radius: var(--exo-radius-sm);
}

.exo-assistant__approval--destructive {
  background: var(--exo-color-danger-bg);
  border-color: var(--exo-color-danger);
}

.exo-assistant__approval-summary {
  padding: 0.35rem 0.6rem;
  color: var(--exo-color-warning);
  font-size: 11px;
  font-weight: 550;
  background: var(--exo-color-surface);
  border: 1px dashed var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
}

.exo-assistant__approval-head {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  font-size: 12px;
}

.exo-assistant__badge {
  padding: 0.1rem 0.5rem;
  margin-left: auto;
  color: var(--exo-color-muted);
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
  background: var(--exo-badge-neutral-bg);
  border-radius: 999px;
}

.exo-assistant__badge--completed,
.exo-assistant__badge--approved {
  color: var(--exo-color-success);
  background: var(--exo-badge-success-bg);
}

.exo-assistant__badge--error,
.exo-assistant__badge--destructive,
.exo-assistant__badge--rejected {
  color: var(--exo-color-danger);
  background: var(--exo-badge-danger-bg);
}

.exo-assistant__badge--running,
.exo-assistant__badge--write {
  color: var(--exo-color-warning);
  background: var(--exo-badge-warning-bg);
}

.exo-assistant__approval-status {
  margin-left: 0;
}

.exo-assistant__approval-message {
  margin: 0.5rem 0 0;
  font-size: 12px;
}

.exo-assistant__operation {
  display: inline-block;
  padding: 1px 5px;
  margin-top: 0.35rem;
  color: var(--exo-color-muted);
  font-family: var(--exo-font-mono);
  font-size: 11px;
  background: var(--exo-color-surface);
  border-radius: 4px;
}

.exo-assistant__actions {
  display: flex;
  gap: var(--exo-gap);
  margin-top: 0.6rem;
}

.exo-assistant__actions .exo-assistant__ghost {
  margin-left: 0;
}

.exo-assistant__error {
  display: flex;
  gap: var(--exo-gap);
  align-items: center;
  padding: 0.5rem 0.75rem;
  color: var(--exo-color-danger);
  font-size: 12px;
  background: var(--exo-color-danger-bg);
  border: 1px solid var(--exo-color-danger);
  border-radius: var(--exo-radius-sm);
}

.exo-assistant__error p {
  flex: 1;
  margin: 0;
}

.exo-assistant__toolbar {
  display: flex;
  flex-direction: column;
  gap: var(--exo-gap);
}

.exo-assistant__composer {
  display: flex;
  gap: var(--exo-gap);
  align-items: flex-end;
}

.exo-assistant__input {
  flex: 1;
  min-height: 2.8rem;
  padding: 0.55rem 0.75rem;
  color: var(--exo-color-text);
  font: inherit;
  resize: none;
  background: var(--exo-color-surface);
  border: 1px solid var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
}

.exo-assistant__input::placeholder {
  color: var(--exo-color-faint);
}

.exo-assistant__input:focus-visible {
  border-color: var(--exo-color-primary);
  outline: none;
  box-shadow: 0 0 0 3px var(--exo-color-ring);
}

.exo-assistant__stop {
  align-self: stretch;
  margin-left: 0;
}

.exo-assistant__send {
  align-self: stretch;
}
</style>
