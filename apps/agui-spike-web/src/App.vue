<script setup lang="ts">
import { HttpAgent } from "@ag-ui/client";
import {
  CopilotChat,
  CopilotKitProvider,
  type CopilotChatInterruptSlotProps,
} from "@copilotkit/vue";
import InterruptBridge from "./InterruptBridge.vue";

/**
 * 直连 AG-UI 事件源：不经过 CopilotKit Runtime，也不接模型。
 * agents__unsafe_dev_only 是 v2 官方给本地/开发 agent 的入口；
 * 生产替换为 runtime-url 指向 CopilotKit Runtime，见方案文档。
 */
const aguiUrl = __EXO_AGUI_URL__;
const agents = {
  exo: new HttpAgent({ url: aguiUrl, agentId: "exo" }),
};

type InterruptValue = {
  id: string;
  message?: string;
  reason?: string;
  toolCallId?: string;
};

/** 标准 AG-UI interrupt 的 value 就是 Interrupt 本体；这里只取 UI 要显示的字段。 */
const interruptValue = (props: CopilotChatInterruptSlotProps): InterruptValue =>
  (props.event.value ?? {}) as InterruptValue;

const decide = (props: CopilotChatInterruptSlotProps, approved: boolean) =>
  props.resolve({ approved, decidedBy: "demo-user" });
</script>

<template>
  <main class="app">
    <header class="topbar">
      <div>
        <h1>Exoskeleton · AG-UI + CopilotKit</h1>
        <p>后端事件源：{{ aguiUrl }}</p>
      </div>
      <a href="http://127.0.0.1:4099/audit" target="_blank" rel="noreferrer"
        >审计记录 ↗</a
      >
    </header>

    <section class="chat-shell" data-testid="chat-shell">
      <CopilotKitProvider :agents__unsafe_dev_only="agents" :enable-inspector="false">
        <InterruptBridge>
          <CopilotChat agent-id="exo" :throttle-ms="16">
            <template #interrupt="props">
              <article class="approval" data-testid="approval-card">
                <h2>写操作待审批</h2>
                <p data-testid="approval-message">
                  {{ interruptValue(props).message ?? "需要人工确认" }}
                </p>
                <code data-testid="approval-token"
                  >token {{ interruptValue(props).id }}</code
                >
                <div class="approval-actions">
                  <button
                    type="button"
                    data-testid="approve"
                    @click="decide(props, true)"
                  >
                    批准并执行
                  </button>
                  <button
                    type="button"
                    class="ghost"
                    data-testid="reject"
                    @click="decide(props, false)"
                  >
                    拒绝
                  </button>
                </div>
              </article>
            </template>

            <template #tool-call-remove_layer="{ name, args, status }">
              <div class="write-tool" data-testid="write-tool-call">
                <strong>写操作工具</strong>
                <code>{{ name }}</code>
                <span>{{ JSON.stringify(args) }}</span>
                <em>{{ status }}</em>
              </div>
            </template>
          </CopilotChat>
        </InterruptBridge>
      </CopilotKitProvider>
    </section>
  </main>
</template>
