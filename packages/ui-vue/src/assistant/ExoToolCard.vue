<script setup lang="ts">
/**
 * 工具卡（纯展示）：由 useRenderTool 注册的 renderer 渲染，
 * 覆盖 call_capability 能力调用（能力名/参数/结果/错误）与未知工具降级。
 */
import { computed } from "vue";

const props = withDefaults(
  defineProps<{
    toolCallId: string;
    name: string;
    capabilityId?: string;
    params?: unknown;
    result?: string;
    status: "inProgress" | "executing" | "complete";
    error?: boolean;
    fallback?: boolean;
  }>(),
  { error: false, fallback: false },
);

const displayName = computed(() => {
  const id = props.capabilityId?.trim();
  return id !== undefined && id !== "" ? id : props.name;
});

const statusKind = computed(() => {
  if (props.status !== "complete") return "running";
  return props.error ? "error" : "completed";
});

const statusLabel = computed(() => {
  if (props.status !== "complete") return "执行中";
  return props.error ? "失败" : "已完成";
});

function formatParams(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return "";
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {
      return trimmed;
    }
  }
  if (Array.isArray(value)) {
    return value.length === 0 ? "" : JSON.stringify(value, null, 2);
  }
  if (typeof value === "object") {
    return Object.keys(value as Record<string, unknown>).length === 0
      ? ""
      : JSON.stringify(value, null, 2);
  }
  return String(value);
}

const paramsText = computed(() => formatParams(props.params));
const resultText = computed(() => props.result ?? "");
</script>

<template>
  <article
    class="exo-tool-card"
    data-testid="tool-card"
    :data-tool-id="toolCallId"
    :data-tool-name="name"
    :data-tool-kind="fallback ? 'unknown' : 'capability'"
  >
    <div class="exo-tool-card__head">
      <strong>{{ fallback ? "工具调用（未识别）" : "工具调用" }}</strong>
      <code class="exo-tool-card__name" data-testid="tool-name">{{ displayName }}</code>
      <span
        class="exo-tool-card__badge"
        :class="`exo-tool-card__badge--${statusKind}`"
        data-testid="tool-status"
      >
        {{ statusLabel }}
      </span>
    </div>
    <p v-if="fallback" class="exo-tool-card__hint" data-testid="tool-fallback-hint">
      未识别的工具，已降级显示原始参数与结果
    </p>
    <pre v-if="paramsText" class="exo-tool-card__pre" data-testid="tool-params">{{
      paramsText
    }}</pre>
    <pre
      v-if="resultText"
      class="exo-tool-card__pre"
      :class="{ 'exo-tool-card__pre--error': error }"
      data-testid="tool-result"
      >{{ resultText }}</pre
    >
  </article>
</template>

<style scoped>
.exo-tool-card {
  padding: 0.6rem 0.75rem;
  background: var(--exo-color-elevated);
  border: 1px solid var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
}

.exo-tool-card__head {
  display: flex;
  gap: 0.5rem;
  align-items: center;
  font-size: 12px;
}

.exo-tool-card__name {
  padding: 1px 5px;
  color: var(--exo-color-primary);
  font-family: var(--exo-font-mono);
  font-size: 11px;
  background: var(--exo-color-surface);
  border-radius: 4px;
}

.exo-tool-card__badge {
  padding: 0.1rem 0.5rem;
  margin-left: auto;
  color: var(--exo-color-muted);
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
  background: var(--exo-badge-neutral-bg);
  border-radius: 999px;
}

.exo-tool-card__badge--completed {
  color: var(--exo-color-success);
  background: var(--exo-badge-success-bg);
}

.exo-tool-card__badge--running {
  color: var(--exo-color-warning);
  background: var(--exo-badge-warning-bg);
}

.exo-tool-card__badge--error {
  color: var(--exo-color-danger);
  background: var(--exo-badge-danger-bg);
}

.exo-tool-card__hint {
  margin: 0.4rem 0 0;
  color: var(--exo-color-muted);
  font-size: 11px;
}

.exo-tool-card__pre {
  max-height: 180px;
  padding: 0.45rem 0.55rem;
  margin: 0.4rem 0 0;
  overflow: auto;
  font: 11px / 1.5 var(--exo-font-mono);
  white-space: pre-wrap;
  word-break: break-all;
  background: var(--exo-color-surface);
  border: 1px solid var(--exo-color-border);
  border-radius: 6px;
}

.exo-tool-card__pre--error {
  color: var(--exo-color-danger);
  border-color: var(--exo-color-danger);
}
</style>
