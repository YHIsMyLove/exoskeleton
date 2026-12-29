import { describe, expect, it } from "vitest";
import type { AuditRecord } from "./audit.js";
import type { Bridge } from "./bridge.js";
import type { CapabilityIndex, CapabilityIndexEntry } from "./capability-index.js";
import { createToolRuntime } from "./tool.js";

function indexOf(entries: CapabilityIndexEntry[]): CapabilityIndex {
  return {
    ids: entries.map((entry) => entry.id),
    byId: new Map(entries.map((e) => [e.id, e])),
    aliases: new Map(),
  };
}

function recordingBridge(delayMs = 0): Bridge {
  return {
    port: 0,
    call: async () => {
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      return { ok: true, result: { ran: true } };
    },
    close: () => Promise.resolve(),
  };
}

const tick = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 取 MCP CallToolResult 里的纯文本（content 联合类型含 image 等分支）。 */
const textOf = (reply: { content: Array<{ type: string; text?: unknown }> }): string =>
  reply.content.map((part) => (typeof part.text === "string" ? part.text : "")).join("\n");

const INDEX = indexOf([
  { id: "zoom_in", name: "放大地图", params: [], kind: "readonly" },
  { id: "clear_all", name: "清空图层", params: [], kind: "mutation" },
  { id: "hide_layer", name: "隐藏图层", params: [], kind: "mutation" },
]);

describe("ToolRuntime 请求级上下文隔离", () => {
  it("两个并发 runWithContext 交错执行时，本轮白名单与审计 threadId 不串线", async () => {
    const records: AuditRecord[] = [];
    const bridge = recordingBridge(10);
    const runtime = createToolRuntime(
      bridge,
      INDEX,
      { EXO_TURN_GATE: "search" },
      { audit: (r) => records.push(r) },
    );

    // A 原话「放大」只允许 zoom_in；B 原话「清空」只允许 clear_all。
    const runA = runtime.runWithContext(
      { sessionId: "ses-A", threadId: "thr-A", userText: "放大" },
      async () => {
        await tick(5); // 让 B 中途改写兜底值
        const own = await runtime.call({ id: "zoom_in" });
        const cross = await runtime.call({ id: "clear_all" });
        return { own, cross };
      },
    );
    const runB = runtime.runWithContext(
      { sessionId: "ses-B", threadId: "thr-B", userText: "清空" },
      async () => {
        runtime.setTurnContext("清空"); // 同时篡改实例兜底值，不应影响 A 的 ALS 快照
        runtime.setSession("ses-other");
        await tick(15);
        const own = await runtime.call({ id: "clear_all" });
        const cross = await runtime.call({ id: "hide_layer" });
        return { own, cross };
      },
    );

    const [a, b] = await Promise.all([runA, runB]);
    // 只读能力始终放行；写能力只放行各自原话命中的（A 放大、B 清空），串线会误放行
    expect(textOf(a.own)).toContain("ok: zoom_in");
    expect(textOf(a.cross)).toContain("NOT_ALLOWED");
    expect(textOf(b.cross)).toContain("NOT_ALLOWED");
    expect(textOf(b.own)).toContain("NEEDS_CONFIRM");

    const clearThreadIds = records
      .filter((r) => r.operation === "clear_all")
      .map((r) => r.threadId);
    expect(clearThreadIds).toContain("thr-A");
    expect(clearThreadIds).toContain("thr-B");
    runtime.close();
  });

  it("显式开启能力级限流时桶键按并发上下文 sessionId 分开", async () => {
    const bridge = recordingBridge();
    const runtime = createToolRuntime(bridge, INDEX, {
      EXO_TURN_GATE: "off",
      EXO_RATE_LIMIT_PER_MINUTE: "1000",
      EXO_RATE_LIMIT_PER_MIN: "1",
    });

    const callIn = (sessionId: string) =>
      runtime.runWithContext({ sessionId }, () =>
        runtime.runWithContext({ userText: "任意" }, () =>
          Promise.resolve().then(() => runtime.call({ id: "clear_all" })),
        ),
      );

    const firstA = await callIn("ses-A");
    const firstB = await callIn("ses-B");
    const secondA = await callIn("ses-A");
    expect(textOf(firstA)).toContain("NEEDS_CONFIRM");
    expect(textOf(firstB)).toContain("NEEDS_CONFIRM");
    expect(textOf(secondA)).toContain("RATE_LIMITED");
    runtime.close();
  });

  it("runConfirmed 审计沿用签发时 threadId，auto=true 时 actor 与摘要明确标记自动确认", async () => {
    const records: AuditRecord[] = [];
    const runtime = createToolRuntime(
      recordingBridge(),
      INDEX,
      { EXO_TURN_GATE: "off" },
      {
        audit: (r) => records.push(r),
      },
    );

    const issued = await runtime.runWithContext(
      { sessionId: "ses-A", threadId: "thr-issued" },
      async () => {
        const res = await runtime.call({ id: "clear_all" });
        return JSON.parse(textOf(res) || "{}") as { confirmToken: string };
      },
    );
    const approvedBefore = records.filter((r) => r.decision === "approved").length;

    // 故意不传 opts.threadId，模拟确认来自另一个请求上下文
    await runtime.runWithContext({ threadId: "thr-other" }, () =>
      runtime.runConfirmed(issued.confirmToken, {}, { actor: "user:thr-issued", auto: true }),
    );
    const approved = records.filter((r) => r.decision === "approved").slice(approvedBefore);
    expect(approved).toHaveLength(2);
    for (const rec of approved) {
      expect(rec.actor.id).toBe("user:thr-issued:auto");
      expect(rec.threadId).toBe("thr-issued");
    }
    expect(approved[0]?.result.summary).toContain("自动确认");
    runtime.close();
  });
});
