import { randomUUID } from "node:crypto";
import type { ApprovalStore } from "./approvals.js";
import type { AuditLog } from "./audit.js";
import { requiresApproval, tierOf } from "./gate.js";
import { lastUserText, planOps } from "./intent.js";
import { executeCapability, type MapState } from "./map-state.js";
import type { AguiEvent, Capability, CapabilitySpec, RunAgentInput, Tier } from "./types.js";

export type AgentDeps = {
  spec: CapabilitySpec;
  state: MapState;
  approvals: ApprovalStore;
  audit: AuditLog;
  /** 流式分片间隔；测试用 0。 */
  delayMs?: number;
};

const sleep = (ms: number) => (ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve());
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const CHUNK_SIZE = 8;

function chunkText(text: string): string[] {
  const chars = [...text];
  const chunks: string[] = [];
  for (let i = 0; i < chars.length; i += CHUNK_SIZE) chunks.push(chars.slice(i, i + CHUNK_SIZE).join(""));
  return chunks;
}

function findCapability(spec: CapabilitySpec, id: string): Capability | undefined {
  return spec.capabilities.find((capability) => capability.id === id);
}

function sentenceFor(cap: Capability, tier: Tier): string {
  if (tier === "read") return `先执行只读操作「${cap.name}」。`;
  if (tier === "write") return `接下来要执行写操作「${cap.name}」，需要你确认。`;
  return `注意，这是破坏性操作「${cap.name}」，必须确认后才能执行。`;
}

async function* streamTextAsync(text: string, delayMs: number): AsyncGenerator<AguiEvent> {
  const messageId = randomUUID();
  yield { type: "TEXT_MESSAGE_START", messageId, role: "assistant" };
  for (const delta of chunkText(text)) {
    yield { type: "TEXT_MESSAGE_CONTENT", messageId, delta };
    await sleep(delayMs);
  }
  yield { type: "TEXT_MESSAGE_END", messageId };
}

/** 一轮运行：脚本化事件源，但事件顺序、工具调用、审批中断都走真实 AG-UI 1.0 语义。 */
export async function* runAgent(input: RunAgentInput, deps: AgentDeps): AsyncGenerator<AguiEvent> {
  const delayMs = deps.delayMs ?? 12;
  const threadId = input.threadId ?? randomUUID();
  const runId = input.runId ?? randomUUID();
  yield { type: "RUN_STARTED", threadId, runId, protocolVersion: "1.0" };

  if (Array.isArray(input.resume) && input.resume.length > 0) {
    yield* resumeRun(input, deps, { threadId, runId, delayMs });
    return;
  }

  const text = lastUserText(input);
  const ops = planOps(text, deps.state);
  if (ops.length === 0) {
    yield* streamTextAsync(
      "AG-UI spike 已连上。试试「放大一级，然后删掉管线图层」：会看到一次只读工具调用，以及一次需要审批的写操作。",
      delayMs,
    );
    yield { type: "RUN_FINISHED", threadId, runId, outcome: { type: "success" } };
    return;
  }

  let executed = 0;
  for (const op of ops) {
    const cap = findCapability(deps.spec, op.id);
    if (!cap) {
      yield* streamTextAsync(`能力清单里没有「${op.id}」，已跳过。`, delayMs);
      continue;
    }
    const tier = tierOf(cap);
    yield* streamTextAsync(sentenceFor(cap, tier), delayMs);

    const toolCallId = randomUUID();
    yield { type: "TOOL_CALL_START", toolCallId, toolCallName: cap.id };
    yield { type: "TOOL_CALL_ARGS", toolCallId, delta: JSON.stringify(op.params) };
    yield { type: "TOOL_CALL_END", toolCallId };

    if (requiresApproval(tier)) {
      const pending = deps.approvals.issue({
        threadId,
        runId,
        toolCallId,
        capabilityId: cap.id,
        params: op.params,
        input: text,
        tier,
      });
      deps.audit.record({
        actor: "agent",
        input: text,
        action: cap.id,
        tier,
        params: op.params,
        decision: "blocked_pending_approval",
        result: "等待人工审批，未执行",
        threadId,
        runId,
        toolCallId,
        approvalToken: pending.token,
      });
      yield {
        type: "RUN_FINISHED",
        threadId,
        runId,
        outcome: {
          type: "interrupt",
          interrupts: [
            {
              id: pending.token,
              reason: "tool_approval",
              message: `${tier === "destructive" ? "破坏性" : "写"}操作「${cap.name}」需要审批：${JSON.stringify(op.params)}`,
              toolCallId,
              responseSchema: {
                type: "object",
                required: ["approved"],
                properties: {
                  approved: { type: "boolean" },
                  decidedBy: { type: "string" },
                },
              },
              metadata: { capabilityId: cap.id, tier, params: op.params },
            },
          ],
        },
      };
      return;
    }

    const result = executeCapability(deps.state, cap.id, op.params);
    deps.audit.record({
      actor: "agent",
      input: text,
      action: cap.id,
      tier,
      params: op.params,
      decision: "auto",
      result: result.message,
      threadId,
      runId,
      toolCallId,
    });
    yield {
      type: "TOOL_CALL_RESULT",
      messageId: randomUUID(),
      toolCallId,
      content: result.message,
      role: "tool",
    };
    if (result.ok) executed += 1;
  }

  yield* streamTextAsync(`本轮已执行 ${executed} 项只读操作，写操作仍在等待审批。`, delayMs);
  yield { type: "RUN_FINISHED", threadId, runId, outcome: { type: "success" } };
}

