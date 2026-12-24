import type { BaseEvent } from "@ag-ui/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createExoChat } from "./controller.js";
import { createHttpAgent } from "./index.js";

const encoder = new TextEncoder();

interface RunBody {
  threadId: string;
  runId: string;
}

function runEvents(body: RunBody, text: string): BaseEvent[] {
  const messageId = `m-${body.runId}`;
  return [
    { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId } as BaseEvent,
    {
      type: "TEXT_MESSAGE_START",
      messageId,
      role: "assistant",
    } as BaseEvent,
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: text } as BaseEvent,
    { type: "TEXT_MESSAGE_END", messageId } as BaseEvent,
    {
      type: "RUN_FINISHED",
      threadId: body.threadId,
      runId: body.runId,
      outcome: { type: "success" },
    } as BaseEvent,
  ];
}

function sse(events: BaseEvent[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function abortError(): Error {
  const error = new Error("signal is aborted without reason");
  error.name = "AbortError";
  return error;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createHttpAgent 真实传输", () => {
  it("首个 run 不会在 fetch 前被误 abort", async () => {
    const signals: AbortSignal[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const signal = init?.signal as AbortSignal | undefined;
      if (signal?.aborted) throw abortError();
      if (signal) signals.push(signal);
      const body = JSON.parse(String(init?.body)) as RunBody;
      return sse(runEvents(body, "已放大"));
    });
    vi.stubGlobal("fetch", fetchMock);

    const agent = createHttpAgent({ endpoint: "/agui/agent/exo/run", agentId: "exo" });
    const chat = createExoChat({ agent, reconnect: { attempts: 0 } });

    await chat.send("放大");

    const state = chat.getState();
    expect(state.status).toBe("idle");
    expect(state.messages.at(-1)?.content).toBe("已放大");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("abort 后同一 agent 再次 send 仍使用新的未中止 controller，并通知网关 stop", async () => {
    const signals: AbortSignal[] = [];
    const runBodies: RunBody[] = [];
    const stopCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("/stop/")) {
        stopCalls.push({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
        return new Response(JSON.stringify({ stopped: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      const signal = init?.signal as AbortSignal | undefined;
      if (signal?.aborted) throw abortError();
      if (signal) signals.push(signal);
      const body = JSON.parse(String(init?.body)) as RunBody;
      runBodies.push(body);
      if (signals.length === 1) {
        const started = runEvents(body, "部分回复")[0] as BaseEvent;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(started)}\n\n`));
            signal?.addEventListener(
              "abort",
              () => {
                try {
                  controller.error(abortError());
                } catch {
                  // 流已关闭
                }
              },
              { once: true },
            );
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return sse(runEvents(body, "已定位"));
    });
    vi.stubGlobal("fetch", fetchMock);

    const agent = createHttpAgent({ endpoint: "/agui/agent/exo/run", agentId: "exo" });
    const chat = createExoChat({ agent, threadId: "thread-abort", reconnect: { attempts: 0 } });

    const first = chat.send("放大");
    await vi.waitFor(() => expect(runBodies).toHaveLength(1));
    chat.abort();
    await first;
    expect(chat.getState().status).toBe("idle");
    await vi.waitFor(() => expect(stopCalls).toHaveLength(1));
    expect(stopCalls[0]?.url).toBe("/agui/agent/exo/stop/thread-abort");
    expect(stopCalls[0]?.body.runId).toBe(runBodies[0]?.runId);

    await chat.send("定位北京");
    expect(chat.getState().status).toBe("idle");
    expect(chat.getState().messages.at(-1)?.content).toBe("已定位");
    expect(runBodies).toHaveLength(2);
    expect(signals[1]?.aborted).toBe(false);
  });

  it("正常完成后再 send 不会被上一次的 controller 拖死", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      if ((init?.signal as AbortSignal | undefined)?.aborted) throw abortError();
      const body = JSON.parse(String(init?.body)) as RunBody;
      return sse(runEvents(body, "收到"));
    });
    vi.stubGlobal("fetch", fetchMock);

    const agent = createHttpAgent({ endpoint: "/agui/agent/exo/run", agentId: "exo" });
    const chat = createExoChat({ agent, reconnect: { attempts: 0 } });

    await chat.send("第一条");
    await chat.send("第二条");

    expect(chat.getState().status).toBe("idle");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(
      chat
        .getState()
        .messages.filter((m) => m.role === "assistant")
        .at(-1)?.content,
    ).toBe("收到");
  });
});
