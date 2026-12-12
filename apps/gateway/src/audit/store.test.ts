import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { handleAuditRoute } from "./routes.js";
import {
  auditDirOf,
  auditFilePath,
  createDailyAuditSink,
  pruneAuditFiles,
  readAudit,
  retentionDaysOf,
  startAuditRetention,
  utcDateKey,
} from "./store.js";

const NOW = new Date("2026-12-12T12:00:00.000Z");

function record(at: string, operation: string): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: `id-${operation}-${at}`,
    at,
    actor: { kind: "policy" },
    decision: "denied",
    operation,
    level: "write",
    input: { params: {} },
    result: { ok: false, code: "NOT_ALLOWED", durationMs: 1 },
  };
}

function writeDay(dir: string, date: Date, records: Array<Record<string, unknown>>): string {
  const file = auditFilePath(dir, date);
  writeFileSync(file, records.map((item) => `${JSON.stringify(item)}\n`).join(""), "utf8");
  return file;
}

describe("审计目录与保留配置", () => {
  it("EXO_AUDIT_DIR 缺省 .audit/，相对 cwd 解析", () => {
    expect(auditDirOf({})).toBe(join(process.cwd(), ".audit"));
    expect(auditDirOf({ EXO_AUDIT_DIR: "  " })).toBe(join(process.cwd(), ".audit"));
    expect(auditDirOf({ EXO_AUDIT_DIR: "var/audit" })).toBe(join(process.cwd(), "var/audit"));
  });

  it("EXO_AUDIT_RETENTION_DAYS 默认 90，非法/非正回落默认", () => {
    expect(retentionDaysOf({})).toBe(90);
    expect(retentionDaysOf({ EXO_AUDIT_RETENTION_DAYS: "30" })).toBe(30);
    expect(retentionDaysOf({ EXO_AUDIT_RETENTION_DAYS: "0" })).toBe(90);
    expect(retentionDaysOf({ EXO_AUDIT_RETENTION_DAYS: "-1" })).toBe(90);
    expect(retentionDaysOf({ EXO_AUDIT_RETENTION_DAYS: "abc" })).toBe(90);
  });

  it("日文件名按 UTC 日期", () => {
    expect(utcDateKey(new Date("2026-12-12T23:59:59.000Z"))).toBe("2026-12-12");
    expect(utcDateKey(new Date("2026-12-13T00:00:00.000Z"))).toBe("2026-12-13");
  });
});

describe("createDailyAuditSink", () => {
  it("按记录 at 落到对应 UTC 日文件，追加写", () => {
    const dir = mkdtempSync(join(tmpdir(), "exo-audit-store-"));
    const sink = createDailyAuditSink({ dir, mirrorStderr: false });
    sink(record("2026-12-11T23:00:00.000Z", "a") as never);
    sink(record("2026-12-12T01:00:00.000Z", "b") as never);
    sink(record("2026-12-12T02:00:00.000Z", "c") as never);

    expect(readdirSync(dir).sort()).toEqual(["audit-2026-12-11.jsonl", "audit-2026-12-12.jsonl"]);
    const lines = readFileSync(join(dir, "audit-2026-12-12.jsonl"), "utf8").trim().split("\n");
    expect(lines.map((line) => (JSON.parse(line) as { operation: string }).operation)).toEqual([
      "b",
      "c",
    ]);
  });
});

describe("90 天保留清理", () => {
  it("删除早于「今天 − 90 天」的日文件，保留边界内与非审计文件", () => {
    const dir = mkdtempSync(join(tmpdir(), "exo-audit-prune-"));
    writeDay(dir, new Date("2026-09-13T00:00:00.000Z"), [
      record("2026-09-13T00:00:00.000Z", "edge"),
    ]);
    writeDay(dir, new Date("2026-09-12T00:00:00.000Z"), [
      record("2026-09-12T00:00:00.000Z", "old"),
    ]);
    writeDay(dir, new Date("2026-12-12T00:00:00.000Z"), [
      record("2026-12-12T00:00:00.000Z", "new"),
    ]);
    const other = join(dir, "notes.txt");
    writeFileSync(other, "keep me", "utf8");

    const deleted = pruneAuditFiles(dir, { retentionDays: 90, now: () => NOW });

    expect(deleted).toEqual(["audit-2026-09-12.jsonl"]);
    const left = readdirSync(dir).sort();
    expect(left).toContain("audit-2026-09-13.jsonl");
    expect(left).toContain("audit-2026-12-12.jsonl");
    expect(left).toContain("notes.txt");
    expect(left).not.toContain("audit-2026-09-12.jsonl");
  });

  it("目录不存在时清理是空操作", () => {
    expect(
      pruneAuditFiles(join(tmpdir(), "exo-audit-nope-xyz"), { retentionDays: 90, now: () => NOW }),
    ).toEqual([]);
  });

  it("startAuditRetention 启动即扫一遍，stop 后不再跑", () => {
    const dir = mkdtempSync(join(tmpdir(), "exo-audit-retention-"));
    writeDay(dir, new Date("2026-09-01T00:00:00.000Z"), [
      record("2026-09-01T00:00:00.000Z", "old"),
    ]);
    const stop = startAuditRetention({
      dir,
      retentionDays: 90,
      now: () => NOW,
      intervalMs: 60_000,
    });
    expect(readdirSync(dir)).toEqual([]);
    stop();
  });
});

