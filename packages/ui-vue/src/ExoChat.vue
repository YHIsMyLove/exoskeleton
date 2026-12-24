<script setup lang="ts">
/**
 * 纯视图组件：状态与动作全部来自 useExoChat（@exoskeleton/ui-core）。
 * 想换布局用 slots；想换皮肤改 theme.css 的 CSS 变量。
 */
import {
  type AguiAgent,
  type ApprovalCard,
  type ChatMessage,
  createHttpAgent,
  hasPendingApproval,
  type Locale,
  type MessageKey,
  type ToolCard,
  t,
} from "@exoskeleton/ui-core";
import { computed, ref } from "vue";
import { type UseExoChatReturn, useExoChat } from "./useExoChat.js";

const props = withDefaults(
  defineProps<{
    /** 直接注入 agent（测试/自定义传输）；缺省按 endpoint 建 HttpAgent。 */
    agent?: AguiAgent;
    endpoint?: string;
    threadId?: string;
    locale?: Locale;
    title?: string;
    runTimeoutMs?: number;
    /** 外部共享的会话实例（与语音组件共用）；传入后忽略 agent/endpoint/threadId。 */
    chat?: UseExoChatReturn;
  }>(),
  {
    endpoint: "/agui/agent/exo/run",
    locale: "zh-CN",
    title: "",
  },
);

const localChat = props.chat
  ? null
  : useExoChat({
      agent: props.agent ?? createHttpAgent({ endpoint: props.endpoint, agentId: "exo" }),
      ...(props.threadId === undefined ? {} : { threadId: props.threadId }),
      locale: props.locale,
      ...(props.runTimeoutMs === undefined ? {} : { runTimeoutMs: props.runTimeoutMs }),
    });
const activeChat = (props.chat ?? localChat) as UseExoChatReturn;
const { state, send, approve, reject, retry, newThread, setAutoApprove } = activeChat;

const draft = ref("");
const pendingApproval = computed(() => hasPendingApproval(state.value));
const busy = computed(
  () => state.value.status === "streaming" || state.value.status === "reconnecting",
);
const disabled = computed(() => busy.value || pendingApproval.value);
const label = (key: MessageKey): string => t(state.value.locale, key);

const statusText = computed(() => {
  switch (state.value.status) {
    case "streaming":
      return label("status.streaming");
    case "reconnecting":
      return label("status.reconnecting");
    case "awaiting-approval":
      return label("status.awaiting-approval");
    case "error":
      return label("status.error");
    default:
      return "";
  }
});

const submit = (): void => {
  if (disabled.value) return;
  const text = draft.value;
  draft.value = "";
  void send(text);
};

const onKeydown = (event: KeyboardEvent): void => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  submit();
};

const toolSummary = (card: ToolCard): string => {
  const id = card.argsObject?.id;
  return typeof id === "string" ? id : card.name;
};

defineSlots<{
  header?: (props: { title: string; state: typeof state.value }) => unknown;
  message?: (props: { message: ChatMessage }) => unknown;
  "tool-card"?: (props: { card: ToolCard; label: (key: MessageKey) => string }) => unknown;
  approval?: (props: {
    approval: ApprovalCard;
    approve: () => void;
    reject: () => void;
    label: (key: MessageKey) => string;
  }) => unknown;
  empty?: () => unknown;
  /** 语音条等工具区域，渲染在错误条与输入框之间。 */
  toolbar?: () => unknown;
}>();
</script>

