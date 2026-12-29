import type { BaseEvent, RunAgentInput } from "@ag-ui/core";
import type { AguiAgent } from "@exoskeleton/ui-core";
import { flushPromises, mount } from "@vue/test-utils";
import { Observable, type Subscriber } from "rxjs";
import { describe, expect, it } from "vitest";
import ExoChat from "./ExoChat.vue";

type Script = (input: RunAgentInput, subscriber: Subscriber<BaseEvent>) => void;

class FakeAgent implements AguiAgent {
  readonly inputs: RunAgentInput[] = [];
  private readonly scripts: Script[];

  constructor(scripts: Script[]) {
    this.scripts = [...scripts];
  }

  run(input: RunAgentInput): Observable<BaseEvent> {
    this.inputs.push(input);
    const script = this.scripts.shift() ?? ((_input, subscriber) => subscriber.complete());
    return new Observable<BaseEvent>((subscriber) => {
      script(input, subscriber);
    });
  }
}

const started = (input: RunAgentInput): BaseEvent =>
  ({ type: "RUN_STARTED", threadId: input.threadId, runId: input.runId }) as BaseEvent;
const finished = (input: RunAgentInput): BaseEvent =>
  ({
    type: "RUN_FINISHED",
    threadId: input.threadId,
    runId: input.runId,
    outcome: { type: "success" },
  }) as BaseEvent;

const toolRun =
  (text: string): Script =>
  (input, subscriber) => {
    subscriber.next(started(input));
    subscriber.next({
      type: "TEXT_MESSAGE_START",
      messageId: "m1",
      role: "assistant",
    } as BaseEvent);
    subscriber.next({ type: "TEXT_MESSAGE_CONTENT", messageId: "m1", delta: text } as BaseEvent);
    subscriber.next({ type: "TEXT_MESSAGE_END", messageId: "m1" } as BaseEvent);
    subscriber.next({
      type: "TOOL_CALL_START",
      toolCallId: "c1",
      toolCallName: "call_capability",
    } as BaseEvent);
    subscriber.next({
      type: "TOOL_CALL_ARGS",
      toolCallId: "c1",
      delta: '{"id":"zoom_in","params":{"delta":2}}',
    } as BaseEvent);
    subscriber.next({ type: "TOOL_CALL_END", toolCallId: "c1" } as BaseEvent);
    subscriber.next({
      type: "TOOL_CALL_RESULT",
      messageId: "tool-result-c1",
      toolCallId: "c1",
      content: "ok: zoom_in",
      role: "tool",
    } as BaseEvent);
    subscriber.next(finished(input));
    subscriber.complete();
  };

const interruptRun: Script = (input, subscriber) => {
  subscriber.next(started(input));
  subscriber.next({
    type: "TOOL_CALL_START",
    toolCallId: "c1",
    toolCallName: "call_capability",
  } as BaseEvent);
  subscriber.next({
    type: "RUN_FINISHED",
    threadId: input.threadId,
    runId: input.runId,
    outcome: {
      type: "interrupt",
      interrupts: [
        {
          id: "token-1",
          reason: "tool_approval",
          message: "需要确认：放大",
          toolCallId: "c1",
          metadata: { operation: "zoom_in", level: "write" },
        },
      ],
    },
  } as BaseEvent);
  subscriber.complete();
};

