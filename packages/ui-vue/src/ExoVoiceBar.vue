<script setup lang="ts">
/**
 * 常驻语音 loop 控制条：开关、实时状态、字幕、音量条与手动打断。
 * 只负责展示与调用 useVoiceLoop；会话与任务逻辑都在 voice-core / VoiceChatPort。
 */
import { computed, onMounted } from "vue";
import type { VoiceChatPort } from "./voice/port.js";
import { useVoiceLoop } from "./voice/useVoiceLoop.js";

const props = withDefaults(
  defineProps<{
    chat: VoiceChatPort;
    wsUrl?: string;
    tts?: boolean;
    onLog?: (line: string) => void;
  }>(),
  // Boolean prop 缺省会被 Vue 补成 false；默认播报必须显式给 true。
  { tts: true },
);

const loop = useVoiceLoop({
  chat: props.chat,
  ...(props.wsUrl === undefined ? {} : { wsUrl: props.wsUrl }),
  tts: props.tts,
  ...(props.onLog === undefined ? {} : { onLog: props.onLog }),
});

const {
  active,
  status,
  level,
  transcript,
  error,
  ready,
  configured,
  provider,
  queue,
  connect,
  toggle,
  interrupt,
} = loop;

const STATUS_LABELS: Record<string, string> = {
  idle: "语音待命",
  listening: "正在聆听",
  recognizing: "识别中…",
  thinking: "助手执行中…",
  "awaiting-approval": "等待确认",
  speaking: "正在播报",
  error: "出错",
};

const statusLabel = computed(() =>
  active.value ? (STATUS_LABELS[status.value] ?? status.value) : "语音待命",
);
const meterWidth = computed(() => `${Math.min(100, Math.round(level.value * 450))}%`);
const hint = computed(() => {
  if (!ready.value) return "正在连接语音服务…";
  if (configured.value === false) return "语音服务未配置：填写 .env.local 后重启";
  if (!active.value) return "开启后直接说话即可，执行中可说“停下”打断";
  if (status.value === "awaiting-approval") return "等待确认：说“确认”执行，或说“取消”拒绝";
  if (queue.value.length > 0) return `待执行：${queue.value.join(" / ")}`;
  return "直接说话；播报时开口会暂停播报，说“停下”或点“打断”取消任务";
});
const busyToInterrupt = computed(
  () =>
    active.value &&
    (status.value === "speaking" ||
      status.value === "thinking" ||
      status.value === "awaiting-approval" ||
      queue.value.length > 0),
);

onMounted(() => {
  connect();
});
</script>

<template>
  <section
    class="exo-voice"
    data-testid="exo-voice"
    :data-active="active"
    :data-thread-id="chat.threadId.value"
  >
    <div class="exo-voice__row">
      <button
        type="button"
        class="exo-voice__toggle"
        :class="{ 'is-active': active }"
        :disabled="!ready || configured === false"
        data-testid="voice-toggle"
        @click="toggle()"
      >
        <svg class="exo-voice__icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="9" y="3" width="6" height="11" rx="3" stroke="currentColor" stroke-width="1.6" />
          <path
            d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
          />
        </svg>
        {{ active ? "结束语音" : "语音对话" }}
      </button>

      <button
        v-if="active"
        type="button"
        class="exo-voice__interrupt"
        :disabled="!busyToInterrupt"
        data-testid="voice-interrupt"
        @click="interrupt()"
      >
        打断
      </button>

      <span class="exo-voice__state" :data-state="status">
        <i class="exo-voice__dot" aria-hidden="true"></i>
        {{ statusLabel }}
      </span>

      <span class="exo-voice__meter" aria-hidden="true">
        <i :style="{ width: meterWidth }"></i>
      </span>
    </div>

    <p v-if="transcript" class="exo-voice__transcript" data-testid="voice-transcript">
      {{ transcript }}
    </p>
    <p class="exo-voice__hint" :data-warn="configured === false">{{ hint }}</p>
    <p v-if="error" class="exo-voice__error" role="alert">{{ error }}</p>
    <p v-if="provider" class="exo-voice__meta">语音提供方：{{ provider }}</p>
  </section>
</template>

<style scoped>
.exo-voice {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 9px 10px;
  background: var(--exo-color-surface);
  border: 1px solid var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
}

.exo-voice__row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.exo-voice__toggle,
.exo-voice__interrupt {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  padding: 6px 10px;
  color: var(--exo-color-text);
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  background: var(--exo-color-elevated);
  border: 1px solid var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
  transition:
    background-color 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}

.exo-voice__toggle:hover:not(:disabled),
.exo-voice__interrupt:hover:not(:disabled) {
  border-color: var(--exo-color-border-strong);
  background: var(--exo-color-bg);
}

.exo-voice__toggle.is-active {
  color: var(--exo-color-primary-text);
  background: var(--exo-color-primary);
  border-color: var(--exo-color-primary);
}

.exo-voice__toggle:disabled,
.exo-voice__interrupt:disabled {
  cursor: not-allowed;
  opacity: 0.45;
}

.exo-voice__interrupt {
  color: var(--exo-color-danger);
  border-color: var(--exo-color-danger);
  background: var(--exo-color-danger-bg);
}

.exo-voice__icon {
  width: 15px;
  height: 15px;
}

.exo-voice__state {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  margin-left: auto;
  color: var(--exo-color-muted);
  font-size: 11px;
  white-space: nowrap;
}

.exo-voice__dot {
  width: 6px;
  height: 6px;
  background: var(--exo-color-faint);
  border-radius: 50%;
}

.exo-voice__state[data-state="listening"] .exo-voice__dot,
.exo-voice__state[data-state="recognizing"] .exo-voice__dot,
.exo-voice__state[data-state="thinking"] .exo-voice__dot,
.exo-voice__state[data-state="speaking"] .exo-voice__dot,
.exo-voice__state[data-state="awaiting-approval"] .exo-voice__dot {
  background: var(--exo-color-primary);
  box-shadow: 0 0 0 3px var(--exo-color-warning-bg);
}

.exo-voice__meter {
  width: 42px;
  height: 4px;
  overflow: hidden;
  background: var(--exo-color-elevated);
  border-radius: 999px;
}

.exo-voice__meter i {
  display: block;
  height: 100%;
  background: var(--exo-color-primary);
  border-radius: inherit;
  transition: width 0.08s linear;
}

.exo-voice__transcript {
  margin: 0;
  padding: 5px 8px;
  color: var(--exo-color-text);
  font-size: 12px;
  line-height: 1.5;
  background: var(--exo-color-bg);
  border: 1px solid var(--exo-color-border);
  border-radius: 6px;
}

.exo-voice__hint,
.exo-voice__meta {
  margin: 0;
  color: var(--exo-color-faint);
  font-size: 11px;
  line-height: 1.5;
}

.exo-voice__hint[data-warn="true"] {
  color: var(--exo-color-warning);
}

.exo-voice__error {
  margin: 0;
  padding: 4px 7px;
  color: var(--exo-color-danger);
  font-size: 11px;
  background: var(--exo-color-danger-bg);
  border-radius: 6px;
}
</style>
