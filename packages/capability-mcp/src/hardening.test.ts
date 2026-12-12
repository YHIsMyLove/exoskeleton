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
    expect(record.session).toBe("sess-42");
    expect(record.source).toBe("mcp");
    expect(record.id).toBe("zoom_in");
    expect(record.ok).toBe(true);
    expect(record.error).toBeUndefined();
    expect(record.durationMs).toBeGreaterThanOrEqual(0);
    expect(typeof record.time).toBe("string");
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
    expect(record.ok).toBe(false);
    expect(record.error).toBe("NEEDS_CONFIRM");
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
