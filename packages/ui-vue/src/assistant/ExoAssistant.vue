<script setup lang="ts">
/**
 * 新对话壳入口：CopilotKit Provider（agent/thread 单一来源）+ 自研外壳。
 * 宿主只挂这一个组件；线程由 CopilotKit config store 拥有，不在这里另存一份。
 */
import { CopilotChatConfigurationProvider, CopilotKitProvider } from "@copilotkit/vue";
import type { GenerativeUIConfig } from "@copilotkit/vue/generative-ui";
import ExoAssistantShell from "./ExoAssistantShell.vue";
import { exoGenerativeUI } from "./generative-ui.js";

// markdown transport：模型在回复里写 ```ui language="text/vnd.a2ui-express" 栅栏，
// 由 gateway 的 CopilotKitStandardUIMiddleware 转成 standard-ui activity 并在消息内渲染。
const generativeUI: GenerativeUIConfig = { ui: exoGenerativeUI, transport: "markdown" };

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
    :generative-u-i="generativeUI"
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
