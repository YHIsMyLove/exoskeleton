<script setup lang="ts">
/**
 * 地图页的 Vue island：ExoChat 与 ExoVoiceBar 共享同一个会话实例，
 * 语音识别出的命令、文字输入、工具审批都落在同一条对话里。
 * ui-vue 以库模式发布，样式抽成独立文件，需要显式引入 theme.css（含组件 scoped 样式）。
 */
import "@exoskeleton/ui-vue/theme.css";
import { createHttpAgent, ExoChat, ExoVoiceBar, useExoChat } from "@exoskeleton/ui-vue";

const endpoint = "/agui/agent/exo/run";
const chat = useExoChat({
  agent: createHttpAgent({ endpoint, agentId: "exo" }),
});
</script>

<template>
  <div class="assistant-island">
    <ExoChat :chat="chat" title="外骨骼助手">
      <template #toolbar>
        <ExoVoiceBar :chat="chat" />
      </template>
    </ExoChat>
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
