import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Bridge } from "./bridge.js";
import type { CapabilityIndex, CapabilityIndexEntry } from "./capability-index.js";
import { createToolRuntime } from "./tool.js";

interface ToolReply {
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
}

const textOf = (reply: ToolReply): string => reply.content.map((item) => item.text ?? "").join("");

function indexOf(entries: CapabilityIndexEntry[]): CapabilityIndex {
  return {
    ids: entries.map((entry) => entry.id),
    byId: new Map(entries.map((e) => [e.id, e])),
    aliases: new Map(),
  };
}

/** 记录是否真的下发页面；这个测试里页面永远回成功。 */
function recordingBridge(): Bridge & { calls: Array<{ name: string; params: unknown }> } {
  const calls: Array<{ name: string; params: unknown }> = [];
  return {
    port: 0,
    calls,
    call: (name, params) => {
      calls.push({ name, params });
      return Promise.resolve({ ok: true, result: {} });
    },
    close: () => Promise.resolve(),
  };
}

describe("审计写失败：fail-closed / fail-open", () => {
  const brokenSink = (): void => {
    throw new Error("disk full");
  };
  const index = indexOf([
    { id: "zoom_in", name: "放大地图", params: [], kind: "readonly" },
    { id: "layer_hide", name: "隐藏图层", params: [], kind: "mutation" },
  ]);

  it("默认 fail-closed：写操作审计失败 → AUDIT_UNAVAILABLE，不签发 token、不下发页面", async () => {
    const bridge = recordingBridge();
    const runtime = createToolRuntime(
      bridge,
      index,
      { EXO_TURN_GATE: "off" },
      { audit: brokenSink },
    );
    runtime.setSession("sess-fail");

    const reply = (await runtime.call({ id: "layer_hide", params: {} })) as ToolReply;
    expect(reply.isError).toBe(true);
    expect(textOf(reply)).toContain("AUDIT_UNAVAILABLE");
    expect(runtime.pendingCount()).toBe(0);
    expect(bridge.calls).toEqual([]);
    runtime.close();
  });

  it("EXO_AUDIT_FAIL_OPEN=1：写审计失败不阻断，照常签发 token", async () => {
    const bridge = recordingBridge();
    const runtime = createToolRuntime(
      bridge,
      index,
      { EXO_TURN_GATE: "off", EXO_AUDIT_FAIL_OPEN: "1" },
      { audit: brokenSink },
    );
    runtime.setSession("sess-open");

    const reply = (await runtime.call({ id: "layer_hide", params: {} })) as ToolReply;
    expect(reply.isError).toBe(true);
    expect(textOf(reply)).toContain("NEEDS_CONFIRM");
    expect(runtime.pendingCount()).toBe(1);
    runtime.close();
  });

  it("只读调用审计失败只告警，调用照常放行", async () => {
    const bridge = recordingBridge();
    const runtime = createToolRuntime(
      bridge,
      index,
      { EXO_TURN_GATE: "off" },
      { audit: brokenSink },
    );
    runtime.setSession("sess-read");

    const reply = (await runtime.call({ id: "zoom_in", params: {} })) as ToolReply;
    expect(reply.isError).toBeUndefined();
    expect(bridge.calls).toHaveLength(1);
    runtime.close();
  });

  it("用户确认执行前审计失败 → AUDIT_UNAVAILABLE，页面不收到破坏性操作", async () => {
    const bridge = recordingBridge();
    // 只在 approved 阶段抛错：token 能正常签发，验证执行前的闸门
    let calls = 0;
    const runtime = createToolRuntime(
      bridge,
      index,
      { EXO_TURN_GATE: "off" },
      {
        audit: (record) => {
          calls += 1;
          if (record.decision === "approved") throw new Error("disk full");
        },
      },
    );
    runtime.setSession("sess-confirm");
    const issued = JSON.parse(
      textOf((await runtime.call({ id: "layer_hide", params: {} })) as ToolReply),
    ) as { confirmToken: string };

    const reply = (await runtime.runConfirmed(
      issued.confirmToken,
      {},
      {
        actor: "user:s1",
      },
    )) as ToolReply;
    expect(textOf(reply)).toContain("AUDIT_UNAVAILABLE");
    expect(bridge.calls).toEqual([]);
    expect(calls).toBeGreaterThanOrEqual(2);
    runtime.close();
  });
});

