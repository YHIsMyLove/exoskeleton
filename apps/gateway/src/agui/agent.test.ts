/**
 * M4 集成测试：/agui 同端口 → interrupt → 批准/拒绝 → 审计。
 * 用真 ToolRuntime + 假 Bridge/opencode 事件流，不依赖 opencode 子进程。
 */
import http from "node:http";
import type { BaseEvent } from "@ag-ui/core";
import type {
  AuditRecord,
  Bridge,
  CapabilityIndex,
  ToolRuntime,
} from "@exoskeleton/capability-mcp";
import { createToolRuntime } from "@exoskeleton/capability-mcp";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AguiClient } from "./agent.js";
import { type AguiListener, createAguiListener, handleAguiRoute, isAguiPath } from "./mount.js";

const SESSION_ID = "ses_agui_1";

const index: CapabilityIndex = {
  ids: ["zoom_in"],
  byId: new Map([
    [
      "zoom_in",
      {
        id: "zoom_in",
        name: "放大",
        params: [{ name: "delta", required: true }],
        kind: "mutation",
        source: "test",
      },
    ],
  ]),
  aliases: new Map(),
};

interface Harness {
  runtime: ToolRuntime;
  records: AuditRecord[];
  bridgeCalls: Array<{ id: string; params: Record<string, unknown> }>;
}

function createHarness(): Harness {
  const records: AuditRecord[] = [];
  const bridgeCalls: Array<{ id: string; params: Record<string, unknown> }> = [];
  const bridge: Bridge = {
    port: 0,
    call: (id, params) => {
      bridgeCalls.push({ id, params });
      return Promise.resolve({ ok: true, result: { ok: true } });
    },
    close: () => Promise.resolve(),
  };
  const runtime = createToolRuntime(bridge, index, {}, { audit: (record) => records.push(record) });
  return { runtime, records, bridgeCalls };
}

/** 假 opencode：promptAsync 时真调一次 runtime.call 拿到 NEEDS_CONFIRM，再把事件推给流。 */
function createFakeClient(runtime: ToolRuntime): AguiClient {
  let buffered: unknown[] = [];
  return {
    session: {
      create: () => Promise.resolve({ data: { id: SESSION_ID } }),
      promptAsync: async () => {
        const reply = await runtime.call({ id: "zoom_in", params: { delta: 2 } });
        const output = reply.content
          .map((part) => (part.type === "text" ? part.text : ""))
          .join("");
        buffered = [
          {
            type: "message.part.delta",
            properties: {
              sessionID: SESSION_ID,
              messageID: "msg-1",
              partID: "p1",
              field: "text",
              delta: "准备放大",
            },
          },
          {
            type: "message.part.updated",
            properties: {
              sessionID: SESSION_ID,
              part: {
                id: "part-1",
                type: "tool",
                sessionID: SESSION_ID,
                callID: "call-1",
                tool: "call_capability",
                state: {
                  status: "completed",
                  input: { id: "zoom_in", params: { delta: 2 } },
                  output,
                },
              },
            },
          },
          { type: "session.idle", properties: { sessionID: SESSION_ID } },
        ];
        return {};
      },
    },
    event: {
      subscribe: () =>
        Promise.resolve({
          stream: (async function* () {
            for (const event of buffered) yield event;
          })(),
        }),
    },
  };
}

async function readSse(response: Response): Promise<BaseEvent[]> {
  const text = await response.text();
  return text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => JSON.parse(line.slice("data:".length).trim()) as BaseEvent)
    .filter((event) => typeof (event as { type?: unknown }).type === "string");
}

function interruptIdOf(events: BaseEvent[]): string {
  const finished = events.at(-1) as
    | { outcome?: { interrupts?: Array<{ id?: string }> } }
    | undefined;
  const id = finished?.outcome?.interrupts?.[0]?.id;
  if (!id) throw new Error("RUN_FINISHED 未携带 interrupt id");
  return id;
}

interface TestServer {
  base: string;
  close: () => Promise<void>;
}

