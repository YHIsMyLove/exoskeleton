import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { createApprovalStore } from "../src/approvals.js";
import { tierOf, requiresApproval } from "../src/gate.js";
import { createLegacyAdapter } from "../src/legacy.js";
import { startSpikeServer, type SpikeServer } from "../src/server.js";
import type { AguiEvent, Capability } from "../src/types.js";

const cap = (patch: Partial<Capability>): Capability => ({
  id: "x",
  name: "x",
  domain: "d",
  description: "",
  whenToUse: "",
  ...patch,
});

async function collectSse(response: Response): Promise<AguiEvent[]> {
  const text = await response.text();
  return text
    .split("\n\n")
    .map((frame) => frame.split("\n").find((line) => line.startsWith("data: ")))
    .filter((line): line is string => Boolean(line))
    .map((line) => JSON.parse(line.slice(6)) as AguiEvent);
}

describe("审批门三级映射", () => {
  it("readonly→read，mutation→write，destructive→destructive，long_running 保守按 write", () => {
    assert.equal(tierOf(cap({ kind: "readonly" })), "read");
    assert.equal(tierOf(cap({ kind: "mutation" })), "write");
    assert.equal(tierOf(cap({ kind: "destructive" })), "destructive");
    assert.equal(tierOf(cap({ kind: "long_running" })), "write");
    assert.equal(tierOf(cap({})), "read");
    assert.equal(tierOf(cap({ kind: "readonly", danger: true })), "destructive");
    assert.equal(requiresApproval("read"), false);
    assert.equal(requiresApproval("write"), true);
    assert.equal(requiresApproval("destructive"), true);
  });
});