describe("call_capability 安全收口", () => {
  it("审计脱敏：token/key/secret 类字段不落明文，记录会话、耗时与结果", async () => {
    const dir = mkdtempSync(join(tmpdir(), "exo-audit-"));
    const logFile = join(dir, "audit.log");
    const index = indexOf([
      {
        id: "zoom_in",
        name: "放大地图",
        params: [{ name: "token" }, { name: "delta" }, { name: "nested" }],
        kind: "readonly",
      },
    ]);
    const bridge = recordingBridge();
    const runtime = createToolRuntime(bridge, index, {
      EXO_TURN_GATE: "off",
      EXO_AUDIT_LOG: logFile,
    });
    runtime.setSession("sess-42");

    const reply = (await runtime.call({
      id: "zoom_in",
      params: { token: "sk-live-123456", delta: 2, nested: { apiKey: "nested-secret" } },
    })) as ToolReply;
    runtime.close();

    expect(reply.isError).toBeUndefined();
    const line = readFileSync(logFile, "utf8").trim();
    // 密钥原文一个字符都不能出现
    expect(line).not.toContain("sk-live-123456");
    expect(line).not.toContain("nested-secret");
    expect(line).toContain("[REDACTED]");

    const record = JSON.parse(line) as Record<string, unknown>;
    expect(record.schemaVersion).toBe(1);
    expect(record.actor).toEqual({ kind: "policy" });
    expect(record.decision).toBe("auto");
    expect(record.source).toBe("mcp");
    expect(record.operation).toBe("zoom_in");
    const result = record.result as { ok: boolean; durationMs: number };
    expect(result.ok).toBe(true);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(typeof record.at).toBe("string");
    // 脱敏后的参数进审计：敏感键整值替换，非敏感键保留
    expect((record.input as { params: unknown }).params).toEqual({
      token: "[REDACTED]",
      delta: 2,
      nested: { apiKey: "[REDACTED]" },
    });
  });

  it("危险能力未确认拒绝：只回 NEEDS_CONFIRM，审计记错误码，页面零调用", async () => {
    const dir = mkdtempSync(join(tmpdir(), "exo-audit-"));
    const logFile = join(dir, "audit.log");
    const index = indexOf([{ id: "draw_clear", name: "清空绘制", params: [], danger: true }]);
    const bridge = recordingBridge();
    const runtime = createToolRuntime(bridge, index, {
      EXO_TURN_GATE: "off",
      EXO_AUDIT_LOG: logFile,
    });
    runtime.setSession("sess-danger");

    const reply = (await runtime.call({ id: "draw_clear", params: {} })) as ToolReply;
    runtime.close();

    expect(reply.isError).toBe(true);
    const payload = JSON.parse(textOf(reply)) as { code: string; confirmToken: string };
    expect(payload.code).toBe("NEEDS_CONFIRM");
    expect(payload.confirmToken.length).toBeGreaterThan(10);
    // 未经过 runConfirmed：页面一次都不能收到
    expect(bridge.calls).toEqual([]);

    const record = JSON.parse(readFileSync(logFile, "utf8").trim()) as Record<string, unknown>;
    const result = record.result as { ok: boolean; code?: string };
    expect(record.decision).toBe("pending");
    expect(result.ok).toBe(false);
    expect(result.code).toBe("NEEDS_CONFIRM");
    // 两段式链路：pending 阶段就带 approvalId（token 的 SHA-256），原文绝不落盘
    expect(record.approvalId).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(JSON.stringify(record)).not.toContain(payload.confirmToken);
  });

  it("限流触发：同会话超限拒绝，换会话仍可调用", async () => {
    const dir = mkdtempSync(join(tmpdir(), "exo-audit-"));
    const index = indexOf([{ id: "zoom_in", name: "放大地图", params: [], kind: "readonly" }]);
    const bridge = recordingBridge();
    const runtime = createToolRuntime(bridge, index, {
      EXO_TURN_GATE: "off",
      EXO_RATE_LIMIT_PER_MINUTE: "2",
      EXO_AUDIT_LOG: join(dir, "audit.log"),
    });

    runtime.setSession("sess-a");
    expect((await runtime.call({ id: "zoom_in" })).isError).toBeUndefined();
    expect((await runtime.call({ id: "zoom_in" })).isError).toBeUndefined();

    const blocked = (await runtime.call({ id: "zoom_in" })) as ToolReply;
    expect(blocked.isError).toBe(true);
    expect(textOf(blocked)).toContain("RATE_LIMITED");
    expect(textOf(blocked)).toContain("每分钟最多 2 次");
    // 超限的那次不进 bridge
    expect(bridge.calls).toHaveLength(2);

    // 限流按会话分组：换个会话立刻可用
    runtime.setSession("sess-b");
    expect((await runtime.call({ id: "zoom_in" })).isError).toBeUndefined();
    expect(bridge.calls).toHaveLength(3);
    runtime.close();
  });
});