type RunContext = { threadId: string; runId: string; delayMs: number };

async function* resumeRun(
  input: RunAgentInput,
  deps: AgentDeps,
  ctx: RunContext,
): AsyncGenerator<AguiEvent> {
  const entry = input.resume?.[0];
  const token = typeof entry?.interruptId === "string" ? entry.interruptId : "";
  const taken = deps.approvals.take(token, ctx.threadId);
  if (!taken.ok) {
    deps.audit.record({
      actor: "unknown",
      input: "",
      action: "unknown",
      tier: "write",
      params: {},
      decision: "rejected",
      result: `审批 token 被拒绝：${taken.code}`,
      threadId: ctx.threadId,
      runId: ctx.runId,
      toolCallId: "",
    });
    yield {
      type: "RUN_ERROR",
      message: `审批 token 无效、已过期或不属于本会话（${taken.code}）`,
      code: "INVALID_APPROVAL",
    };
    return;
  }

  const pending = taken.record;
  const payload = isRecord(entry?.payload) ? entry.payload : {};
  const decidedBy = typeof payload.decidedBy === "string" && payload.decidedBy ? payload.decidedBy : "unknown";
  const approved = entry?.status === "resolved" && payload.approved === true;

  if (!approved) {
    deps.audit.record({
      actor: decidedBy,
      input: pending.input,
      action: pending.capabilityId,
      tier: pending.tier,
      params: pending.params,
      decision: "rejected",
      result: "人工拒绝，未执行",
      threadId: ctx.threadId,
      runId: ctx.runId,
      toolCallId: pending.toolCallId,
      approvalToken: pending.token,
    });
    yield {
      type: "TOOL_CALL_RESULT",
      messageId: randomUUID(),
      toolCallId: pending.toolCallId,
      content: "审批未通过，操作已取消",
      role: "tool",
    };
    yield* streamTextAsync("已取消，未执行该操作。", ctx.delayMs);
    yield { type: "RUN_FINISHED", threadId: ctx.threadId, runId: ctx.runId, outcome: { type: "success" } };
    return;
  }

  const result = executeCapability(deps.state, pending.capabilityId, pending.params);
  deps.audit.record({
    actor: decidedBy,
    input: pending.input,
    action: pending.capabilityId,
    tier: pending.tier,
    params: pending.params,
    decision: "approved",
    result: result.message,
    threadId: ctx.threadId,
    runId: ctx.runId,
    toolCallId: pending.toolCallId,
    approvalToken: pending.token,
  });
  yield {
    type: "TOOL_CALL_RESULT",
    messageId: randomUUID(),
    toolCallId: pending.toolCallId,
    content: result.message,
    role: "tool",
  };
  yield* streamTextAsync(`审批通过：${result.message}。`, ctx.delayMs);
  yield { type: "RUN_FINISHED", threadId: ctx.threadId, runId: ctx.runId, outcome: { type: "success" } };
}
