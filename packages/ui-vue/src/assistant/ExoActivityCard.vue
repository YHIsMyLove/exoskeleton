<script setup lang="ts">
/**
 * activity 消息渲染：交给 CopilotKit 已注册的 activity renderer（如 standard-ui / generative-ui-surface）。
 * 未知类型、内容校验失败或渲染抛错时降级为纯文本卡片，不中断整段对话。
 */
import type { ActivityMessage } from "@ag-ui/core";
import { useRenderActivityMessage } from "@copilotkit/vue";
import { computed, onErrorCaptured, ref, watch } from "vue";

const props = defineProps<{ message: ActivityMessage }>();

const { renderActivityMessage } = useRenderActivityMessage();
const failed = ref(false);

watch(
  () => props.message,
  () => {
    failed.value = false;
  },
);

onErrorCaptured(() => {
  failed.value = true;
  return false;
});

const resolved = computed(() => (failed.value ? null : renderActivityMessage(props.message)));

const rawContent = computed(() => {
  const content: unknown = props.message.content;
  if (typeof content === "string") return content;
  try {
    return JSON.stringify(content, null, 2) ?? "";
  } catch {
    return "";
  }
});
</script>

<template>
  <div
    class="exo-activity"
    data-testid="activity-card"
    :data-activity-type="props.message.activityType"
  >
    <component
      :is="resolved.renderer"
      v-if="resolved"
      v-bind="resolved.props"
    />
    <div v-else class="exo-activity__fallback" data-testid="activity-fallback">
      <strong>暂不支持展示此生成式内容（{{ props.message.activityType || "未知类型" }}）</strong>
      <pre v-if="rawContent" class="exo-activity__raw">{{ rawContent }}</pre>
    </div>
  </div>
</template>

<style scoped>
.exo-activity {
  display: contents;
}

.exo-activity__fallback {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 10px;
  color: var(--exo-color-muted);
  font-size: 12px;
  background: var(--exo-color-surface);
  border: 1px dashed var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
}

.exo-activity__raw {
  max-height: 120px;
  margin: 0;
  overflow: auto;
  font-family: var(--exo-font-mono);
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
