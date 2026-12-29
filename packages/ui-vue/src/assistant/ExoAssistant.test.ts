// @vitest-environment happy-dom
/**
 * 新壳接入实测：真实 @copilotkit/vue + @copilotkit/runtime（rc.84）本地 HTTP，
 * 验证发送/流式消息、工具卡、审批 interrupt/resume、跳过确认、新会话线程切换。
 */
import http from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { AbstractAgent } from "@ag-ui/client";
import type { BaseEvent, Interrupt, ResumeEntry, RunAgentInput } from "@ag-ui/core";
import { CopilotKitRuntime, InMemoryAgentRunner } from "@copilotkit/runtime";
import { createCopilotKitNodeListener } from "@copilotkit/runtime/node";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { Observable } from "rxjs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { defineComponent, h } from "vue";
import type { VoiceChatPort } from "../voice/port.js";
import ExoAssistant from "./ExoAssistant.vue";

interface RunRecord {
  threadId: string;
  lastUserText: string;
  resume?: ResumeEntry[];
}

const APPROVAL_INTERRUPTS: Interrupt[] = [
  {
    id: "tok-1",
    reason: "tool_approval",
    message: "需要确认：放大地图",
    toolCallId: "call-1",
    metadata: { operation: "zoom_in", level: "write" },
  },
];

function lastUserText(messages: unknown): string {
  if (!Array.isArray(messages)) return "";
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index] as { role?: string; content?: unknown } | undefined;
    if (message?.role !== "user") continue;
    if (typeof message.content === "string") return message.content.trim();
    return "";
  }
  return "";
}

class TestAgent extends AbstractAgent {
  runs: RunRecord[] = [];

  constructor() {
    super({ agentId: "exo", description: "ui-vue shell test agent" });
  }

  clone(): this {
    const next = super.clone() as this;
    next.runs = this.runs;
    return next;
  }

  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      const started = (): void => {
        subscriber.next({
          type: "RUN_STARTED",
          threadId: input.threadId,
          runId: input.runId,
        } as BaseEvent);
      };
      const finished = (outcome: unknown = { type: "success" }): void => {
        subscriber.next({
          type: "RUN_FINISHED",
          threadId: input.threadId,
          runId: input.runId,
          outcome,
        } as BaseEvent);
      };
      const text = lastUserText(input.messages);
      this.runs.push({
        threadId: input.threadId,
        lastUserText: text,
        ...(input.resume === undefined ? {} : { resume: input.resume }),
      });
      started();
      if (input.resume !== undefined && input.resume.length > 0) {
        for (const entry of input.resume) {
          subscriber.next({
            type: "TOOL_CALL_RESULT",
            messageId: `resume-${entry.interruptId}`,
            toolCallId: "call-1",
            content: entry.status === "cancelled" ? "REJECTED: 用户拒绝执行" : "APPROVED: ok",
            role: "tool",
          } as BaseEvent);
        }
        finished();
        subscriber.complete();
        return;
      }
      if (text.includes("tool")) {
        subscriber.next({
          type: "TOOL_CALL_START",
          toolCallId: "call-1",
          toolCallName: "call_capability",
        } as BaseEvent);
        subscriber.next({
          type: "TOOL_CALL_ARGS",
          toolCallId: "call-1",
          delta: JSON.stringify({ id: "zoom_in", params: { delta: 2 } }),
        } as BaseEvent);
        subscriber.next({ type: "TOOL_CALL_END", toolCallId: "call-1" } as BaseEvent);
        subscriber.next({
          type: "TOOL_CALL_RESULT",
          messageId: "tool-result-call-1",
          toolCallId: "call-1",
          content: "ok: zoom_in",
          role: "tool",
        } as BaseEvent);
        finished();
        subscriber.complete();
        return;
      }
      if (text.includes("approve")) {
        subscriber.next({
          type: "TOOL_CALL_START",
          toolCallId: "call-1",
          toolCallName: "call_capability",
        } as BaseEvent);
        subscriber.next({
          type: "TOOL_CALL_ARGS",
          toolCallId: "call-1",
          delta: JSON.stringify({ id: "zoom_in", params: { delta: 2 } }),
        } as BaseEvent);
        subscriber.next({ type: "TOOL_CALL_END", toolCallId: "call-1" } as BaseEvent);
        finished({ type: "interrupt", interrupts: APPROVAL_INTERRUPTS });
        subscriber.complete();
        return;
      }
      subscriber.next({
        type: "TEXT_MESSAGE_START",
        messageId: "msg-a",
        role: "assistant",
      } as BaseEvent);
      subscriber.next({
        type: "TEXT_MESSAGE_CONTENT",
        messageId: "msg-a",
        delta: `pong:${text}`,
      } as BaseEvent);
      subscriber.next({ type: "TEXT_MESSAGE_END", messageId: "msg-a" } as BaseEvent);
      finished();
      subscriber.complete();
    });
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor<T>(
  label: string,
  probe: () => T | undefined | null | false,
  timeoutMs = 8000,
): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error(`waitFor timeout: ${label}`);
    await sleep(20);
    await flushPromises();
  }
}