<template>
  <section class="exo-chat" data-testid="exo-chat">
    <header class="exo-chat__header">
      <slot name="header" :title="props.title || label('app.title')" :state="state">
        <h2 class="exo-chat__title">{{ props.title || label("app.title") }}</h2>
        <span v-if="statusText" class="exo-chat__status" data-testid="status">{{ statusText }}</span>
        <button
          type="button"
          class="exo-chat__ghost exo-chat__auto"
          :class="{ 'is-on': state.autoApprove }"
          data-testid="auto-approve"
          :aria-pressed="state.autoApprove"
          :title="label(state.autoApprove ? 'approval.autoOn' : 'approval.auto')"
          @click="setAutoApprove(!state.autoApprove)"
        >
          {{ label(state.autoApprove ? "approval.autoOn" : "approval.auto") }}
        </button>
        <button
          type="button"
          class="exo-chat__ghost"
          data-testid="new-thread"
          :disabled="busy"
          @click="newThread()"
        >
          {{ label("app.newThread") }}
        </button>
      </slot>
    </header>

    <div class="exo-chat__transcript" data-testid="transcript">
      <p v-if="state.messages.length === 0" class="exo-chat__empty" data-testid="empty">
        <slot name="empty">{{ label("empty.hint") }}</slot>
      </p>

      <template v-for="message in state.messages" :key="message.id">
        <slot name="message" :message="message">
          <article
            class="exo-chat__message"
            :class="`exo-chat__message--${message.role}`"
            :data-testid="`message-${message.role}`"
          >
            <p class="exo-chat__bubble">
              {{ message.content }}<span v-if="message.status === 'streaming'" class="exo-chat__caret"
                >▍</span
              >
            </p>
          </article>
        </slot>
      </template>

      <div v-if="state.toolCalls.length > 0" class="exo-chat__tools">
        <template v-for="card in state.toolCalls" :key="card.id">
          <slot name="tool-card" :card="card" :label="label">
            <article class="exo-chat__tool" data-testid="tool-card" :data-tool-id="card.id">
              <div class="exo-chat__tool-head">
                <strong>{{ label("tool.title") }}</strong>
                <code>{{ toolSummary(card) }}</code>
                <span class="exo-chat__badge" :class="`exo-chat__badge--${card.status}`">
                  {{ label(`tool.${card.status}`) }}
                </span>
              </div>
              <pre v-if="card.args" class="exo-chat__pre">{{ card.args }}</pre>
              <pre v-if="card.result" class="exo-chat__pre exo-chat__pre--result">{{
                card.result
              }}</pre>
            </article>
          </slot>
        </template>
      </div>

      <template v-for="approval in state.approvals" :key="approval.id">
        <slot
          name="approval"
          :approval="approval"
          :approve="() => void approve(approval.id)"
          :reject="() => void reject(approval.id)"
          :label="label"
        >
          <article
            class="exo-chat__approval"
            :class="`exo-chat__approval--${approval.level}`"
            data-testid="approval-card"
            :data-interrupt-id="approval.id"
          >
            <div class="exo-chat__approval-head">
              <strong>{{ label("approval.title") }}</strong>
              <span class="exo-chat__badge" :class="`exo-chat__badge--${approval.level}`">
                {{ label(`approval.${approval.level}`) }}
              </span>
            </div>
            <p class="exo-chat__approval-message" data-testid="approval-message">
              {{ approval.message || label("approval.message") }}
            </p>
            <code v-if="approval.operation" class="exo-chat__operation">{{
              approval.operation
            }}</code>

            <div v-if="approval.status === 'pending'" class="exo-chat__actions">
              <button
                type="button"
                class="exo-chat__primary"
                data-testid="approve"
                :disabled="busy"
                @click="approve(approval.id)"
              >
                {{ label("approval.approve") }}
              </button>
              <button
                type="button"
                class="exo-chat__ghost"
                data-testid="reject"
                :disabled="busy"
                @click="reject(approval.id)"
              >
                {{ label("approval.reject") }}
              </button>
            </div>
            <p v-else class="exo-chat__decision" data-testid="approval-decision">
              {{ label(`approval.${approval.status}`) }}
            </p>
          </article>
        </slot>
      </template>
    </div>

    <div v-if="state.error" class="exo-chat__error" data-testid="error-banner">
      <p>{{ state.error.message }}</p>
      <button
        type="button"
        class="exo-chat__ghost"
        data-testid="retry"
        :disabled="busy"
        @click="retry()"
      >
        {{ label("action.retry") }}
      </button>
    </div>

    <slot name="toolbar" />

    <form class="exo-chat__composer" @submit.prevent="submit">
      <textarea
        v-model="draft"
        class="exo-chat__input"
        data-testid="composer"
        rows="2"
        :placeholder="pendingApproval ? label('composer.disabled') : label('composer.placeholder')"
        :disabled="disabled"
        @keydown="onKeydown"
      />
      <button
        type="submit"
        class="exo-chat__primary exo-chat__send"
        data-testid="send"
        :disabled="disabled || draft.trim() === ''"
      >
        {{ label("composer.send") }}
      </button>
    </form>
  </section>