describe("readAudit 窗口查询", () => {
  it("按 from/to 过滤记录，limit 取最近 N 条并标记 truncated", () => {
    const dir = mkdtempSync(join(tmpdir(), "exo-audit-read-"));
    writeDay(dir, new Date("2026-12-10T00:00:00.000Z"), [
      record("2026-12-10T08:00:00.000Z", "d10"),
    ]);
    writeDay(dir, new Date("2026-12-11T00:00:00.000Z"), [
      record("2026-12-11T08:00:00.000Z", "d11a"),
      record("2026-12-11T09:00:00.000Z", "d11b"),
    ]);
    writeDay(dir, new Date("2026-12-12T00:00:00.000Z"), [
      record("2026-12-12T08:00:00.000Z", "d12"),
    ]);

    const all = readAudit(
      dir,
      { from: "2026-12-11", to: "2026-12-11" },
      {
        retentionDays: 90,
        now: () => NOW,
      },
    );
    expect(all.records.map((item) => item.operation)).toEqual(["d11a", "d11b"]);
    expect(all.scannedFiles).toBe(1);

    const limited = readAudit(
      dir,
      { from: "2026-12-10", to: "2026-12-12", limit: 2 },
      {
        retentionDays: 90,
        now: () => NOW,
      },
    );
    expect(limited.records.map((item) => item.operation)).toEqual(["d11b", "d12"]);
    expect(limited.truncated).toBe(true);
  });

  it("from 早于保留窗口时夹到窗口起点，不读过期文件", () => {
    const dir = mkdtempSync(join(tmpdir(), "exo-audit-window-"));
    writeDay(dir, new Date("2026-01-01T00:00:00.000Z"), [
      record("2026-01-01T00:00:00.000Z", "ancient"),
    ]);
    writeDay(dir, new Date("2026-12-11T00:00:00.000Z"), [
      record("2026-12-11T00:00:00.000Z", "fresh"),
    ]);

    const result = readAudit(
      dir,
      { from: "2020-01-01" },
      {
        retentionDays: 90,
        now: () => NOW,
      },
    );
    expect(result.records.map((item) => item.operation)).toEqual(["fresh"]);
    expect(result.scannedFiles).toBe(1);
  });

  it("非法时间与倒置区间抛错；目录不存在返回空结果", () => {
    const dir = mkdtempSync(join(tmpdir(), "exo-audit-bad-"));
    expect(() =>
      readAudit(dir, { from: "not-a-date" }, { retentionDays: 90, now: () => NOW }),
    ).toThrow(/时间不是合法/);
    expect(() =>
      readAudit(
        dir,
        { from: "2026-12-12", to: "2026-12-11" },
        { retentionDays: 90, now: () => NOW },
      ),
    ).toThrow(/from 晚于 to/);
    expect(
      readAudit(join(tmpdir(), "exo-audit-missing-xyz"), {}, { retentionDays: 90, now: () => NOW })
        .records,
    ).toEqual([]);
  });
});

describe("GET /api/audit", () => {
  it("只读返回窗口内记录；非 GET 405；查询参数透传", async () => {
    const dir = mkdtempSync(join(tmpdir(), "exo-audit-route-"));
    writeDay(dir, new Date("2026-12-12T00:00:00.000Z"), [
      record("2026-12-12T08:00:00.000Z", "via-route"),
    ]);

    const server = http.createServer((req, res) => {
      if (handleAuditRoute(req, res, { dir, retentionDays: 90, now: () => NOW })) return;
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;

    try {
      const ok = await fetch(`${base}/api/audit?from=2026-12-12&to=2026-12-12&limit=10`);
      expect(ok.status).toBe(200);
      const body = (await ok.json()) as { ok: boolean; count: number; records: unknown[] };
      expect(body.ok).toBe(true);
      expect(body.count).toBe(1);

      const method = await fetch(`${base}/api/audit`, { method: "POST" });
      expect(method.status).toBe(405);

      const bad = await fetch(`${base}/api/audit?from=nope`);
      expect(bad.status).toBe(400);

      const other = await fetch(`${base}/elsewhere`);
      expect(other.status).toBe(404);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe("默认参数", () => {
  it("limit 默认 200、上限 1000", () => {
    const dir = mkdtempSync(join(tmpdir(), "exo-audit-limit-"));
    const result = readAudit(dir, { limit: 99999 }, { retentionDays: 90, now: () => NOW });
    expect(result.limit).toBe(1000);
    const fallback = readAudit(dir, {}, { retentionDays: 90, now: () => NOW });
    expect(fallback.limit).toBe(200);
  });

  it("stderr 镜像可由选项关闭", () => {
    const dir = mkdtempSync(join(tmpdir(), "exo-audit-mirror-"));
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const sink = createDailyAuditSink({ dir, mirrorStderr: false });
    sink(record("2026-12-12T00:00:00.000Z", "silent") as never);
    expect(stderr).not.toHaveBeenCalled();
    stderr.mockRestore();
  });
});
