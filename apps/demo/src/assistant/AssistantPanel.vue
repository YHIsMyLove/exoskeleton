<script setup lang="ts">
/**
 * 地图页的 Vue island：新对话壳（CopilotKit 内盒 + 自研外壳）唯一调用点。
 * 样式抽成独立文件，需要显式引入 theme.css（含组件 scoped 样式）。
 */
import "@exoskeleton/ui-vue/theme.css";
import { ExoAssistant } from "@exoskeleton/ui-vue";
</script>

<template>
  <div class="assistant-island">
    <ExoAssistant runtime-url="/agui" agent-id="exo" title="外骨骼助手" />
  </div>
</template>

<style scoped>
.assistant-island {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.assistant-island :deep(.exo-assistant) {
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
