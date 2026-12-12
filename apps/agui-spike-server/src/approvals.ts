import { randomUUID } from "node:crypto";
import type { Tier } from "./types.js";

/** 一次待审批的写操作。token 同时是 AG-UI interrupt.id，客户端只能回答，不能改参数。 */
export type PendingApproval = {
  token: string;
  threadId: string;
  runId: string;
  toolCallId: string;
  capabilityId: string;
  params: Record<string, unknown>;
  input: string;
  tier: Tier;
  expiresAt: number;
};

export type TakeResult =
  | { ok: true; record: PendingApproval }
  | { ok: false; code: "UNKNOWN_TOKEN" | "THREAD_MISMATCH" | "EXPIRED" };

export type ApprovalStore = {
  issue: (record: Omit<PendingApproval, "token" | "expiresAt">) => PendingApproval;
  take: (token: string, threadId: string) => TakeResult;
  size: () => number;
};

const DEFAULT_TTL_MS = 5 * 60 * 1000;

/** 一次性 + 会话绑定 + TTL：拿别人的 token、重放、过期都拒绝。 */
export function createApprovalStore(ttlMs = DEFAULT_TTL_MS): ApprovalStore {
  const pending = new Map<string, PendingApproval>();
  return {
    issue(record) {
      const token = randomUUID();
      const full: PendingApproval = { ...record, token, expiresAt: Date.now() + ttlMs };
      pending.set(token, full);
      return full;
    },
    take(token, threadId) {
      const record = pending.get(token);
      if (!record) return { ok: false, code: "UNKNOWN_TOKEN" };
      if (record.threadId !== threadId) return { ok: false, code: "THREAD_MISMATCH" };
      pending.delete(token);
      if (Date.now() > record.expiresAt) return { ok: false, code: "EXPIRED" };
      return { ok: true, record };
    },
    size: () => pending.size,
  };
}