describe("ExoChat.vue", () => {
  it("能对话：输入 → 发送 → 流式文本落到 DOM", async () => {
    const agent = new FakeAgent([toolRun("已为你放大")]);
    const wrapper = mount(ExoChat, { props: { agent, locale: "zh-CN" }, attachTo: document.body });

    await wrapper.find('[data-testid="composer"]').setValue("放大");
    // happy-dom 的 element.click() 会走按钮默认行为（提交表单）；VTU 的 trigger 只派发事件。
    // 必须 attachTo，脱离文档的 form 点击不会触发 submit。
    (wrapper.find('[data-testid="send"]').element as HTMLElement).click();
    await flushPromises();

    const messages = wrapper.findAll('[data-testid^="message-"]');
    expect(messages.map((node) => node.text())).toEqual(["放大", "已为你放大"]);
    expect(agent.inputs[0]?.messages.at(-1)).toMatchObject({ role: "user", content: "放大" });
  });

  it("能显示工具卡片（参数与结果）", async () => {
    const agent = new FakeAgent([toolRun("已为你放大")]);
    const wrapper = mount(ExoChat, { props: { agent }, attachTo: document.body });

    await wrapper.find('[data-testid="composer"]').setValue("放大");
    // happy-dom 的 element.click() 会走按钮默认行为（提交表单）；VTU 的 trigger 只派发事件。
    // 必须 attachTo，脱离文档的 form 点击不会触发 submit。
    (wrapper.find('[data-testid="send"]').element as HTMLElement).click();
    await flushPromises();

    const card = wrapper.find('[data-testid="tool-card"]');
    expect(card.exists()).toBe(true);
    expect(card.text()).toContain("zoom_in");
    expect(card.text()).toContain("ok: zoom_in");
    expect(card.text()).toContain("已完成");
  });

  it("能点审批并继续执行：approve → resume → 卡片标已批准", async () => {
    const agent = new FakeAgent([
      interruptRun,
      (input, subscriber) => {
        subscriber.next(started(input));
        subscriber.next({
          type: "TOOL_CALL_RESULT",
          messageId: "tool-result-c1",
          toolCallId: "c1",
          content: "ok: zoom_in",
          role: "tool",
        } as BaseEvent);
        subscriber.next(finished(input));
        subscriber.complete();
      },
    ]);
    const wrapper = mount(ExoChat, { props: { agent }, attachTo: document.body });

    await wrapper.find('[data-testid="composer"]').setValue("放大");
    // happy-dom 的 element.click() 会走按钮默认行为（提交表单）；VTU 的 trigger 只派发事件。
    // 必须 attachTo，脱离文档的 form 点击不会触发 submit。
    (wrapper.find('[data-testid="send"]').element as HTMLElement).click();
    await flushPromises();

    expect(wrapper.find('[data-testid="approval-card"]').text()).toContain("需要确认：放大");
    await wrapper.find('[data-testid="approve"]').trigger("click");
    await flushPromises();

    expect(agent.inputs[1]?.resume).toEqual([
      { interruptId: "token-1", status: "resolved", payload: {} },
    ]);
    expect(wrapper.find('[data-testid="approval-decision"]').text()).toBe("已批准");
    expect(wrapper.find('[data-testid="tool-card"]').text()).toContain("ok: zoom_in");
    expect(wrapper.text()).toContain("已确认并执行：放大。");
  });

  it("跳过确认按钮：开启后 pending 审批自动批准并执行", async () => {
    const agent = new FakeAgent([
      interruptRun,
      (input, subscriber) => {
        subscriber.next(started(input));
        subscriber.next({
          type: "TOOL_CALL_RESULT",
          messageId: "tool-result-c1",
          toolCallId: "c1",
          content: "ok: zoom_in",
          role: "tool",
        } as BaseEvent);
        subscriber.next(finished(input));
        subscriber.complete();
      },
    ]);
    const wrapper = mount(ExoChat, { props: { agent, locale: "zh-CN" }, attachTo: document.body });

    const toggle = wrapper.find('[data-testid="auto-approve"]');
    expect(toggle.attributes("aria-pressed")).toBe("false");
    await toggle.trigger("click");
    expect(wrapper.find('[data-testid="auto-approve"]').attributes("aria-pressed")).toBe("true");

    await wrapper.find('[data-testid="composer"]').setValue("放大");
    (wrapper.find('[data-testid="send"]').element as HTMLElement).click();
    await flushPromises();

    expect(agent.inputs[1]?.resume).toEqual([
      { interruptId: "token-1", status: "resolved", payload: { auto: true } },
    ]);
    expect(wrapper.find('[data-testid="approval-decision"]').text()).toBe("已批准");
    expect(wrapper.find('[data-testid="tool-card"]').text()).toContain("ok: zoom_in");
    expect(wrapper.text()).toContain("已自动确认并执行：放大。");
  });

  it("拒绝后卡片标已拒绝，且不再发起执行", async () => {
    const agent = new FakeAgent([
      interruptRun,
      (input, subscriber) => {
        subscriber.next(started(input));
        subscriber.next(finished(input));
        subscriber.complete();
      },
    ]);
    const wrapper = mount(ExoChat, { props: { agent }, attachTo: document.body });

    await wrapper.find('[data-testid="composer"]').setValue("放大");
    // happy-dom 的 element.click() 会走按钮默认行为（提交表单）；VTU 的 trigger 只派发事件。
    // 必须 attachTo，脱离文档的 form 点击不会触发 submit。
    (wrapper.find('[data-testid="send"]').element as HTMLElement).click();
    await flushPromises();
    await wrapper.find('[data-testid="reject"]').trigger("click");
    await flushPromises();

    expect(agent.inputs[1]?.resume).toEqual([{ interruptId: "token-1", status: "cancelled" }]);
    expect(wrapper.find('[data-testid="approval-decision"]').text()).toBe("已拒绝");
  });
});
