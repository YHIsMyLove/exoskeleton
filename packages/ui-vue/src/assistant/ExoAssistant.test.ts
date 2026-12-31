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
  context: Array<{ description?: string; value?: string }>;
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

const MULTI_INTERRUPTS: Interrupt[] = [
  ...APPROVAL_INTERRUPTS,
  {
    id: "tok-2",
    reason: "tool_approval",
    message: "需要确认：新增图层",
    toolCallId: "call-2",
    metadata: { operation: "layer_add", level: "destructive" },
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
  control: {
    holdResume: boolean;
    resumeRelease: (() => void) | null;
  } = { holdResume: false, resumeRelease: null };

  constructor() {
    super({ agentId: "exo", description: "ui-vue shell test agent" });
  }

  clone(): this {
    const next = super.clone() as this;
    next.runs = this.runs;
    next.control = this.control;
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
        context: (input.context ?? []).map((entry) => ({
          description: entry.description,
          value: entry.value,
        })),
      });
      started();
      if (input.resume !== undefined && input.resume.length > 0) {
        const entries = input.resume;
        const finishResume = (): void => {
          for (const entry of entries) {
            subscriber.next({
              type: "TOOL_CALL_RESULT",
              messageId: `resume-${entry.interruptId}`,
              toolCallId: entry.interruptId === "tok-2" ? "call-2" : "call-1",
              content: entry.status === "cancelled" ? "REJECTED: 用户拒绝执行" : "APPROVED: ok",
              role: "tool",
            } as BaseEvent);
          }
          finished();
          subscriber.complete();
        };
        if (this.control.holdResume) {
          let released = false;
          const release = (): void => {
            if (released) return;
            released = true;
            this.control.resumeRelease = null;
            if (subscriber.closed) return;
            finishResume();
          };
          this.control.resumeRelease = release;
          return () => {
            this.control.resumeRelease = null;
          };
        }
        finishResume();
        return;
      }
      if (text.includes("genui unknown activity")) {
        subscriber.next({
          type: "ACTIVITY_SNAPSHOT",
          messageId: "act-unknown-1",
          activityType: "mystery-activity",
          content: { hello: "world" },
          replace: true,
        } as BaseEvent);
        finished();
        subscriber.complete();
        return;
      }
      if (text.includes("genui unknown component")) {
        const fence = [
          "渲染失败也不该中断对话：",
          '```ui language="text/vnd.a2ui-express"',
          'root = NoSuchComponent(text="x")',
          "```",
        ].join("\n");
        subscriber.next({
          type: "TEXT_MESSAGE_START",
          messageId: "msg-gen-bad",
          role: "assistant",
        } as BaseEvent);
        subscriber.next({
          type: "TEXT_MESSAGE_CONTENT",
          messageId: "msg-gen-bad",
          delta: fence,
        } as BaseEvent);
        subscriber.next({ type: "TEXT_MESSAGE_END", messageId: "msg-gen-bad" } as BaseEvent);
        finished();
        subscriber.complete();
        return;
      }
      if (text.includes("genui")) {
        const fence = [
          "这是地图概览：",
          '```ui language="text/vnd.a2ui-express"',
          'root = Column(children=[Title(text="外骨骼地图概览"), Map(markers=[{label: "上海", lat: 31.2304, lng: 121.4737, category: "城市"}], center={lat: 31.2304, lng: 121.4737}), Table(columns=["能力", "类型"], rows=[["zoom_in", "mutation"]])])',
          "```",
        ].join("\n");
        subscriber.next({
          type: "TEXT_MESSAGE_START",
          messageId: "msg-gen-1",
          role: "assistant",
        } as BaseEvent);
        subscriber.next({
          type: "TEXT_MESSAGE_CONTENT",
          messageId: "msg-gen-1",
          delta: fence,
        } as BaseEvent);
        subscriber.next({ type: "TEXT_MESSAGE_END", messageId: "msg-gen-1" } as BaseEvent);
        finished();
        subscriber.complete();
        return;
      }
      if (text.includes("mcp tool")) {
        subscriber.next({
          type: "TOOL_CALL_START",
          toolCallId: "call-mcp-1",
          toolCallName: "exo-cap_call_capability",
        } as BaseEvent);
        subscriber.next({
          type: "TOOL_CALL_ARGS",
          toolCallId: "call-mcp-1",
          delta: JSON.stringify({ id: "zoom_in", params: { delta: 2 } }),
        } as BaseEvent);
        subscriber.next({ type: "TOOL_CALL_END", toolCallId: "call-mcp-1" } as BaseEvent);
        subscriber.next({
          type: "TOOL_CALL_RESULT",
          messageId: "tool-result-call-mcp-1",
          toolCallId: "call-mcp-1",
          content: "ok: zoom_in",
          role: "tool",
        } as BaseEvent);
        finished();
        subscriber.complete();
        return;
      }
      if (text.includes("near miss")) {
        subscriber.next({
          type: "TOOL_CALL_START",
          toolCallId: "call-nm-1",
          toolCallName: "exo-cap_call_capability_v2",
        } as BaseEvent);
        subscriber.next({
          type: "TOOL_CALL_ARGS",
          toolCallId: "call-nm-1",
          delta: JSON.stringify({ foo: "bar" }),
        } as BaseEvent);
        subscriber.next({ type: "TOOL_CALL_END", toolCallId: "call-nm-1" } as BaseEvent);
        subscriber.next({
          type: "TOOL_CALL_RESULT",
          messageId: "tool-result-call-nm-1",
          toolCallId: "call-nm-1",
          content: "near miss result",
          role: "tool",
        } as BaseEvent);
        finished();
        subscriber.complete();
        return;
      }
      if (text.includes("tool error")) {
        subscriber.next({
          type: "TOOL_CALL_START",
          toolCallId: "call-e1",
          toolCallName: "call_capability",
        } as BaseEvent);
        subscriber.next({
          type: "TOOL_CALL_ARGS",
          toolCallId: "call-e1",
          delta: JSON.stringify({ id: "zoom_in", params: { delta: 99 } }),
        } as BaseEvent);
        subscriber.next({ type: "TOOL_CALL_END", toolCallId: "call-e1" } as BaseEvent);
        subscriber.next({
          type: "TOOL_CALL_RESULT",
          messageId: "tool-result-call-e1",
          toolCallId: "call-e1",
          content: "INVALID_PARAMS: 参数被拒绝。delta 超出范围",
          role: "tool",
        } as BaseEvent);
        finished();
        subscriber.complete();
        return;
      }
      if (text.includes("mystery")) {
        subscriber.next({
          type: "TOOL_CALL_START",
          toolCallId: "call-u1",
          toolCallName: "mystery_tool",
        } as BaseEvent);
        subscriber.next({
          type: "TOOL_CALL_ARGS",
          toolCallId: "call-u1",
          delta: JSON.stringify({ foo: "bar" }),
        } as BaseEvent);
        subscriber.next({ type: "TOOL_CALL_END", toolCallId: "call-u1" } as BaseEvent);
        subscriber.next({
          type: "TOOL_CALL_RESULT",
          messageId: "tool-result-call-u1",
          toolCallId: "call-u1",
          content: "done: mystery",
          role: "tool",
        } as BaseEvent);
        finished();
        subscriber.complete();
        return;
      }
      if (text.includes("multi")) {
        for (const no of [1, 2]) {
          subscriber.next({
            type: "TOOL_CALL_START",
            toolCallId: `call-${no}`,
            toolCallName: "call_capability",
          } as BaseEvent);
          subscriber.next({
            type: "TOOL_CALL_ARGS",
            toolCallId: `call-${no}`,
            delta: JSON.stringify({
              id: no === 1 ? "zoom_in" : "layer_add",
              params: { step: no },
            }),
          } as BaseEvent);
          subscriber.next({ type: "TOOL_CALL_END", toolCallId: `call-${no}` } as BaseEvent);
        }
        finished({ type: "interrupt", interrupts: MULTI_INTERRUPTS });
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

async function waitForToolCard(
  wrapper: VueWrapper,
  label: string,
): Promise<ReturnType<VueWrapper["find"]>> {
  return waitFor(label, () => {
    const node = wrapper.find('[data-testid="tool-card"]');
    return node.exists() && node.find('[data-testid="tool-result"]').exists() ? node : null;
  });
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

  it("工具调用：useRenderTool 渲染能力卡，显示能力名、参数与结果", async () => {
    const wrapper = await mountAssistant();
    try {
      await sendText(wrapper, "tool please");
      const card = await waitForToolCard(wrapper, "tool card");
      expect(card.attributes("data-tool-kind")).toBe("capability");
      expect(card.attributes("data-tool-id")).toBe("call-1");
      expect(card.find('[data-testid="tool-name"]').text()).toBe("zoom_in");
      expect(card.find('[data-testid="tool-params"]').text()).toContain('"delta": 2');
      expect(card.text()).toContain("zoom_in");
      expect(card.text()).toContain("ok: zoom_in");
      expect(card.find('[data-testid="tool-status"]').text()).toBe("已完成");
    } finally {
      wrapper.unmount();
    }
  });

  it("MCP 前缀工具：exo-cap_call_capability 命中能力卡渲染", async () => {
    const wrapper = await mountAssistant();
    try {
      await sendText(wrapper, "mcp tool please");
      const card = await waitForToolCard(wrapper, "mcp capability card");
      expect(card.attributes("data-tool-kind")).toBe("capability");
      expect(card.attributes("data-tool-name")).toBe("exo-cap_call_capability");
      expect(card.find('[data-testid="tool-name"]').text()).toBe("zoom_in");
      expect(card.find('[data-testid="tool-params"]').text()).toContain('"delta": 2');
      expect(card.find('[data-testid="tool-fallback-hint"]').exists()).toBe(false);
      expect(card.find('[data-testid="tool-result"]').text()).toContain("ok: zoom_in");
      expect(card.find('[data-testid="tool-status"]').text()).toBe("已完成");
    } finally {
      wrapper.unmount();
    }
  });

  it("相似工具名不误匹配：exo-cap_call_capability_v2 仍走未知工具降级", async () => {
    const wrapper = await mountAssistant();
    try {
      await sendText(wrapper, "near miss please");
      const card = await waitForToolCard(wrapper, "near miss fallback card");
      expect(card.attributes("data-tool-kind")).toBe("unknown");
      expect(card.attributes("data-tool-name")).toBe("exo-cap_call_capability_v2");
      expect(card.find('[data-testid="tool-name"]').text()).toBe("exo-cap_call_capability_v2");
      expect(card.find('[data-testid="tool-fallback-hint"]').exists()).toBe(true);
      expect(card.find('[data-testid="tool-result"]').text()).toContain("near miss result");
    } finally {
      wrapper.unmount();
    }
  });

  it("工具错误：能力卡把错误结果标为失败并透出错误码", async () => {
    const wrapper = await mountAssistant();
    try {
      await sendText(wrapper, "tool error please");
      const card = await waitForToolCard(wrapper, "error tool card");
      expect(card.attributes("data-tool-kind")).toBe("capability");
      expect(card.find('[data-testid="tool-name"]').text()).toBe("zoom_in");
      expect(card.find('[data-testid="tool-params"]').text()).toContain('"delta": 99');
      expect(card.find('[data-testid="tool-status"]').text()).toBe("失败");
      expect(card.find('[data-testid="tool-result"]').text()).toContain("INVALID_PARAMS");
    } finally {
      wrapper.unmount();
    }
  });

  it("未知工具：默认 renderer 优雅降级，仍显示名称、原始参数与结果", async () => {
    const wrapper = await mountAssistant();
    try {
      await sendText(wrapper, "mystery please");
      const card = await waitForToolCard(wrapper, "fallback tool card");
      expect(card.attributes("data-tool-kind")).toBe("unknown");
      expect(card.find('[data-testid="tool-name"]').text()).toBe("mystery_tool");
      expect(card.find('[data-testid="tool-fallback-hint"]').exists()).toBe(true);
      expect(card.find('[data-testid="tool-params"]').text()).toContain('"foo": "bar"');
      expect(card.find('[data-testid="tool-result"]').text()).toContain("done: mystery");
    } finally {
      wrapper.unmount();
    }
  });

  it("多审批：累积展示剩余数量，逐项批准/拒绝后单次 resume 对齐 input.resume", async () => {
    const wrapper = await mountAssistant();
    try {
      await sendText(wrapper, "multi approve");
      await waitFor(
        "two approval cards",
        () => wrapper.findAll('[data-testid="approval-card"]').length === 2,
      );
      const summary = (): ReturnType<VueWrapper["find"]> =>
        wrapper.find('[data-testid="approval-summary"]');
      expect(summary().attributes("data-remaining")).toBe("2");
      expect(summary().text()).toContain("剩余 2 项");
      const secondCard = (): ReturnType<VueWrapper["find"]> =>
        wrapper.find('[data-interrupt-id="tok-2"]');
      expect(secondCard().text()).toContain("不可撤销操作");

      await wrapper
        .find('[data-interrupt-id="tok-1"]')
        .find('[data-testid="approve"]')
        .trigger("click");
      await waitFor("remaining 1", () => summary().attributes("data-remaining") === "1");
      expect(wrapper.find('[data-interrupt-id="tok-1"]').attributes("data-status")).toBe(
        "approved",
      );
      expect(
        wrapper
          .find('[data-interrupt-id="tok-1"]')
          .find('[data-testid="approve"]')
          .attributes("disabled"),
      ).toBeDefined();
      expect(summary().text()).toContain("剩余 1 项");
      // 批次未全部答复前不得提前发 resume
      await sleep(60);
      expect(agent.runs.some((run) => run.resume !== undefined)).toBe(false);

      await secondCard().find('[data-testid="reject"]').trigger("click");
      const resume = await waitFor("multi resume", () =>
        agent.runs.find((run) => run.resume !== undefined),
      );
      expect(resume.resume).toEqual([
        { interruptId: "tok-1", status: "resolved", payload: { approved: true } },
        { interruptId: "tok-2", status: "cancelled" },
      ]);
      await waitFor(
        "approval cards cleared",
        () => wrapper.findAll('[data-testid="approval-card"]').length === 0,
      );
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

  it("跳过确认自动 resume 进行中发新消息：旧 pending interrupt 不阻塞新 run", async () => {
    const wrapper = await mountAssistant();
    try {
      agent.control.holdResume = true;
      await wrapper.find('[data-testid="auto-approve"]').trigger("click");
      await sendText(wrapper, "approve auto");
      await waitFor("auto resume request", () => agent.control.resumeRelease);
      await waitFor(
        "approval card cleared while auto resume in flight",
        () => wrapper.find('[data-testid="approval-card"]').exists() === false,
      );

      await sendText(wrapper, "after auto");
      await waitFor(
        "second message settled",
        () =>
          wrapper.find('[data-testid="error-banner"]').exists() === true ||
          wrapper.text().includes("pong:after auto"),
        4000,
      );
      expect(wrapper.find('[data-testid="error-banner"]').exists()).toBe(false);
      await waitFor("second reply", () => wrapper.text().includes("pong:after auto"));
      const abandonedCard = wrapper.find('[data-testid="tool-card"]');
      expect(abandonedCard.exists()).toBe(true);
      expect(abandonedCard.find('[data-testid="tool-status"]').text()).toBe("失败");
      expect(abandonedCard.find('[data-testid="tool-result"]').text()).toContain("ABORTED");
    } finally {
      agent.control.holdResume = false;
      agent.control.resumeRelease?.();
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

  it("生成式 UI：```ui 栅栏经运行时中间件转为 standard-ui，渲染地图覆写/表格/标题", async () => {
    const wrapper = await mountAssistant();
    try {
      await sendText(wrapper, "genui 概览");
      await waitFor("generative ui rendered", () =>
        wrapper.find('[data-testid="exo-map-card"]').exists(),
      );
      // provider 配置生效：运行时中间件把生成式 UI 指南注入了本轮 context
      const record = await waitFor("genui run record", () =>
        agent.runs.find((one) => one.lastUserText === "genui 概览"),
      );
      expect(record.context.some((entry) => (entry.value ?? "").includes("```ui"))).toBe(true);

      const map = wrapper.find('[data-testid="exo-map-card"]');
      expect(map.text()).toContain("上海");
      expect(map.text()).toContain("31.2304");
      expect(map.find('[data-testid="exo-map-center"]').exists()).toBe(true);
      expect(wrapper.text()).toContain("外骨骼地图概览");
      expect(wrapper.text()).toContain("zoom_in");
      expect(wrapper.text()).toContain("能力");
      // 提示词外的文本仍可见，栅栏本身不裸露在正文里
      expect(wrapper.text()).toContain("这是地图概览：");
      expect(wrapper.text()).not.toContain("text/vnd.a2ui-express");
    } finally {
      wrapper.unmount();
    }
  });

  it("未知 activityType：降级卡片显示类型与原始内容，不中断对话", async () => {
    const wrapper = await mountAssistant();
    try {
      await sendText(wrapper, "genui unknown activity");
      const fallback = await waitFor("activity fallback", () => {
        const node = wrapper.find('[data-testid="activity-fallback"]');
        return node.exists() ? node : null;
      });
      expect(fallback.text()).toContain("mystery-activity");
      expect(fallback.text()).toContain('"hello": "world"');
      expect(wrapper.find('[data-testid="activity-card"]').attributes("data-activity-type")).toBe(
        "mystery-activity",
      );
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
      await waitFor("new run", () => agent.runs.find((one) => one.lastUserText === "new order"));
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

  it("未知组件：生成式 UI 栅栏解析失败时不崩，正文仍展示且可继续发送", async () => {
    const wrapper = await mountAssistant();
    try {
      await sendText(wrapper, "genui unknown component");
      await waitFor("bad genui text", () => wrapper.text().includes("渲染失败也不该中断对话"));
      await sendText(wrapper, "hello");
      await waitFor("chat alive after bad component", () => wrapper.text().includes("pong:hello"));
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
