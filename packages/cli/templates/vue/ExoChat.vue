<script setup lang="ts">
/**
 * 展示层包装：逻辑全部在 @exoskeleton/ui-core / @exoskeleton/ui-vue 里。
 * 这个文件可以随便改布局与插槽；不要把 reducer/连接逻辑复制进来。
 */
import { ExoChat } from "@exoskeleton/ui-vue";
import "./theme.css";
import { exoUiConfig } from "./exo-ui.config";

const { endpoint, locale, title } = exoUiConfig;
</script>

<template>
  <ExoChat :endpoint="endpoint" :locale="locale" :title="title">
    <!-- 空态：按产品语气改写 -->
    <template #empty>试试「放大地图」或「定位到上海」</template>

    <!-- 审批卡片：这里示范自定义布局；approve/reject 已绑定 headless 动作 -->
    <template #approval="{ approval, approve, reject, label }">
      <article class="my-approval" :data-level="approval.level">
        <strong>{{ label("approval.title") }}</strong>
        <p>{{ approval.message }}</p>
        <code v-if="approval.operation">{{ approval.operation }}</code>
        <div v-if="approval.status === 'pending'" class="my-approval__actions">
          <button type="button" @click="approve">{{ label("approval.approve") }}</button>
          <button type="button" @click="reject">{{ label("approval.reject") }}</button>
        </div>
        <p v-else>{{ label(`approval.${approval.status}`) }}</p>
      </article>
    </template>
  </ExoChat>
</template>

<style scoped>
/* 只写布局；颜色/圆角/间距请改 theme.css 的变量 */
.my-approval {
  display: grid;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--exo-color-border);
  border-radius: var(--exo-radius-sm);
}

.my-approval[data-level="destructive"] {
  border-color: var(--exo-color-danger);
}

.my-approval__actions {
  display: flex;
  gap: 8px;
}
</style>