describe("审批 token 一次性与会话绑定", () => {
  it("同一 token 只能消费一次，且不能跨会话", () => {
    const store = createApprovalStore(60_000);
    const pending = store.issue({
      threadId: "t1",
      runId: "r1",
      toolCallId: "c1",
      capabilityId: "remove_layer",
      params: {},
      input: "",
      tier: "destructive",
    });
    assert.equal(store.take(pending.token, "t2").ok, false);
    assert.equal(store.take(pending.token, "t1").ok, true);
    const replay = store.take(pending.token, "t1");
    assert.equal(replay.ok, false);
    if (!replay.ok) assert.equal(replay.code, "UNKNOWN_TOKEN");
  });

  it("过期 token 拒绝", async () => {
    const store = createApprovalStore(1);
    const pending = store.issue({
      threadId: "t1",
      runId: "r1",
      toolCallId: "c1",
      capabilityId: "remove_layer",
      params: {},
      input: "",
      tier: "destructive",
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const result = store.take(pending.token, "t1");
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "EXPIRED");
  });
});

describe("现有 SSE Out → AG-UI 适配器", () => {
  it("delta / tool / done 按顺序映射为文本流、工具调用、RUN_FINISHED", () => {
    const adapt = createLegacyAdapter();
    const ctx = { threadId: "t1", runId: "r1" };
    const events = [
      ...adapt({ type: "delta", messageID: "m1", delta: "你" }, ctx),
      ...adapt({ type: "delta", messageID: "m1", delta: "好" }, ctx),
      ...adapt(
        {
          type: "tool",
          part: { callID: "c1", tool: "call_capability", state: { status: "running", input: { id: "zoom_in" } } },
        },
        ctx,
      ),
      ...adapt(
        {
          type: "tool",
          part: {
            callID: "c1",
            tool: "call_capability",
            state: { status: "completed", input: { id: "zoom_in" }, output: "ok" },
          },
        },
        ctx,
      ),
      ...adapt({ type: "done" }, ctx),
    ];
    assert.deepEqual(
      events.map((event) => event.type),
      [
        "TEXT_MESSAGE_START",
        "TEXT_MESSAGE_CONTENT",
        "TEXT_MESSAGE_CONTENT",
        "TOOL_CALL_START",
        "TOOL_CALL_ARGS",
        "TOOL_CALL_END",
        "TOOL_CALL_RESULT",
        "TEXT_MESSAGE_END",
        "RUN_FINISHED",
      ],
    );
    assert.equal(events[6].content, "ok");
  });
});

describe("AG-UI spike 端到端", () => {
  let server: SpikeServer;
  let base: string;
  let dir: string;

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "agui-spike-"));
    server = await startSpikeServer({
      port: 0,
      delayMs: 0,
      auditFile: join(dir, "audit.jsonl"),
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  after(async () => {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const post = (body: unknown) =>
    fetch(`${base}/agui`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("只读工具自动执行，写操作被中断拦截并留下审计", async () => {
    const response = await post({
      threadId: "thread-demo",
      runId: "run-1",
      messages: [{ role: "user", content: "放大一级，然后删掉管线图层" }],
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
    const events = await collectSse(response);

    assert.equal(events[0].type, "RUN_STARTED");
    assert.ok(events.some((e) => e.type === "TOOL_CALL_START" && e.toolCallName === "zoom_in"));
    assert.ok(events.some((e) => e.type === "TOOL_CALL_RESULT" && e.content === "地图已放大到 11 级"));
    assert.ok(events.some((e) => e.type === "TOOL_CALL_START" && e.toolCallName === "remove_layer"));

    const finished = events.at(-1);
    assert.equal(finished?.type, "RUN_FINISHED");
    const outcome = finished?.outcome as { type: string; interrupts: Array<{ id: string; toolCallId: string; reason: string }> };
    assert.equal(outcome.type, "interrupt");
    assert.equal(outcome.interrupts[0].reason, "tool_approval");
    assert.ok(outcome.interrupts[0].id.length > 20);

    const state = (await (await fetch(`${base}/state`)).json()) as { zoom: number; layers: string[] };
    assert.equal(state.zoom, 11);
    assert.deepEqual(state.layers, ["管线", "建筑"]);

    const audit = (await (await fetch(`${base}/audit`)).json()) as {
      entries: Array<{ action: string; decision: string; tier: string; result: string }>;
    };
    const blocked = audit.entries.find((entry) => entry.action === "remove_layer");
    assert.equal(blocked?.decision, "blocked_pending_approval");
    assert.equal(blocked?.tier, "destructive");
    assert.match(blocked?.result ?? "", /未执行/);

    // 用同一个 interrupt.id 作为审批 token 恢复运行
    const resumed = await collectSse(
      await post({
        threadId: "thread-demo",
        runId: "run-2",
        messages: [{ role: "user", content: "放大一级，然后删掉管线图层" }],
        resume: [
          {
            interruptId: outcome.interrupts[0].id,
            status: "resolved",
            payload: { approved: true, decidedBy: "demo-user" },
          },
        ],
      }),
    );
    assert.ok(resumed.some((e) => e.type === "TOOL_CALL_RESULT" && e.content === "已删除图层「管线」，剩余 1 层"));
    assert.equal(resumed.at(-1)?.type, "RUN_FINISHED");

    const afterState = (await (await fetch(`${base}/state`)).json()) as { layers: string[] };
    assert.deepEqual(afterState.layers, ["建筑"]);

    const auditAfter = (await (await fetch(`${base}/audit`)).json()) as {
      entries: Array<{ action: string; decision: string; actor: string; approvalToken?: string }>;
    };
    const approved = auditAfter.entries.find((entry) => entry.decision === "approved");
    assert.equal(approved?.actor, "demo-user");
    assert.ok(approved?.approvalToken);

    // 重放同一个 token 必须失败
    const replay = await collectSse(
      await post({
        threadId: "thread-demo",
        runId: "run-3",
        messages: [],
        resume: [{ interruptId: outcome.interrupts[0].id, status: "resolved", payload: { approved: true } }],
      }),
    );
    assert.equal(replay.at(-1)?.type, "RUN_ERROR");
    assert.equal(replay.at(-1)?.code, "INVALID_APPROVAL");
  });

  it("纯只读请求不触发审批", async () => {
    const events = await collectSse(
      await post({
        threadId: "thread-read",
        runId: "run-read",
        messages: [{ role: "user", content: "缩小一级" }],
      }),
    );
    assert.equal(events.at(-1)?.type, "RUN_FINISHED");
    assert.equal((events.at(-1)?.outcome as { type: string }).type, "success");
    assert.ok(!events.some((event) => event.type === "RUN_FINISHED" && (event.outcome as { type: string }).type === "interrupt"));
  });

  it("无能力意图时给出引导文本，不空转", async () => {
    const events = await collectSse(
      await post({
        threadId: "thread-text",
        runId: "run-text",
        messages: [{ role: "user", content: "你好" }],
      }),
    );
    assert.ok(events.some((event) => event.type === "TEXT_MESSAGE_CONTENT"));
    assert.equal(events.at(-1)?.type, "RUN_FINISHED");
  });
});
