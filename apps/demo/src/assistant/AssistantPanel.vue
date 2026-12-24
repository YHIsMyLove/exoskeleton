<script setup lang="ts">
/**
 * 地图页的 Vue island：只组合 ExoChat 与其主题，不复制任何会话逻辑。
 * ui-vue 以库模式发布，样式抽成独立文件，需要显式引入 theme.css（含组件 scoped 样式）。
 */
import "@exoskeleton/ui-vue/theme.css";
import { ExoChat } from "@exoskeleton/ui-vue";

const endpoint = "/agui/agent/exo/run";
</script>

<template>
  <div class="assistant-island">
    <ExoChat :endpoint="endpoint" title="外骨骼助手" />
  </div>
</template>

<style scoped>
.assistant-island {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.assistant-island :deep(.exo-chat) {
  --exo-max-width: none;
  --exo-transcript-max-height: none;

  flex: 1;
  min-height: 0;
  height: 100%;
  max-width: none;
  margin: 0;
  box-shadow: none;
}
</style>
