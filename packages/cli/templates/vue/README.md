# ExoAssistant 脚手架（Vue）

本目录由 `@exoskeleton/cli` 生成，只包含**自研外壳入口**：CopilotKit 内盒（agent/thread、
消息流、工具与审批 interrupt）和主题/语音条都在依赖 `@exoskeleton/ui-vue` 里。
升级依赖即可获得核心修复，不需要改这里的组件。

## 安装依赖

```bash
pnpm add @exoskeleton/ui-vue
```

（CLI 会按你的锁文件检测 pnpm / yarn / npm / bun，并打印对应命令。）

## 使用

```vue
<script setup lang="ts">
import ExoAssistant from "./exo-ui/ExoAssistant.vue";
</script>

<template>
  <ExoAssistant />
</template>
```

配置在 `exo-ui.config.ts`：

- `runtimeUrl`：默认 `/agui`，必须与页面同源（gateway 的 CopilotKit runtime 入口）。
- `agentId`：默认 `exo`，与 gateway 注册的 AG-UI agent 一致。
- `title`：面板标题。

## 换肤

只改 `theme.css` 里的 CSS 变量（`.exo-assistant { --exo-*: … }`）。组件内部没有硬编码颜色，
所有颜色/圆角/间距都通过 `var(--exo-*)` 取值。不要在组件里加 `!important` 或深层选择器。

## 框架支持

- Vue 3：已交付（`@exoskeleton/ui-vue`，依赖 `@copilotkit/vue`）。
- Angular：**未验证，本期不交付**；不存在 `ui-angular` 包，也没有 Angular 示例。
  不要把 Vue 的验证结论套到 Angular 上。

## 生成器

文件头包含生成器版本；需要重新生成时加 `--force` 覆盖，默认遇到同名文件会停下。
