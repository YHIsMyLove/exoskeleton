/**
 * M4 验证门：@copilotkit/runtime 能否挂在普通 Node http.Server 上、同进程，
 * 并接受进程内 AbstractAgent；版本锁 2.0.0-rc.75（与 @copilotkit/vue@2.0.0-rc.75 同线）。
 */
import http from "node:http";
import { createRequire } from "node:module";
import { AbstractAgent } from "@ag-ui/client";
import type { BaseEvent, RunAgentInput } from "@ag-ui/core";
import { CopilotKitRuntime } from "@copilotkit/runtime";
import { createCopilotKitNodeListener } from "@copilotkit/runtime/node";
import { Observable } from "rxjs";
import { describe, expect, it } from "vitest";

/** 进程内 agent：不连任何外部服务，直接吐一段固定 AG-UI 事件。 */
class EchoAgent extends AbstractAgent {
  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      const messageId = "msg-echo";
      subscriber.next({
        type: "RUN_STARTED",
        threadId: input.threadId,
        runId: input.runId,
      } as BaseEvent);
      subscriber.next({
        type: "TEXT_MESSAGE_START",
        messageId,
        role: "assistant",
      } as BaseEvent);
      subscriber.next({
        type: "TEXT_MESSAGE_CONTENT",
        messageId,
        delta: "hello from in-process agent",
      } as BaseEvent);
      subscriber.next({ type: "TEXT_MESSAGE_END", messageId } as BaseEvent);
      subscriber.next({
        type: "RUN_FINISHED",
        threadId: input.threadId,
        runId: input.runId,
        outcome: { type: "success" },
      } as BaseEvent);
      subscriber.complete();
    });
  }
}

const runInput = (threadId: string, runId: string): RunAgentInput =>
  ({
    threadId,
    runId,
    state: {},
    messages: [],
    tools: [],
    context: [],
    forwardedProps: {},
  }) as RunAgentInput;

/** 从 SSE 响应里取出 data: 行的 AG-UI 事件。 */
async function readEvents(response: Response): Promise<BaseEvent[]> {
  const text = await response.text();
  return text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => JSON.parse(line.slice("data:".length).trim()) as BaseEvent)
    .filter((event) => typeof (event as { type?: unknown }).type === "string");
}

describe("M4 验证门：CopilotKit Runtime 同进程挂载", () => {
  it("普通 http.Server + 进程内 AbstractAgent，SSE 事件能推到客户端", async () => {
    const runtime = new CopilotKitRuntime({ agents: { default: new EchoAgent() } });
    const listener = createCopilotKitNodeListener({
      runtime,
      basePath: "/agui",
      cors: true,
      // 验证脚本不启动任何 Channel，避免测试里开 WebSocket
      activateChannels: false,
    });

    const server = http.createServer(listener);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as { port: number };
    const base = `http://127.0.0.1:${address.port}`;

    try {
      // 只有一个监听端口：runtime 没有另起 server
      expect(server.listening).toBe(true);

      const response = await fetch(`${base}/agui/agent/default/run`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify(runInput("thread-gate", "run-gate")),
      });
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/event-stream");

      const events = await readEvents(response);
      const types = events.map((event) => event.type);
      expect(types[0]).toBe("RUN_STARTED");
      expect(types.at(-1)).toBe("RUN_FINISHED");
      expect(types).toContain("TEXT_MESSAGE_CONTENT");
      const content = events.find((event) => event.type === "TEXT_MESSAGE_CONTENT") as
        | { delta?: string }
        | undefined;
      expect(content?.delta).toBe("hello from in-process agent");

      // 同进程、无第二端口：/info 也由同一个 listener 提供
      const info = await fetch(`${base}/agui/info`);
      expect(info.status).toBe(200);
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  });

  it("版本锁：runtime rc.75 与 Vue rc.75 共用 @ag-ui/client 1.0.5", () => {
    // 两条版本线必须一致；升级任一包都要重跑本组测试
    expect(requirePackageVersion("@copilotkit/runtime")).toBe("2.0.0-rc.75");
    expect(requirePackageVersion("@ag-ui/client")).toBe("1.0.5");
    expect(requirePackageVersion("@ag-ui/core")).toBe("1.0.5");
  });
});

function requirePackageVersion(name: string): string {
  // 用 createRequire 读运行时真正解析到的版本，避免只比 package.json 声明
  const req = createRequire(import.meta.url);
  return (req(`${name}/package.json`) as { version: string }).version;
}
