<script setup lang="ts">
/**
 * 新对话壳入口：CopilotKit Provider（agent/thread 单一来源）+ 自研外壳。
 * 宿主只挂这一个组件；线程由 CopilotKit config store 拥有，不在这里另存一份。
 */
import { CopilotChatConfigurationProvider, CopilotKitProvider } from "@copilotkit/vue";
import ExoAssistantShell from "./ExoAssistantShell.vue";

const props = withDefaults(
  defineProps<{
    runtimeUrl?: string;
    agentId?: string;
    title?: string;
    headers?: Record<string, string>;
    wsUrl?: string;
    tts?: boolean;
    showVoiceBar?: boolean;
  }>(),
  {
    runtimeUrl: "/agui",
    agentId: "exo",
    title: "外骨骼助手",
    tts: true,
    showVoiceBar: true,
  },
);
</script>

<template>
  <CopilotKitProvider
    :runtime-url="props.runtimeUrl"
    :headers="props.headers"
    :enable-inspector="false"
    :inject-styles="false"
  >
    <CopilotChatConfigurationProvider :agent-id="props.agentId">
      <ExoAssistantShell
        :agent-id="props.agentId"
        :title="props.title"
        :ws-url="props.wsUrl"
        :tts="props.tts"
        :show-voice-bar="props.showVoiceBar"
      >
        <template v-if="$slots.header" #header="scope">
          <slot name="header" v-bind="scope" />
        </template>
        <template v-if="$slots.toolbar" #toolbar="scope">
          <slot name="toolbar" v-bind="scope" />
        </template>
      </ExoAssistantShell>
    </CopilotChatConfigurationProvider>
  </CopilotKitProvider>
</template>
