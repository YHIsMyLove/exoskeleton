<script setup lang="ts">
import { useInterrupt } from "@copilotkit/vue";

/**
 * CopilotChat 的 #interrupt 槽读的是 core.interruptState，而该状态由 useInterrupt 写入。
 * Vue 包不会自动调用它，所以在 Provider 内挂一个空桥接组件来激活标准 AG-UI interrupt。
 */
useInterrupt({ agentId: "exo" });
</script>

<template>
  <slot />
</template>
