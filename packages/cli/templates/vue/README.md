# ExoChat 脚手架（Vue）

本目录由 `@exoskeleton/cli` 生成，只包含**展示层**：会话连接、状态机、消息 reducer、
工具/审批卡片模型、重连、错误映射与 i18n 都在依赖 `@exoskeleton/ui-core` 里。
升级依赖即可获得核心修复，不需要改这里的组件。

## 安装依赖

```bash
pnpm add @exoskeleton/ui-core @exoskeleton/ui-vue
```

（CLI 会按你的锁文件检测 pnpm / yarn / npm / bun，并打印对应命令。）

## 使用

```vue
<script setup lang="ts">
import ExoChat from "./exo-ui/ExoChat.vue";
</script>

<template>
  <ExoChat />
</template>
```

配置在 `exo-ui.config.ts`：

- `endpoint`：默认 `/agui/agent/exo/run`，必须与页面同源（gateway 的 `/agui`）。
- `locale`：`zh-CN`（默认）或 `en`。
- `title`：面板标题。

## 换肤

只改 `theme.css` 里的 CSS 变量（`.exo-chat { --exo-*: … }`）。组件内部没有硬编码颜色，
所有颜色/圆角/间距都通过 `var(--exo-*)` 取值。不要在组件里加 `!important` 或深层选择器。

## 框架支持

- Vue 3：已交付（`@exoskeleton/ui-vue`）。
- Angular：**未验证，本期不交付**；不存在 `ui-angular` 包，也没有 Angular 示例。
  不要把 Vue 的验证结论套到 Angular 上。

## 生成器

文件头包含生成器版本；需要重新生成时加 `--force` 覆盖，默认遇到同名文件会停下。
