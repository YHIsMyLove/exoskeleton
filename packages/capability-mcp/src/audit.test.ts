import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  AUDIT_SCHEMA_VERSION,
  createAuditRecord,
  createAuditSink,
  redactParams,
  sanitizeInput,
  summarizeParams,
} from "./audit.js";

describe("createAuditRecord", () => {
  it("产出唯一格式：schemaVersion/id/at/actor/decision/operation/level/input/result", () => {
    const now = new Date("2026-12-12T00:00:00.000Z");
    const record = createAuditRecord(
      {
        actor: { kind: "policy" },
        decision: "auto",
        operation: "zoom_in",
        level: "read",
        input: { params: { delta: 2 } },
        result: { ok: true, durationMs: 7 },
        traceId: "t-1",
      },
      () => now,
    );

    expect(record.schemaVersion).toBe(AUDIT_SCHEMA_VERSION);
    expect(record.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(record.at).toBe("2026-12-12T00:00:00.000Z");
    expect(record).toMatchObject({
      actor: { kind: "policy" },
      decision: "auto",
      operation: "zoom_in",
      level: "read",
      input: { params: { delta: 2 } },
      result: { ok: true, durationMs: 7 },
      traceId: "t-1",
    });
  });

  it("缺失的可选字段直接省略，不写 null/undefined", () => {
    const record = createAuditRecord({
      actor: { kind: "policy" },
      decision: "denied",
      operation: "x",
      level: "write",
    });
    expect(Object.keys(record).sort()).toEqual(
      [
        "actor",
        "at",
        "decision",
        "id",
        "input",
        "level",
        "operation",
        "result",
        "schemaVersion",
      ].sort(),
    );
    expect(record.input).toEqual({});
    expect(record.result).toEqual({ ok: false, durationMs: 0 });
  });
});

describe("脱敏", () => {
  it("敏感键（token/secret/password/apiKey/authorization/cookie/session）整值替换", () => {
    expect(
      redactParams({
        token: "sk-live-1",
        SECRET: "s",
        password: "p",
        apiKey: "k",
        api_key: "k2",
        Authorization: "Bearer x",
        cookie: "c",
        sessionId: "sid",
        delta: 2,
      }),
    ).toEqual({
      token: "[REDACTED]",
      SECRET: "[REDACTED]",
      password: "[REDACTED]",
      apiKey: "[REDACTED]",
      api_key: "[REDACTED]",
      Authorization: "[REDACTED]",
      cookie: "[REDACTED]",
      sessionId: "[REDACTED]",
      delta: 2,
    });
  });

  it("嵌套对象与数组递归脱敏，且不改动入参", () => {
    const input = { nested: { apiKey: "k" }, list: [{ token: "t" }, "plain"] };
    const output = redactParams(input);
    expect(output).toEqual({
      nested: { apiKey: "[REDACTED]" },
      list: [{ token: "[REDACTED]" }, "plain"],
    });
    expect(input.nested.apiKey).toBe("k");
  });

  it("summarizeParams 截断到 500 字符", () => {
    const summary = summarizeParams({ blob: "x".repeat(2000) });
    expect(summary.length).toBeLessThanOrEqual(501);
    expect(summary.endsWith("…")).toBe(true);
  });

  it("params 序列化超过 4KB 存截断摘要；utterance 截断 500", () => {
    const input = sanitizeInput({
      params: { blob: "y".repeat(8000) },
      utterance: "u".repeat(800),
    });
    expect(Object.keys(input.params ?? {})).toEqual(["_truncated"]);
    expect(input.utterance).toHaveLength(500);
  });
});

describe("createAuditSink", () => {
  it("按 JSONL 追加写文件，同时镜像 stderr", () => {
    const dir = mkdtempSync(join(tmpdir(), "exo-audit-sink-"));
    const file = join(dir, "audit.jsonl");
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const sink = createAuditSink({ file });
    const record = createAuditRecord({
      actor: { kind: "policy" },
      decision: "auto",
      operation: "a",
      level: "read",
    });
    const second = createAuditRecord({
      actor: { kind: "policy" },
      decision: "denied",
      operation: "b",
      level: "write",
    });

    sink(record);
    sink(second);
    stderr.mockRestore();

    const lines = readFileSync(file, "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0] ?? "{}")).toMatchObject({ operation: "a" });
    expect(JSON.parse(lines[1] ?? "{}")).toMatchObject({ operation: "b" });
  });

  it("文件写失败必须抛错（由调用方决定 fail-open/closed）", () => {
    const dir = mkdtempSync(join(tmpdir(), "exo-audit-sink-"));
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    // 目录当文件写：appendFileSync 必然失败
    const sink = createAuditSink({ file: dir });
    expect(() =>
      sink(
        createAuditRecord({
          actor: { kind: "policy" },
          decision: "auto",
          operation: "a",
          level: "read",
        }),
      ),
    ).toThrow();
    stderr.mockRestore();
  });

  it("没配文件时只写 stderr，不抛错", () => {
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const sink = createAuditSink();
    expect(() =>
      sink(
        createAuditRecord({
          actor: { kind: "policy" },
          decision: "auto",
          operation: "a",
          level: "read",
        }),
      ),
    ).not.toThrow();
    expect(stderr).toHaveBeenCalledOnce();
    stderr.mockRestore();
  });
});
