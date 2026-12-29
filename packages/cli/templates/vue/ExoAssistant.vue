<script setup lang="ts">
/**
 * 自研外壳入口：CopilotKit 内盒 + @exoskeleton/ui-vue 的 ExoAssistant。
 * 这个文件可以随便改布局与插槽；不要把 CopilotKit agent/run 逻辑复制进来。
 */
import { ExoAssistant } from "@exoskeleton/ui-vue";
import "./theme.css";
import { exoUiConfig } from "./exo-ui.config";

const { runtimeUrl, agentId, title } = exoUiConfig;
</script>

<template>
  <ExoAssistant :runtime-url="runtimeUrl" :agent-id="agentId" :title="title" />
</template>
