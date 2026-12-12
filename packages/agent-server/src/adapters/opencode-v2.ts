/**
 * opencode 2.x `/api/event` 事件适配器（2026-12-06 实测）。
 *
 * 与 v1 的差异（全部来自真机抓包，非推断）：
 *  - 传输从 SDK `client.event.subscribe()` 换成裸 SSE `GET /api/event`
 *  - 事件统一结构 `{ id, created, type, data, location?, durable? }`
 *  - 取值路径是 `data.*`，不再是 `properties.*`
 *  - **正文与思考是两种不同事件**（session.text.delta / session.reasoning.delta）
 *    → v1 那个 partID→type 的过滤补丁在这里完全不需要
 *  - 工具调用是分阶段的：input.started / input.ended / called / success / failed
 *
 * 已实测的事件类型（做 capmap 时新增类型请补到这里并加测试）：
 *   session.text.delta / session.text.ended
 *   session.reasoning.delta
 *   session.tool.input.started / input.ended / called / success / failed
 *   session.execution.started / session.step.started / session.step.ended
 */
import type { AdapterContext, BrowserEvent, EventAdapter, ToolPart, ToolStatus } from "../types.js";

interface WireData {
  sessionID?: string;
  assistantMessageID?: string;
  /** 正文/思考的序号 */
  ordinal?: number;
  /** 正文增量 */
  delta?: string;
  /** 完整文本（text.ended 或 tool.input.ended 时给） */
  text?: string;
  /** 工具调用 id */
  id?: string;
  /** 工具名 */
  name?: string;
  /** 工具入参（called 事件里给） */
  input?: unknown;
  /** 工具结果 content 数组 */
  content?: unknown;
  /** 失败原因 */
  error?: unknown;
  message?: string;
  tokens?: { input?: number; output?: number; reasoning?: number };
}

interface WireEvent {
  id?: string;
  created?: number;
  type?: string;
  data?: WireData;
  location?: { directory?: string };
  durable?: { aggregateID?: string; seq?: number; version?: number };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** 把工具结果的 content 数组压成可读文本。 */
function flattenContent(content: unknown): string | undefined {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const item of content) {
    const record = asRecord(item);
    if (!record) continue;
    if (typeof record.text === "string") parts.push(record.text);
  }
  return parts.length > 0 ? parts.join("\n") : undefined;
}

function describeError(error: unknown): string {
  if (!error) return "未知错误";
  if (typeof error === "string") return error;
  const record = asRecord(error);
  if (record) {
    const message = record.message;
    if (typeof message === "string" && message) return message;
  }
  return JSON.stringify(error);
}

/** input.ended 给的是 JSON 文本，解析失败就当作无入参，不能让整个事件报错。 */
function parseInputText(text: unknown): Record<string, unknown> | undefined {
  if (typeof text !== "string" || !text.trim()) return undefined;
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return undefined;
  }
}

const _KNOWN_STATUS: ReadonlySet<string> = new Set(["pending", "running", "completed", "error"]);

export interface V2Adapter extends EventAdapter {
  /** 当前跟踪的在途工具调用数，排查用。 */
  pendingTools: () => number;
}

/**
 * 创建 v2 adapter。
 *
 * 需要跨事件记忆：工具的 `name` 在 `input.started` 给，而 `input` 在 `called` 给，
 * 结果在 `success/failed` 给。用户取消（无任何后续事件）时要能兜底结束，
 * 所以按 callID 记一份最小状态。
 */
export function createV2Adapter(): V2Adapter {
  /** callID → 已知的工具名与状态 */
  const calls = new Map<string, { tool: string; status: ToolStatus }>();
  const MAX_CALLS = 2000;

  function track(callID: string, patch: { tool?: string; status?: ToolStatus }): ToolPart {
    const prev = calls.get(callID) ?? { tool: "unknown", status: "pending" as ToolStatus };
    const next = {
      tool: patch.tool ?? prev.tool,
      status: patch.status ?? prev.status,
    };
    calls.set(callID, next);
    if (calls.size > MAX_CALLS) {
      const oldest = calls.keys().next().value;
      if (oldest !== undefined) calls.delete(oldest);
    }
    return { callID, tool: next.tool, state: { status: next.status } };
  }

  function translate(raw: unknown, ctx: AdapterContext): BrowserEvent[] {
    const event = raw as WireEvent | undefined;
    const data = event?.data;
    const type = event?.type;
    if (!type || !data) return [];

    // 全局事件（server.connected / project.updated 等）没有 sessionID，直接丢
    const sessionID = data.sessionID;
    if (!sessionID || sessionID !== ctx.sessionID) return [];

    switch (type) {
      case "session.text.delta":
        return typeof data.delta === "string"
          ? [{ type: "delta", messageID: data.assistantMessageID ?? "", delta: data.delta }]
          : [];

      case "session.reasoning.delta":
        return typeof data.delta === "string"
          ? [{ type: "reasoning", messageID: data.assistantMessageID ?? "", delta: data.delta }]
          : [];

      case "session.tool.input.started": {
        if (!data.id) return [];
        const part = track(data.id, { tool: data.name ?? "unknown", status: "running" });
        part.state.title = ctx.toolTitles?.[part.tool];
        return [{ type: "tool", part }];
      }

      case "session.tool.called": {
        if (!data.id) return [];
        const part = track(data.id, {
          tool: data.name ?? calls.get(data.id)?.tool,
          status: "running",
        });
        part.state.input = asRecord(data.input);
        part.state.title = ctx.toolTitles?.[part.tool];
        return [{ type: "tool", part }];
      }

      // input.ended 带完整入参文本（called 在部分版本可能不带 input），两者都推
      // 同 callID 会被前端按 callID 归并，重复推送是安全的
      case "session.tool.input.ended": {
        if (!data.id) return [];
        const part = track(data.id, {});
        const input = parseInputText(data.text ?? data.delta);
        if (input) part.state.input = input;
        return [{ type: "tool", part }];
      }

      case "session.tool.success": {
        if (!data.id) return [];
        const part = track(data.id, { status: "completed" });
        part.state.output = flattenContent(data.content);
        part.state.title = ctx.toolTitles?.[part.tool];
        return [{ type: "tool", part }];
      }

      case "session.tool.failed": {
        if (!data.id) return [];
        const part = track(data.id, { status: "error" });
        part.state.error = describeError(data.error);
        part.state.title = ctx.toolTitles?.[part.tool];
        return [{ type: "tool", part }];
      }

      case "session.execution.started":
        return [{ type: "status", status: "running" }];

      // 结束信号：OpenAPI V2Event 里明确存在这三个（execution.ended/idle 并不存在）
      case "session.execution.succeeded":
      case "session.execution.failed":
        return [{ type: "done" }];

      // 中断是异常终止，前端要解除 busy 且提示，不能静默当成功
      case "session.execution.interrupted":
        return [{ type: "error", message: "本轮执行被中断" }, { type: "done" }];

      case "session.error":
        return [{ type: "error", message: describeError(data.error ?? data.message) }];

      default:
        return [];
    }
  }

  return {
    name: "opencode-v2",
    translate,
    pendingTools: () => calls.size,
  };
}
