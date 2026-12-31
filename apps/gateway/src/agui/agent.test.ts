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
import {
  type AguiClient,
  composeTurnUserText,
  ExoAgent,
  isShortFollowUp,
  withRunContext,
} from "./agent.js";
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

/** 假 opencode：首轮真调一次 runtime.call 拿到 NEEDS_CONFIRM；审批回执汇报轮只回文本不再调工具。 */
function createFakeClient(runtime: ToolRuntime): {
  client: AguiClient;
  promptCalls: Array<{ sessionID?: string; text: string }>;
} {
  let buffered: unknown[] = [];
  const promptCalls: Array<{ sessionID?: string; text: string }> = [];
  const client: AguiClient = {
    session: {
      create: () => Promise.resolve({ data: { id: SESSION_ID } }),
      promptAsync: async (input) => {
        const req = input as {
          path?: { id?: string };
          body?: { parts?: Array<{ text?: string }> };
        };
        const text = req.body?.parts?.[0]?.text ?? "";
        promptCalls.push({ sessionID: req.path?.id, text });
        if (text.startsWith("[系统审批回执")) {
          buffered = [
            {
              type: "message.part.delta",
              properties: {
                sessionID: SESSION_ID,
                messageID: "msg-summary",
                partID: "p-sum",
                field: "text",
                delta: "已为你放大地图。",
              },
            },
            { type: "session.idle", properties: { sessionID: SESSION_ID } },
          ];
          return {};
        }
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
  return { client, promptCalls };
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

async function startHarness(): Promise<{
  harness: Harness;
  server: TestServer;
  promptCalls: Array<{ sessionID?: string; text: string }>;
}> {
  const harness = createHarness();
  const fake = createFakeClient(harness.runtime);
  const listener = createAguiListener({
    client: fake.client,
    runtime: harness.runtime,
  });
  const server = await startServer(listener);
  servers.push(server);
  return { harness, server, promptCalls: fake.promptCalls };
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

describe("确认语继承上一任务上下文", () => {
  const T = 1_000_000;

  it("短确认/标点识别：只认纯确认语与标点，新任务句子不继承", () => {
    expect(isShortFollowUp("。")).toBe(true);
    expect(isShortFollowUp("嗯。")).toBe(true);
    expect(isShortFollowUp("确认，确认。")).toBe(true);
    expect(isShortFollowUp("好的，确认。")).toBe(true);
    expect(isShortFollowUp("确认飞行到武汉。")).toBe(false);
    expect(isShortFollowUp("帮我飞到北京")).toBe(false);
  });

  it("5 分钟内继承上一条任务文本；超时或无上一条则原样返回", () => {
    const prev = { text: "先帮我定位到武汉。", at: T };
    expect(composeTurnUserText(prev, "。", T + 1000)).toBe("先帮我定位到武汉。 。");
    expect(composeTurnUserText(prev, "确认，确认。", T + 1000)).toContain("先帮我定位到武汉。");
    expect(composeTurnUserText(prev, "嗯。", T + 6 * 60_000)).toBe("嗯。");
    expect(composeTurnUserText(undefined, "。", T)).toBe("。");
  });

  it("同一线程接着说「。」「嗯。」仍继承上一条任务的写能力允许集", async () => {
    const { server } = await startHarness();
    const first = await runOnce(server, runBody("1"));
    expect((first.at(-1) as { outcome?: { type?: string } })?.outcome?.type).toBe("interrupt");
    const second = await runOnce(server, {
      ...runBody("2"),
      messages: [{ id: "m2", role: "user", content: "。" }],
    });
    expect((second.at(-1) as { outcome?: { type?: string } })?.outcome?.type).toBe("interrupt");
    const third = await runOnce(server, {
      ...runBody("3"),
      messages: [{ id: "m3", role: "user", content: "嗯。" }],
    });
    expect((third.at(-1) as { outcome?: { type?: string } })?.outcome?.type).toBe("interrupt");
  });
});

describe("AG-UI context 注入系统提示", () => {
  it("withRunContext 追加非空 value，空 context 原样返回", () => {
    expect(withRunContext("基础", undefined)).toBe("基础");
    expect(withRunContext("基础", [])).toBe("基础");
    expect(withRunContext("基础", [{ description: "empty", value: "  " }])).toBe("基础");
    const merged = withRunContext("基础", [
      { description: "生成式 UI 指南", value: "FENCE_GUIDE" },
      { description: "空", value: "" },
    ]);
    expect(merged).toContain("基础");
    expect(merged).toContain("FENCE_GUIDE");
  });

  it("ExoAgent 把 input.context 拼进 promptAsync 的 system", async () => {
    let sentSystem = "";
    const client: AguiClient = {
      session: {
        create: () => Promise.resolve({ data: { id: "ses-ctx" } }),
        promptAsync: (input) => {
          const req = input as { body?: { system?: string } };
          sentSystem = req.body?.system ?? "";
          return Promise.resolve({});
        },
      },
      event: {
        subscribe: () =>
          Promise.resolve({
            stream: (async function* () {
              yield { type: "session.idle", properties: { sessionID: "ses-ctx" } };
            })(),
          }),
      },
    };
    const agent = new ExoAgent({
      client,
      model: { providerID: "p", modelID: "m" },
      buildSystemPrompt: () => "基础提示",
      turnContextFile: "",
    });
    await new Promise<void>((resolve, reject) => {
      agent
        .run({
          threadId: "t-ctx",
          runId: "r-ctx",
          state: {},
          messages: [{ id: "m-ctx", role: "user", content: "画个表格" }],
          tools: [],
          context: [{ description: "生成式 UI 指南", value: "GEN_GUIDE_MARK" }],
          forwardedProps: {},
        })
        .subscribe({
          next: () => undefined,
          error: reject,
          complete: () => resolve(),
        });
    });
    expect(sentSystem).toContain("基础提示");
    expect(sentSystem).toContain("GEN_GUIDE_MARK");
  });
});

describe("M4 /agui 审批闭环", () => {
  it("interrupt → 批准 → 结果回写同一模型会话并汇报，审计留 approved + threadId", async () => {
    const { harness, server, promptCalls } = await startHarness();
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
      expect(resumed.at(-1)).toMatchObject({
        type: "RUN_FINISHED",
        outcome: { type: "success" },
      });
      const result = resumed.find((event) => event.type === "TOOL_CALL_RESULT") as
        | { content?: string; toolCallId?: string }
        | undefined;
      expect(result?.toolCallId).toBe("call-1");
      expect(result?.content).toContain("ok: zoom_in");

      // 模型总结与 opencode 会话历史同步：第二轮 prompt 带着真实执行结果回到同一 sessionID
      expect(promptCalls).toHaveLength(2);
      expect(promptCalls[1]?.sessionID).toBe(SESSION_ID);
      expect(promptCalls[1]?.text).toContain("ok: zoom_in");
      const summaryText = resumed
        .filter((event) => event.type === "TEXT_MESSAGE_CONTENT")
        .map((event) => (event as { delta?: string }).delta ?? "")
        .join("");
      expect(summaryText).toBe("已为你放大地图。");

      expect(harness.bridgeCalls).toEqual([{ id: "zoom_in", params: { delta: 2 } }]);
      const approved = harness.records.find((record) => record.decision === "approved");
      expect(approved?.operation).toBe("zoom_in");
      expect(approved?.threadId).toBe("thread-1");
      expect(approved?.actor).toEqual({ kind: "user", id: "user:thread-1" });
    } finally {
      harness.runtime.close();
    }
  });

  it("payload.auto=true 时审计 actor 标记 :auto 且摘要写明自动确认", async () => {
    const { harness, server } = await startHarness();
    try {
      const first = await runOnce(server, runBody());
      const token = interruptIdOf(first);
      await runOnce(server, {
        ...runBody("auto"),
        resume: [{ interruptId: token, status: "resolved", payload: { auto: true } }],
      });
      const approved = harness.records.find((record) => record.decision === "approved");
      expect(approved?.actor).toEqual({ kind: "user", id: "user:thread-1:auto" });
      expect(approved?.result.summary).toContain("自动确认");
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

      // 客户端连接保持不断开，仅靠 /stop 路由中止当前 run（验证不依赖断连兜底）
      const stopResponse = await fetch(`${server.base}/agui/agent/exo/stop/thread-1`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ runId: "run-stop" }),
      });
      expect(stopResponse.status).toBe(200);
      expect(await stopResponse.json()).toMatchObject({ stopped: true });
      expect(abortedSessions).toContain(sessionID);
      await reader?.cancel().catch(() => undefined);
      controller.abort();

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

describe("ExoAgent 最新优先单活跃运行（跨 clone 共享）", () => {
  const localRun = (agent: ExoAgent, threadId: string): Promise<BaseEvent[]> =>
    new Promise((resolve, reject) => {
      const events: BaseEvent[] = [];
      agent
        .clone()
        .run({
          threadId,
          runId: `run-${threadId}`,
          state: {},
          messages: [{ id: `m-${threadId}`, role: "user", content: "查一下" }],
          tools: [],
          context: [],
          forwardedProps: {},
        })
        .subscribe({
          next: (e) => events.push(e),
          error: reject,
          complete: () => resolve(events),
        });
    });

  it("新 run 直接顶掉旧 run，不排队；旧 run 被中止，最新 run 立即执行", async () => {
    const startedPrompts: string[] = [];
    const abortedSessions: string[] = [];
    let lastPromptSession = "";
    let nextSession = 0;
    const hanging = new Set(["ses-1"]);

    const client: AguiClient = {
      session: {
        create: () => {
          nextSession += 1;
          return Promise.resolve({ data: { id: `ses-${nextSession}` } });
        },
        promptAsync: (input) => {
          const req = input as { path?: { id?: string } };
          lastPromptSession = req.path?.id ?? "ses-1";
          startedPrompts.push(lastPromptSession);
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
              const sid = lastPromptSession;
              if (hanging.has(sid)) {
                yield {
                  type: "message.part.delta",
                  properties: {
                    sessionID: sid,
                    messageID: "msg-hang",
                    partID: "p-hang",
                    field: "text",
                    delta: "开始",
                  },
                };
                await new Promise(() => {});
              }
              yield { type: "session.idle", properties: { sessionID: sid } };
            })(),
          }),
      },
    };
    const agent = new ExoAgent({
      client,
      model: { providerID: "p", modelID: "m" },
      buildSystemPrompt: () => "sys",
      turnContextFile: "",
    });

    const p1 = localRun(agent, "t-A");
    await vi.waitFor(() => expect(startedPrompts).toEqual(["ses-1"]));
    const p2 = localRun(agent, "t-B");
    await vi.waitFor(() => expect(startedPrompts).toEqual(["ses-1", "ses-2"]), {
      timeout: 2000,
    });
    expect(abortedSessions).toContain("ses-1");

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.at(-1)?.type).not.toBe("RUN_FINISHED");
    expect(r2.at(-1)?.type).toBe("RUN_FINISHED");
  });

  it("stop/abortRun 在其他 clone 上调用也能中止正在执行的 run", async () => {
    let aborted = 0;
    let started = false;
    const client: AguiClient = {
      session: {
        create: () => Promise.resolve({ data: { id: "ses-abort" } }),
        promptAsync: () => {
          started = true;
          return Promise.resolve({});
        },
        abort: () => {
          aborted += 1;
          return Promise.resolve({});
        },
      },
      event: {
        subscribe: () =>
          Promise.resolve({
            stream: (async function* () {
              yield {
                type: "message.part.delta",
                properties: {
                  sessionID: "ses-abort",
                  messageID: "msg-1",
                  partID: "p-1",
                  field: "text",
                  delta: "开始",
                },
              };
              await new Promise(() => {});
            })(),
          }),
      },
    };
    const agent = new ExoAgent({
      client,
      model: { providerID: "p", modelID: "m" },
      buildSystemPrompt: () => "sys",
      turnContextFile: "",
    });

    const p = localRun(agent, "t-stop");
    await vi.waitFor(() => expect(started).toBe(true));
    agent.clone().abortRun();
    const events = await Promise.race([
      p,
      new Promise<never>((_, reject) => {
        const timer = setTimeout(() => reject(new Error("abortRun 未中止 run")), 2000);
        timer.unref?.();
      }),
    ]);
    expect(aborted).toBeGreaterThanOrEqual(1);
    expect(events.at(-1)?.type).not.toBe("RUN_FINISHED");
  });
});

describe("审批冲突泄漏与抢占时序（C-20261230-009 失败测试）", () => {
  it("A 待审批时发 B：B 的 RUN_FINISHED 不携带旧 interrupt，旧 token 不可再批准", async () => {
    const harness = createHarness();
    let buffered: unknown[] = [];
    let oldToolEvent: unknown = null;
    const client: AguiClient = {
      session: {
        create: () => Promise.resolve({ data: { id: SESSION_ID } }),
        promptAsync: async (input) => {
          const req = input as { body?: { parts?: Array<{ text?: string }> } };
          const text = req.body?.parts?.[0]?.text ?? "";
          if (text.startsWith("[系统审批回执")) {
            buffered = [
              {
                type: "message.part.delta",
                properties: {
                  sessionID: SESSION_ID,
                  messageID: "msg-resume",
                  partID: "p-resume",
                  field: "text",
                  delta: "审批已处理",
                },
              },
              { type: "session.idle", properties: { sessionID: SESSION_ID } },
            ];
            return {};
          }
          if (text === "A") {
            const reply = await harness.runtime.call({ id: "zoom_in", params: { delta: 2 } });
            const output = reply.content
              .map((part) => (part.type === "text" ? part.text : ""))
              .join("");
            oldToolEvent = {
              type: "message.part.updated",
              properties: {
                sessionID: SESSION_ID,
                part: {
                  id: "part-a",
                  type: "tool",
                  sessionID: SESSION_ID,
                  callID: "call-a",
                  tool: "call_capability",
                  state: {
                    status: "completed",
                    input: { id: "zoom_in", params: { delta: 2 } },
                    output,
                  },
                },
              },
            };
            buffered = [
              oldToolEvent,
              { type: "session.idle", properties: { sessionID: SESSION_ID } },
            ];
            return {};
          }
          // B：模拟 opencode 同会话新一轮回放了上一轮待审批 tool part
          buffered = [
            oldToolEvent,
            {
              type: "message.part.delta",
              properties: {
                sessionID: SESSION_ID,
                messageID: "msg-b",
                partID: "p-b",
                field: "text",
                delta: "已执行 B",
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
    const listener = createAguiListener({ client, runtime: harness.runtime });
    const server = await startServer(listener);
    try {
      const first = await runOnce(server, {
        ...runBody("A"),
        messages: [{ id: "m-A", role: "user", content: "A" }],
      });
      const oldToken = interruptIdOf(first);
      expect(harness.bridgeCalls).toHaveLength(0);

      const second = await runOnce(server, {
        ...runBody("B"),
        messages: [{ id: "m-B", role: "user", content: "B" }],
      });
      const finished = second.at(-1) as {
        outcome?: { type?: string; interrupts?: unknown[] };
      };
      expect(finished.outcome?.type).toBe("success");
      expect(finished.outcome?.interrupts ?? []).toHaveLength(0);

      const resumed = await runOnce(server, {
        ...runBody("old-token"),
        messages: [{ id: "m-B2", role: "user", content: "B" }],
        resume: [{ interruptId: oldToken, status: "resolved", payload: {} }],
      });
      expect(harness.bridgeCalls).toHaveLength(0);
      expect(JSON.stringify(resumed)).toContain("INVALID_TOKEN");
    } finally {
      await server.close();
      await harness.runtime.close();
    }
  });

  it("新 run 抢占旧 run：旧 run 的 session.abort 完成前不启动新 prompt（不等首个工具结果）", async () => {
    const order: string[] = [];
    let abortGateResolve!: () => void;
    const abortGate = new Promise<void>((resolve) => {
      abortGateResolve = resolve;
    });
    const queue: unknown[] = [];
    const client: AguiClient = {
      session: {
        create: () => Promise.resolve({ data: { id: "ses-preempt" } }),
        promptAsync: (input) => {
          const req = input as { body?: { parts?: Array<{ text?: string }> } };
          const text = req.body?.parts?.[0]?.text ?? "";
          order.push(`prompt:${text}`);
          queue.push({
            type: "message.part.delta",
            properties: {
              sessionID: "ses-preempt",
              messageID: `msg-${text}`,
              partID: `p-${text}`,
              field: "text",
              delta: `${text}回复`,
            },
          });
          if (text === "B")
            queue.push({ type: "session.idle", properties: { sessionID: "ses-preempt" } });
          return Promise.resolve({});
        },
        abort: () => {
          order.push("abort:call");
          return abortGate.then(() => {
            order.push("abort:done");
          });
        },
      },
      event: {
        subscribe: () =>
          Promise.resolve({
            stream: {
              [Symbol.asyncIterator]: () => {
                let index = 0;
                return {
                  next: () => {
                    if (index < queue.length) {
                      const value = queue[index];
                      index += 1;
                      return Promise.resolve({ done: false as const, value });
                    }
                    return new Promise<IteratorResult<unknown>>(() => {});
                  },
                  return: () => Promise.resolve({ done: true as const, value: undefined }),
                };
              },
            },
          }),
      },
    };
    const agent = new ExoAgent({
      client,
      model: { providerID: "p", modelID: "m" },
      buildSystemPrompt: () => "sys",
      turnContextFile: "",
    });
    const runText = (text: string): Promise<BaseEvent[]> =>
      new Promise((resolve, reject) => {
        const events: BaseEvent[] = [];
        agent
          .clone()
          .run({
            threadId: "t-preempt",
            runId: `run-${text}`,
            state: {},
            messages: [{ id: `m-${text}`, role: "user", content: text }],
            tools: [],
            context: [],
            forwardedProps: {},
          })
          .subscribe({
            next: (event) => events.push(event),
            error: reject,
            complete: () => resolve(events),
          });
      });

    const first = runText("A");
    await vi.waitFor(() => expect(order).toContain("prompt:A"));
    const second = runText("B");
    await vi.waitFor(() => expect(order).toContain("abort:call"));
    await new Promise((resolve) => setTimeout(resolve, 30));
    // 期望：abort 未完成前不得启动新 prompt（当前实现会立即启动）
    expect(order).not.toContain("prompt:B");

    abortGateResolve();
    await Promise.all([first, second]);
    expect(order.indexOf("abort:done")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("abort:done")).toBeLessThan(order.indexOf("prompt:B"));
  });
});