let server: http.Server;
let baseUrl = "";
let agent: TestAgent;

beforeAll(async () => {
  agent = new TestAgent();
  const runtime = new CopilotKitRuntime({
    agents: { exo: agent },
    runner: new InMemoryAgentRunner({ onConcurrentRun: "supersede" }),
  });
  const listener = createCopilotKitNodeListener({
    runtime,
    basePath: "/agui",
    cors: true,
    activateChannels: false,
  });
  server = http.createServer((req, res) => {
    void listener(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
});

beforeEach(() => {
  agent.runs.length = 0;
});

async function mountAssistant(): Promise<VueWrapper> {
  const wrapper = mount(ExoAssistant, {
    props: { runtimeUrl: `${baseUrl}/agui`, showVoiceBar: false, title: "外骨骼助手" },
    attachTo: document.body,
  });
  await waitFor(
    "assistant ready",
    () => wrapper.find('[data-testid="composer"]').attributes("disabled") === undefined,
  );
  return wrapper;
}

const threadIdOf = (wrapper: VueWrapper): string =>
  wrapper.find('[data-testid="exo-assistant"]').attributes("data-thread-id") ?? "";

async function sendText(wrapper: VueWrapper, text: string): Promise<void> {
  await wrapper.find('[data-testid="composer"]').setValue(text);
  await wrapper.find("form").trigger("submit");
}

describe("ExoAssistant（CopilotKit 内盒 + 自研外壳）", () => {
  it("版本线：@copilotkit/vue 精确锁 2.0.0-rc.84", () => {
    const require = createRequire(import.meta.url);
    const pkg = require("@copilotkit/vue/package.json") as { version: string };
    expect(pkg.version).toBe("2.0.0-rc.84");
  });

  it("发送消息：CopilotKit runAgent 走 /agui，流式文本落到自研气泡，线程来自 CopilotKit", async () => {
    const wrapper = await mountAssistant();
    try {
      const threadId = threadIdOf(wrapper);
      expect(threadId).not.toBe("");
      await sendText(wrapper, "hello");
      await waitFor("reply", () =>
        wrapper
          .findAll('[data-testid="message-assistant"]')
          .some((node) => node.text().includes("pong:hello")),
      );
      expect(wrapper.find('[data-testid="message-user"]').text()).toContain("hello");
      const record = await waitFor("run record", () =>
        agent.runs.find((one) => one.lastUserText === "hello"),
      );
      expect(record.threadId).toBe(threadId);
    } finally {
      wrapper.unmount();
    }
  });

  it("工具调用：工具卡显示能力名、参数与结果", async () => {
    const wrapper = await mountAssistant();
    try {
      await sendText(wrapper, "tool please");
      const card = await waitFor("tool card", () => {
        const node = wrapper.find('[data-testid="tool-card"]');
        return node.exists() ? node : null;
      });
      expect(card.text()).toContain("zoom_in");
      expect(card.text()).toContain("ok: zoom_in");
      expect(card.text()).toContain("已完成");
    } finally {
      wrapper.unmount();
    }
  });

  it("审批批准：interrupt → 审批卡 → resolve({approved:true}) 标准 resume wire → 卡片消失", async () => {
    const wrapper = await mountAssistant();
    try {
      await sendText(wrapper, "approve please");
      const card = await waitFor("approval card", () => {
        const node = wrapper.find('[data-testid="approval-card"]');
        return node.exists() ? node : null;
      });
      expect(card.text()).toContain("需要确认：放大地图");
      expect(card.text()).toContain("写操作");

      await wrapper.find('[data-testid="approve"]').trigger("click");
      const resume = await waitFor("resume run", () =>
        agent.runs.find((one) => one.resume !== undefined),
      );
      expect(resume.resume).toEqual([
        { interruptId: "tok-1", status: "resolved", payload: { approved: true } },
      ]);
      await waitFor(
        "approval card cleared",
        () => wrapper.find('[data-testid="approval-card"]').exists() === false,
      );
      await waitFor("tool result", () => wrapper.text().includes("APPROVED: ok"));
    } finally {
      wrapper.unmount();
    }
  });

  it("审批拒绝：cancel → cancelled resume wire，卡片消失", async () => {
    const wrapper = await mountAssistant();
    try {
      await sendText(wrapper, "approve reject");
      await waitFor("approval card", () => wrapper.find('[data-testid="approval-card"]').exists());
      await wrapper.find('[data-testid="reject"]').trigger("click");
      const resume = await waitFor("resume run", () =>
        agent.runs.find((one) => one.resume !== undefined),
      );
      expect(resume.resume).toEqual([{ interruptId: "tok-1", status: "cancelled" }]);
      await waitFor(
        "approval card cleared",
        () => wrapper.find('[data-testid="approval-card"]').exists() === false,
      );
    } finally {
      wrapper.unmount();
    }
  });

  it("跳过确认：开启后 pending interrupt 自动带 auto:true 批准并 resume", async () => {
    const wrapper = await mountAssistant();
    try {
      const toggle = wrapper.find('[data-testid="auto-approve"]');
      expect(toggle.attributes("aria-pressed")).toBe("false");
      await toggle.trigger("click");
      expect(wrapper.find('[data-testid="auto-approve"]').attributes("aria-pressed")).toBe("true");

      await sendText(wrapper, "approve auto");
      const resume = await waitFor("auto resume", () =>
        agent.runs.find((one) => one.resume !== undefined),
      );
      expect(resume.resume).toEqual([
        { interruptId: "tok-1", status: "resolved", payload: { approved: true, auto: true } },
      ]);
      await waitFor(
        "approval card cleared",
        () => wrapper.find('[data-testid="approval-card"]').exists() === false,
      );
    } finally {
      wrapper.unmount();
    }
  });

  it("新会话：清空消息并换 thread，下一次 run 带新 threadId", async () => {
    const wrapper = await mountAssistant();
    try {
      const firstThread = threadIdOf(wrapper);
      await sendText(wrapper, "hello");
      await waitFor("first reply", () => wrapper.text().includes("pong:hello"));

      await wrapper.find('[data-testid="new-thread"]').trigger("click");
      const secondThread = await waitFor("thread changed", () => {
        const next = threadIdOf(wrapper);
        return next !== "" && next !== firstThread ? next : null;
      });
      await waitFor(
        "messages cleared",
        () => wrapper.findAll('[data-testid^="message-"]').length === 0,
      );

      await sendText(wrapper, "again");
      await waitFor("second reply", () => wrapper.text().includes("pong:again"));
      const record = await waitFor("second run record", () =>
        agent.runs.find((one) => one.lastUserText === "again"),
      );
      expect(record.threadId).toBe(secondThread);
      expect(secondThread).not.toBe(firstThread);
    } finally {
      wrapper.unmount();
    }
  });

  it("语音端口与文本共享同一 thread：voicePort.run 走当前线程，新会话后跟随新 threadId", async () => {
    const captured: { port: VoiceChatPort | null } = { port: null };
    const Host = defineComponent({
      setup() {
        return () =>
          h(
            ExoAssistant,
            { runtimeUrl: `${baseUrl}/agui`, showVoiceBar: false, title: "外骨骼助手" },
            {
              toolbar: (scope: { voice: VoiceChatPort }) => {
                captured.port = scope.voice;
                return null;
              },
            },
          );
      },
    });
    const wrapper = mount(Host, { attachTo: document.body });
    try {
      await waitFor(
        "assistant ready",
        () => wrapper.find('[data-testid="composer"]').attributes("disabled") === undefined,
      );
      const port = await waitFor("voice port", () => captured.port);
      const firstThread = threadIdOf(wrapper);
      expect(firstThread).not.toBe("");
      expect(port.threadId.value).toBe(firstThread);

      await port.run("voice hello");
      const record = await waitFor("voice run", () =>
        agent.runs.find((one) => one.lastUserText === "voice hello"),
      );
      expect(record.threadId).toBe(firstThread);
      await waitFor("voice reply visible in text transcript", () =>
        wrapper.text().includes("pong:voice hello"),
      );

      await wrapper.find('[data-testid="new-thread"]').trigger("click");
      const secondThread = await waitFor("thread changed", () => {
        const next = port.threadId.value;
        return next !== "" && next !== firstThread ? next : null;
      });
      expect(secondThread).not.toBe(firstThread);

      await port.run("voice again");
      const nextRecord = await waitFor("voice run on new thread", () =>
        agent.runs.find((one) => one.lastUserText === "voice again"),
      );
      expect(nextRecord.threadId).toBe(secondThread);
    } finally {
      wrapper.unmount();
    }
  });

  it("语音端口 latest-wins：审批挂起时 port.run 自动放弃旧审批并执行新话", async () => {
    const captured: { port: VoiceChatPort | null } = { port: null };
    const Host = defineComponent({
      setup() {
        return () =>
          h(
            ExoAssistant,
            { runtimeUrl: `${baseUrl}/agui`, showVoiceBar: false, title: "外骨骼助手" },
            {
              toolbar: (scope: { voice: VoiceChatPort }) => {
                captured.port = scope.voice;
                return null;
              },
            },
          );
      },
    });
    const wrapper = mount(Host, { attachTo: document.body });
    try {
      await waitFor(
        "assistant ready",
        () => wrapper.find('[data-testid="composer"]').attributes("disabled") === undefined,
      );
      const port = await waitFor("voice port", () => captured.port);
      await sendText(wrapper, "approve conflict");
      await waitFor("approval card", () => wrapper.find('[data-testid="approval-card"]').exists());
      expect(port.state.value.status).toBe("awaiting-approval");

      await port.run("new order");
      await waitFor("new run", () =>
        agent.runs.find((one) => one.lastUserText === "new order"),
      );
      expect(agent.runs.some((one) => one.resume !== undefined)).toBe(false);
      await waitFor(
        "approval cleared",
        () => wrapper.find('[data-testid="approval-card"]').exists() === false,
      );
      await waitFor("reply visible", () => wrapper.text().includes("pong:new order"));
    } finally {
      wrapper.unmount();
    }
  });

  it("审批挂起时新会话：旧 interrupt 不带入新线程，新线程可继续对话", async () => {
    const wrapper = await mountAssistant();
    try {
      await sendText(wrapper, "approve stale");
      await waitFor("approval card", () => wrapper.find('[data-testid="approval-card"]').exists());

      await wrapper.find('[data-testid="new-thread"]').trigger("click");
      await waitFor(
        "approval card cleared",
        () => wrapper.find('[data-testid="approval-card"]').exists() === false,
      );
      expect(wrapper.text()).not.toContain("需要确认：放大地图");

      await sendText(wrapper, "hello");
      await waitFor("reply after switch", () => wrapper.text().includes("pong:hello"));
    } finally {
      wrapper.unmount();
    }
  });
});