</template>

<style scoped>
.exo-chat {
  display: flex;
  flex-direction: column;
  gap: var(--exo-gap);
  min-height: 0;
  max-width: var(--exo-max-width);
  margin: 0 auto;
  padding: var(--exo-padding);
  border: 1px solid var(--exo-color-border);
  border-radius: var(--exo-radius);
  background: var(--exo-color-bg);
  color: var(--exo-color-text);
  box-shadow: var(--exo-shadow);
  font-family: var(--exo-font-family);
  font-size: var(--exo-font-size);
}

.exo-chat__header {
  display: flex;
  align-items: center;
  gap: var(--exo-gap);
  min-height: 28px;
}

.exo-chat__title {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 13px;
  font-weight: 650;
  letter-spacing: 0.01em;
}

.exo-chat__title::before {
  width: 8px;
  height: 8px;
  content: "";
  background: var(--exo-color-primary);
  border-radius: 50%;
  box-shadow: 0 0 0 3px var(--exo-color-warning-bg);
}

.exo-chat__status {
  color: var(--exo-color-primary);
  font-size: 11px;
}

.exo-chat__ghost,
.exo-chat__primary {
  padding: 0.4rem 0.75rem;
  border: 1px solid var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
  font: inherit;
  font-size: 12px;
  font-weight: 550;
  color: var(--exo-color-text);
  cursor: pointer;
  background: var(--exo-color-ghost-bg);
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}

.exo-chat__ghost:hover:not(:disabled) {
  background: var(--exo-color-ghost-bg-hover);
  border-color: var(--exo-color-border-strong);
}

.exo-chat__ghost:focus-visible,
.exo-chat__primary:focus-visible,
.exo-chat__input:focus-visible {
  outline: 2px solid var(--exo-color-primary);
  outline-offset: 1px;
}

.exo-chat__ghost {
  margin-left: auto;
}

.exo-chat__auto {
  color: var(--exo-color-muted);
}

.exo-chat__auto.is-on {
  color: var(--exo-color-primary);
  border-color: var(--exo-color-primary);
  background: var(--exo-color-warning-bg);
}

.exo-chat__auto + .exo-chat__ghost {
  margin-left: 0;
}

.exo-chat__primary {
  border-color: var(--exo-color-primary);
  font-weight: 650;
  background: var(--exo-color-primary);
  color: var(--exo-color-primary-text);
}

.exo-chat__primary:hover:not(:disabled) {
  background: var(--exo-color-primary-hover);
  border-color: var(--exo-color-primary-hover);
}

.exo-chat__ghost:disabled,
.exo-chat__primary:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.exo-chat__transcript {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: var(--exo-gap);
  min-height: 140px;
  max-height: var(--exo-transcript-max-height);
  overflow-y: auto;
  padding: var(--exo-gap);
  background: var(--exo-color-surface);
  border: 1px solid var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
  scrollbar-width: thin;
  scrollbar-color: var(--exo-color-border-strong) transparent;
}

.exo-chat__empty {
  margin: auto;
  padding: 10px 14px;
  color: var(--exo-color-faint);
  font-size: 12px;
  text-align: center;
  background: var(--exo-color-bg);
  border: 1px dashed var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
}

.exo-chat__message {
  display: flex;
}

.exo-chat__message--user {
  justify-content: flex-end;
}

