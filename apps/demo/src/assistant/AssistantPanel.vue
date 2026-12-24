<script setup lang="ts">
/**
 * 地图页的 Vue island：只组合 ExoChat，不复制任何会话逻辑。
 * CopilotKitStyles 只提供 CopilotKit v2 的基础 token/样式层，连接与状态仍由 ui-core 负责。
 */
import { CopilotKitStyles } from "@copilotkit/vue";
import { ExoChat } from "@exoskeleton/ui-vue";

const endpoint = "/agui/agent/exo/run";
</script>

<template>
  <div class="assistant-island" data-copilotkit>
    <CopilotKitStyles />
    <ExoChat :endpoint="endpoint" title="外骨骼助手" />
  </div>
</template>

<style scoped>
.assistant-island {
  display: flex;
  flex-direction: column;
  max-height: 60vh;
  overflow: auto;
}
</style>