async function startServer(listener: AguiListener): Promise<TestServer> {
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (isAguiPath(pathname)) {
      handleAguiRoute(req, res, { enabled: true, listener });
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  return {
    base: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

const runBody = (suffix = "") => ({
  threadId: "thread-1",
  runId: `run-${suffix || "1"}`,
  state: {},
  messages: [{ id: "m1", role: "user", content: "放大" }],
  tools: [],
  context: [],
  forwardedProps: {},
});

let servers: TestServer[] = [];
afterEach(async () => {
  await Promise.all(servers.map((server) => server.close()));
  servers = [];
});

async function startHarness(): Promise<{ harness: Harness; server: TestServer }> {
  const harness = createHarness();
  const listener = createAguiListener({
    client: createFakeClient(harness.runtime),
    runtime: harness.runtime,
  });
  const server = await startServer(listener);
  servers.push(server);
  return { harness, server };
}

async function runOnce(server: TestServer, body: unknown): Promise<BaseEvent[]> {
  const response = await fetch(`${server.base}/agui/agent/exo/run`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  return readSse(response);
}

describe("M4 /agui 审批闭环", () => {
  it("interrupt → 批准 → 继续执行，审计留 approved + threadId", async () => {
    const { harness, server } = await startHarness();
    try {
      const first = await runOnce(server, runBody());
      expect(first[0]?.type).toBe("RUN_STARTED");
      expect(first.at(-1)?.type).toBe("RUN_FINISHED");
      const token = interruptIdOf(first);
      expect(harness.bridgeCalls).toHaveLength(0);

      const resumed = await runOnce(server, {
        ...runBody("2"),
        resume: [{ interruptId: token, status: "resolved", payload: {} }],
      });
      expect(resumed.at(-1)?.type).toBe("RUN_FINISHED");
      const result = resumed.find((event) => event.type === "TOOL_CALL_RESULT") as
        | { content?: string; toolCallId?: string }
        | undefined;
      expect(result?.toolCallId).toBe("call-1");
      expect(result?.content).toContain("ok: zoom_in");

      expect(harness.bridgeCalls).toEqual([{ id: "zoom_in", params: { delta: 2 } }]);
      const approved = harness.records.find((record) => record.decision === "approved");
      expect(approved?.operation).toBe("zoom_in");
      expect(approved?.threadId).toBe("thread-1");
      expect(approved?.actor).toEqual({ kind: "user", id: "user:thread-1" });
    } finally {
      harness.runtime.close();
    }
  });

  it("interrupt → 拒绝 → 不执行，审计留 rejected + threadId", async () => {
    const { harness, server } = await startHarness();
    try {
      const first = await runOnce(server, runBody());
      const token = interruptIdOf(first);

      const resumed = await runOnce(server, {
        ...runBody("2"),
        resume: [{ interruptId: token, status: "cancelled" }],
      });
      const result = resumed.find((event) => event.type === "TOOL_CALL_RESULT") as
        | { content?: string }
        | undefined;
      expect(result?.content).toContain("REJECTED");

      expect(harness.bridgeCalls).toHaveLength(0);
      expect(harness.records.some((record) => record.decision === "rejected")).toBe(true);
      const rejected = harness.records.find((record) => record.decision === "rejected");
      expect(rejected?.threadId).toBe("thread-1");
    } finally {
      harness.runtime.close();
    }
  });
});

describe("M4 /agui 停止与同 thread 立即重发", () => {
  it("stop 路由中止挂起的 run，随后同一 thread 可立刻发新 run", async () => {
    const sessionID = "ses-stop-1";
    const abortedSessions: string[] = [];
    let promptCalls = 0;
    let streamMode: "hang" | "finish" = "hang";
    const client: AguiClient = {
      session: {
        create: () => Promise.resolve({ data: { id: sessionID } }),
        promptAsync: () => {
          promptCalls += 1;
          return Promise.resolve({});
        },
        abort: (input: unknown) => {
          const id = (input as { path?: { id?: string } } | undefined)?.path?.id;
          if (id) abortedSessions.push(id);
          return Promise.resolve({});
        },
      },
      event: {
        subscribe: () =>
          Promise.resolve({
            stream: (async function* () {
              if (streamMode === "hang") {
                yield {
                  type: "message.part.delta",
                  properties: {
                    sessionID,
                    messageID: "msg-1",
                    partID: "p1",
                    field: "text",
                    delta: "开始",
                  },
                };
                await new Promise(() => {});
              }
              yield {
                type: "message.part.delta",
                properties: {
                  sessionID,
                  messageID: "msg-2",
                  partID: "p2",
                  field: "text",
                  delta: "新回复",
                },
              };
              yield { type: "session.idle", properties: { sessionID } };
            })(),
          }),
      },
    };
    const listener = createAguiListener({ client });
    const server = await startServer(listener);
    try {
      const controller = new AbortController();
      const firstResponse = await fetch(`${server.base}/agui/agent/exo/run`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify(runBody("stop")),
        signal: controller.signal,
      });
      expect(firstResponse.status).toBe(200);
      const reader = firstResponse.body?.getReader();
      expect(reader).toBeDefined();
      const firstChunk = await reader?.read();
      expect(firstChunk?.value?.byteLength ?? 0).toBeGreaterThan(0);
      await vi.waitFor(() => expect(promptCalls).toBe(1));

      await reader?.cancel().catch(() => undefined);
      controller.abort();
      const stopResponse = await fetch(`${server.base}/agui/agent/exo/stop/thread-1`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId: "run-stop" }),
      });
      expect(stopResponse.status).toBe(200);
      expect(await stopResponse.json()).toMatchObject({ stopped: true });
      expect(abortedSessions).toContain(sessionID);

      streamMode = "finish";
      const events = await runOnce(server, runBody("next"));
      expect(events.at(-1)?.type).toBe("RUN_FINISHED");
      const content = events.find((event) => event.type === "TEXT_MESSAGE_CONTENT") as
        | { delta?: string }
        | undefined;
      expect(content?.delta).toBe("新回复");
    } finally {
      await server.close();
    }
  });
});
