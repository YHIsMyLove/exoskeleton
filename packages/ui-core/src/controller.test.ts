import type { BaseEvent, RunAgentInput } from "@ag-ui/core";
import { Observable, type Subscriber } from "rxjs";
import { describe, expect, it } from "vitest";
import { type AguiAgent, createExoChat } from "./controller.js";

type Script = (input: RunAgentInput, subscriber: Subscriber<BaseEvent>) => void;

class FakeAgent implements AguiAgent {
  readonly inputs: RunAgentInput[] = [];
  aborts = 0;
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

  abortRun(): void {
    this.aborts += 1;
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
const interrupted = (input: RunAgentInput): BaseEvent =>
  ({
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
  }) as BaseEvent;

const textRun =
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
  subscriber.next(interrupted(input));
  subscriber.complete();
};

let sequence = 0;
const idFactory = (): string => `id-${++sequence}`;

const create = (agent: AguiAgent, extra: { locale?: "zh-CN" | "en"; runTimeoutMs?: number } = {}) =>
  createExoChat({ agent, threadId: "thread-1", idFactory, reconnect: { attempts: 0 }, ...extra });

describe("ExoChat 控制器", () => {
  it("send：乐观插入用户消息，事件流归并后回到 idle", async () => {
    const agent = new FakeAgent([textRun("已放大")]);
    const chat = create(agent);

    await chat.send("  放大  ");

    const state = chat.getState();
    expect(state.messages.map((message) => [message.role, message.content])).toEqual([
      ["user", "放大"],
      ["assistant", "已放大"],
    ]);
    expect(state.status).toBe("idle");
    expect(state.lastUserText).toBe("放大");
    expect(agent.inputs[0]?.threadId).toBe("thread-1");
    expect(agent.inputs[0]?.messages.at(-1)).toMatchObject({ role: "user", content: "放大" });
  });

  it("审批 interrupted → approve 提交 resume，执行成功才标 approved", async () => {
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
    const chat = create(agent);
    await chat.send("放大");
    expect(chat.getState().status).toBe("awaiting-approval");
    expect(chat.getState().approvals[0]?.status).toBe("pending");

    await chat.approve("token-1");

    const resumeInput = agent.inputs[1];
    expect(resumeInput?.resume).toEqual([
      { interruptId: "token-1", status: "resolved", payload: {} },
    ]);
    const state = chat.getState();
    expect(state.approvals[0]?.status).toBe("approved");
    expect(state.toolCalls[0]).toMatchObject({
      id: "c1",
      status: "completed",
      result: "ok: zoom_in",
    });
    expect(state.status).toBe("idle");
    expect(state.messages.at(-1)?.content).toBe("已确认并执行：放大。");
  });

  it("reject：resume 标 cancelled，卡片标 rejected", async () => {
    const agent = new FakeAgent([
      interruptRun,
      (input, subscriber) => {
        subscriber.next(started(input));
        subscriber.next(finished(input));
        subscriber.complete();
      },
    ]);
    const chat = create(agent);
    await chat.send("放大");
    await chat.reject("token-1");

    expect(agent.inputs[1]?.resume).toEqual([{ interruptId: "token-1", status: "cancelled" }]);
    expect(chat.getState().approvals[0]?.status).toBe("rejected");
  });

  it("首帧前断线按指数退避重连；已出事件则不重发", async () => {
    const agent = new FakeAgent([
      (_input, subscriber) => subscriber.error(new Error("fetch failed")),
      textRun("重连成功"),
    ]);
    const chat = createExoChat({
      agent,
      threadId: "thread-1",
      idFactory,
      reconnect: { attempts: 1, baseDelayMs: 1 },
    });

    await chat.send("放大");

    expect(agent.inputs).toHaveLength(2);
    expect(chat.getState().status).toBe("idle");
    expect(chat.getState().messages.at(-1)?.content).toBe("重连成功");
  });

  it("重连耗尽 → NETWORK 错误；retry 换新 runId 重发", async () => {
    const agent = new FakeAgent([
      (_input, subscriber) => subscriber.error(new Error("fetch failed")),
      textRun("第二次成功"),
    ]);
    const chat = create(agent);
    await chat.send("放大");
    expect(chat.getState().status).toBe("error");
    expect(chat.getState().error?.code).toBe("NETWORK");

    await chat.retry();
    expect(agent.inputs).toHaveLength(2);
    expect(agent.inputs[1]?.runId).not.toBe(agent.inputs[0]?.runId);
    expect(chat.getState().status).toBe("idle");
  });

  it("超时与未收到 RUN_FINISHED 都落到 error", async () => {
    const slow = new FakeAgent([() => undefined]);
    const timedOut = create(slow, { runTimeoutMs: 5 });
    await timedOut.send("放大");
    expect(timedOut.getState().error?.code).toBe("TIMEOUT");

    const truncated = new FakeAgent([
      (input, subscriber) => {
        subscriber.next(started(input));
        subscriber.complete();
      },
    ]);
    const chat = create(truncated);
    await chat.send("放大");
    expect(chat.getState().error?.code).toBe("STREAM_INCOMPLETE");
  });

  it("有待审批时 send 不发起新 run；newThread 清空状态", async () => {
    const agent = new FakeAgent([interruptRun]);
    const chat = create(agent);
    await chat.send("放大");
    await chat.send("再放大");
    expect(agent.inputs).toHaveLength(1);
    expect(chat.getState().messages).toHaveLength(1);

    chat.newThread();
    expect(chat.getState().messages).toHaveLength(0);
    expect(chat.getState().threadId).not.toBe("thread-1");
  });

  it("正常 run 的启动/完成不会误调 abortRun", async () => {
    const textWithId =
      (id: string, text: string): Script =>
      (input, subscriber) => {
        subscriber.next(started(input));
        subscriber.next({
          type: "TEXT_MESSAGE_START",
          messageId: id,
          role: "assistant",
        } as BaseEvent);
        subscriber.next({ type: "TEXT_MESSAGE_CONTENT", messageId: id, delta: text } as BaseEvent);
        subscriber.next({ type: "TEXT_MESSAGE_END", messageId: id } as BaseEvent);
        subscriber.next(finished(input));
        subscriber.complete();
      };
    const agent = new FakeAgent([textWithId("m1", "一"), textWithId("m2", "二")]);
    const chat = create(agent);

    await chat.send("第一条");
    await chat.send("第二条");

    const lastAssistant = chat
      .getState()
      .messages.filter((message) => message.role === "assistant")
      .at(-1);
    expect(lastAssistant?.content).toBe("二");
    expect(agent.aborts).toBe(0);
  });

  it("abort：取消进行中的 run、冻结流式消息，并可立即发新命令", async () => {
    const streaming: Script = (input, subscriber) => {
      subscriber.next(started(input));
      subscriber.next({
        type: "TEXT_MESSAGE_START",
        messageId: "m1",
        role: "assistant",
      } as BaseEvent);
      subscriber.next({
        type: "TEXT_MESSAGE_CONTENT",
        messageId: "m1",
        delta: "部分回复",
      } as BaseEvent);
    };
    const secondRun: Script = (input, subscriber) => {
      subscriber.next(started(input));
      subscriber.next({
        type: "TEXT_MESSAGE_START",
        messageId: "m2",
        role: "assistant",
      } as BaseEvent);
      subscriber.next({
        type: "TEXT_MESSAGE_CONTENT",
        messageId: "m2",
        delta: "已定位",
      } as BaseEvent);
      subscriber.next({ type: "TEXT_MESSAGE_END", messageId: "m2" } as BaseEvent);
      subscriber.next(finished(input));
      subscriber.complete();
    };
    const agent = new FakeAgent([streaming, secondRun]);
    const chat = create(agent);

    const first = chat.send("放大");
    expect(chat.getState().status).toBe("streaming");
    chat.abort();
    await first;

    const aborted = chat.getState();
    expect(aborted.status).toBe("idle");
    expect(aborted.error).toBeNull();
    expect(aborted.messages.find((message) => message.role === "assistant")).toMatchObject({
      content: "部分回复",
      status: "done",
    });
    expect(agent.aborts).toBeGreaterThan(0);

    await chat.send("定位北京");
    const secondReply = chat
      .getState()
      .messages.filter((message) => message.role === "assistant")
      .at(-1);
    // 第二轮用新 messageId（真实 AG-UI 每次 run 的 messageId 不同）
    expect(secondReply).toMatchObject({ id: "m2", content: "已定位" });
  });

  it("abort：拒绝待审批操作，随后可以发送新命令", async () => {
    const agent = new FakeAgent([interruptRun, textRun("新命令完成")]);
    const chat = create(agent);
    await chat.send("放大");
    expect(chat.getState().status).toBe("awaiting-approval");

    chat.abort();
    const aborted = chat.getState();
    expect(aborted.status).toBe("idle");
    expect(aborted.approvals.every((approval) => approval.status === "rejected")).toBe(true);

    await chat.send("换个底图");
    expect(chat.getState().messages.at(-1)?.content).toBe("新命令完成");
  });

  it("setLocale 重新本地化当前错误", async () => {
    const agent = new FakeAgent([
      (_input, subscriber) => {
        subscriber.next({
          type: "RUN_ERROR",
          message: "boom",
          code: "AGUI_RUN_FAILED",
        } as BaseEvent);
        subscriber.complete();
      },
    ]);
    const chat = create(agent);
    await chat.send("放大");
    expect(chat.getState().error?.message).toContain("本轮对话失败");

    chat.setLocale("en");
    expect(chat.getState().error?.message).toBe("This turn failed");
  });

  it("setAutoApprove：旧后端的 pending 审批自动提交 resume 并执行", async () => {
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
    const chat = create(agent);
    chat.setAutoApprove(true);
    expect(chat.getState().autoApprove).toBe(true);

    await chat.send("放大");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(agent.inputs[1]?.resume).toEqual([
      { interruptId: "token-1", status: "resolved", payload: { auto: true } },
    ]);
    const state = chat.getState();
    expect(state.autoApprove).toBe(true);
    expect(state.approvals[0]?.status).toBe("approved");
    expect(state.status).toBe("idle");
    expect(state.messages.at(-1)?.content).toBe("已自动确认并执行：放大。");
  });

  it("resume 流式返回了模型总结时，不再重复本地拼接审批结果消息", async () => {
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
        subscriber.next({
          type: "TEXT_MESSAGE_START",
          messageId: "m-sum",
          role: "assistant",
        } as BaseEvent);
        subscriber.next({
          type: "TEXT_MESSAGE_CONTENT",
          messageId: "m-sum",
          delta: "地图已经放大了 2 级。",
        } as BaseEvent);
        subscriber.next({ type: "TEXT_MESSAGE_END", messageId: "m-sum" } as BaseEvent);
        subscriber.next(finished(input));
        subscriber.complete();
      },
    ]);
    const chat = create(agent);
    await chat.send("放大");
    const approval = chat.getState().approvals[0];
    expect(approval).toBeDefined();
    await chat.approve(approval?.id ?? "token-1");

    const last = chat.getState().messages.at(-1);
    expect(last?.content).toBe("地图已经放大了 2 级。");
    expect(chat.getState().messages.at(-2)?.content).not.toContain("已确认并执行：放大");
  });

  it("setAutoApprove 关闭时恢复人工确认，不自动提交 resume", async () => {
    const agent = new FakeAgent([interruptRun]);
    const chat = create(agent);
    chat.setAutoApprove(true);
    chat.setAutoApprove(false);

    await chat.send("放大");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(chat.getState().autoApprove).toBe(false);
    expect(chat.getState().approvals[0]?.status).toBe("pending");
    expect(agent.inputs).toHaveLength(1);
    expect(agent.inputs[0]?.forwardedProps).toEqual({});
  });
});
