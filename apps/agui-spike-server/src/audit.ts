import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import type { Tier } from "./types.js";

/** 审计字段：决策人、时间、输入、操作、结果（结论 3 要求的最小集）。 */
export type AuditEntry = {
  id: string;
  at: string;
  actor: string;
  input: string;
  action: string;
  tier: Tier;
  params: Record<string, unknown>;
  decision: "auto" | "blocked_pending_approval" | "approved" | "rejected";
  result: string;
  threadId: string;
  runId: string;
  toolCallId: string;
  approvalToken?: string;
};

export type AuditLog = {
  record: (entry: Omit<AuditEntry, "id" | "at">) => AuditEntry;
  list: () => AuditEntry[];
};

const MAX_ENTRIES = 500;

/** 全量留痕：内存环形读取 + 追加写 JSONL，进程重启后仍可查。 */
export function createAuditLog(file: string): AuditLog {
  const entries: AuditEntry[] = [];
  mkdirSync(dirname(file), { recursive: true });
  return {
    record(entry) {
      const full: AuditEntry = { ...entry, id: randomUUID(), at: new Date().toISOString() };
      entries.push(full);
      if (entries.length > MAX_ENTRIES) entries.shift();
      appendFileSync(file, `${JSON.stringify(full)}\n`, "utf8");
      return full;
    },
    list: () => [...entries],
  };
}
