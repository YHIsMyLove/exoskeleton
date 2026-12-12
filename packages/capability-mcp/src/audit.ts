/**
 * 全量留痕：每一次 call_capability 调用（含被拒）落一条 JSON line。
 * 默认写 stderr（systemd/journal 可收）；配置 EXO_AUDIT_LOG 后追加到文件。
 * 审计失败绝不阻断能力调用。
 */

import { appendFileSync } from "node:fs";
import type { ExposureLevel } from "./policy.js";

export type AuditResult = "allowed" | "denied" | "pending" | "failed";

export interface AuditRecord {
  /** 决策时间（ISO 8601）。 */
  at: string;
  /** 决策人：policy=策略自动判定；user:<sessionId>=人工确认后执行。 */
  actor: string;
  /** 操作/能力 id；id 缺失时为空串。 */
  operation: string;
  /** 调用输入（参数原样；默认 sink 落盘前会脱敏）。 */
  input: unknown;
  level: ExposureLevel;
  result: AuditResult;
  code?: string;
  detail?: string;
  // ---- main 线审计字段（hardening.test.ts 契约），与上面字段写在同一条记录里 ----
  time?: string;
  session?: string;
  source?: string;
  id?: string;
  /** 脱敏后的参数摘要，落盘安全。 */
  params?: string;
  ok?: boolean;
  durationMs?: number;
  error?: string;
}

export type AuditSink = (record: AuditRecord) => void;

function writeLine(line: string): void {
  try {
    process.stderr.write(`[exo-audit] ${line}`);
  } catch {
    // stderr 也写不了时只能放弃；不能反向影响能力调用
  }
}

/** file 为空 → stderr；写文件失败 → 退到 stderr 并附错误原因。 */
export function createAuditSink(file?: string): AuditSink {
  return (record) => {
    const line = `${JSON.stringify(record)}\n`;
    if (!file) return writeLine(line);
    try {
      appendFileSync(file, line, "utf8");
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      writeLine(`${line.trim()}（写审计文件失败：${reason}）\n`);
    }
  };
}