.exo-chat__bubble {
  max-width: 86%;
  margin: 0;
  padding: 0.5rem 0.75rem;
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

.exo-chat__message--user .exo-chat__bubble {
  background: var(--exo-bubble-user-bg);
  color: var(--exo-bubble-user-text);
  border-color: transparent;
  border-bottom-right-radius: 4px;
  border-bottom-left-radius: var(--exo-radius-bubble);
}

.exo-chat__caret {
  opacity: 0.6;
}

.exo-chat__tools {
  display: flex;
  flex-direction: column;
  gap: var(--exo-gap);
}

.exo-chat__tool,
.exo-chat__approval {
  padding: 0.6rem 0.75rem;
  background: var(--exo-color-elevated);
  border: 1px solid var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
}

.exo-chat__approval {
  background: var(--exo-color-warning-bg);
  border-color: var(--exo-color-warning);
}

.exo-chat__approval--destructive {
  background: var(--exo-color-danger-bg);
  border-color: var(--exo-color-danger);
}

.exo-chat__tool-head,
.exo-chat__approval-head {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 12px;
}

.exo-chat__tool-head code {
  padding: 1px 5px;
  color: var(--exo-color-primary);
  font-family: var(--exo-font-mono);
  font-size: 11px;
  background: var(--exo-color-surface);
  border-radius: 4px;
}

.exo-chat__badge {
  margin-left: auto;
  padding: 0.1rem 0.5rem;
  color: var(--exo-color-muted);
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
  background: var(--exo-badge-neutral-bg);
  border-radius: 999px;
}

.exo-chat__badge--completed,
.exo-chat__badge--approved {
  color: var(--exo-color-success);
  background: var(--exo-badge-success-bg);
}

.exo-chat__badge--error,
.exo-chat__badge--destructive,
.exo-chat__badge--rejected {
  color: var(--exo-color-danger);
  background: var(--exo-badge-danger-bg);
}

.exo-chat__badge--running,
.exo-chat__badge--write {
  color: var(--exo-color-warning);
  background: var(--exo-badge-warning-bg);
}

.exo-chat__pre {
  max-height: 180px;
  margin: 0.4rem 0 0;
  padding: 0.45rem 0.55rem;
  overflow: auto;
  font: 11px / 1.5 var(--exo-font-mono);
  white-space: pre-wrap;
  word-break: break-all;
  background: var(--exo-color-surface);
  border: 1px solid var(--exo-color-border);
  border-radius: 6px;
}

.exo-chat__pre--result {
  color: var(--exo-color-success);
}

.exo-chat__approval-message {
  margin: 0.5rem 0 0;
  font-size: 12px;
}

.exo-chat__operation {
  display: inline-block;
  margin-top: 0.35rem;
  padding: 1px 5px;
  color: var(--exo-color-muted);
  font-family: var(--exo-font-mono);
  font-size: 11px;
  background: var(--exo-color-surface);
  border-radius: 4px;
}

.exo-chat__actions {
  display: flex;
  gap: var(--exo-gap);
  margin-top: 0.6rem;
}

.exo-chat__actions .exo-chat__ghost {
  margin-left: 0;
}

.exo-chat__decision {
  margin: 0.5rem 0 0;
  color: var(--exo-color-muted);
  font-size: 12px;
}

.exo-chat__error {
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

.exo-chat__error p {
  flex: 1;
  margin: 0;
}

.exo-chat__error .exo-chat__ghost {
  margin-left: 0;
}

.exo-chat__composer {
  display: flex;
  gap: var(--exo-gap);
  align-items: flex-end;
}

.exo-chat__input {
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

.exo-chat__input::placeholder {
  color: var(--exo-color-faint);
}

.exo-chat__input:focus-visible {
  border-color: var(--exo-color-primary);
  outline: none;
  box-shadow: 0 0 0 3px var(--exo-color-ring);
}

.exo-chat__send {
  align-self: stretch;
}
</style>
