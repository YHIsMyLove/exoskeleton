/**
 * opencode SDK 1.3.2 事件适配器。
 *
 * 源协议（exoskeleton 现用）：
 *  - `message.part.delta`   properties.{sessionID, messageID, delta, partID, field}
 *  - `message.part.updated` properties.part = { id, type, sessionID, state? }
 *  - `session.status`       properties.status.type
 *  - `session.idle`         无字段
 *  - `session.error`        properties.error
 *
 * 一个真机坑（2026-11-26）：opencode 对 reasoning 也发 `field:"text"`，
 * 只是 partID 指向一个 type=reasoning 的 part。所以必须维护
 * partID → part.type 的映射，否则模型的英文思考会漏进正文气泡。
 */
import type { AdapterContext, BrowserEvent, EventAdapter, ToolPart, ToolStatus } from "../types.js";

/** SDK 事件的松散形状：字段随 type 变化，运行时取。 */
interface WireProperties {
  sessionID?: string;
  messageID?: string;
  partID?: string;
  delta?: string;
  field?: string;
  status?: { type?: string };
  error?: unknown;
  part?: {
    id?: string;
    type?: string;
    sessionID?: string;
    callID?: string;
    tool?: string;
    state?: { status?: string; input?: unknown; output?: unknown; error?: unknown; title?: string };
  };
}

interface WireEvent {
  type?: string;
  properties?: WireProperties;
  /** SDK 把事件包在 payload 里，部分版本直接给内层。 */
  payload?: WireEvent;
}

/** partID → part.type 映射上限，防止长会话无限增长。 */
const MAX_TRACKED_PARTS = 5000;

const VALID_TOOL_STATUS: ReadonlySet<string> = new Set([
  "pending",
  "running",
  "completed",
  "error",
]);

function toToolStatus(raw: string | undefined): ToolStatus {
  return raw && VALID_TOOL_STATUS.has(raw) ? (raw as ToolStatus) : "pending";
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function describeError(error: unknown): string {
  if (!error) return "未知错误";
  if (typeof error === "string") return error;
  const e = error as { name?: string; data?: { message?: string }; message?: string };
  return e.data?.message ?? e.message ?? e.name ?? JSON.stringify(error);
}

/** 统一取内层事件。 */
function unwrap(raw: unknown): WireEvent | undefined {
  const outer = raw as WireEvent | undefined;
  return outer?.payload ?? outer;
}

export interface V1Adapter extends EventAdapter {
  /** 当前跟踪的 part 数，测试与排查用。 */
  trackedParts: () => number;
}

/**
 * 创建 v1 adapter。
 *
 * 用工厂而非单例：partID→type 映射是跨事件状态，多会话/多实例场景下
 * 不应共享。调用方每个 server 实例建一个。
 */
export function createV1Adapter(): V1Adapter {
  const partTypes = new Map<string, string>();

  function trackPart(id: string, type: string): void {
    partTypes.set(id, type);
    if (partTypes.size > MAX_TRACKED_PARTS) {
      const oldest = partTypes.keys().next().value;
      if (oldest !== undefined) partTypes.delete(oldest);
    }
  }

  function translate(raw: unknown, ctx: AdapterContext): BrowserEvent[] {
    const event = unwrap(raw);
    const props = event?.properties;
    const type = event?.type;
    if (!props || !type) return [];

    const sessionID = props.sessionID ?? props.part?.sessionID ?? undefined;
    // 只转发目标会话的事件
    if (!sessionID || sessionID !== ctx.sessionID) return [];

    switch (type) {
      case "message.part.delta": {
        const { messageID, delta, partID } = props;
        if (!messageID || !delta) return [];
        // field 区分 text / reasoning 在 v1 不可靠，一律看 part 类型
        if (props.field !== "text") return [];
        const kind = partID ? partTypes.get(partID) : undefined;
        if (kind === "reasoning") {
          return [{ type: "reasoning", messageID, delta }];
        }
        return [{ type: "delta", messageID, delta }];
      }

      case "message.part.updated": {
        const part = props.part;
        if (!part?.id || !part.type) return [];
        trackPart(part.id, part.type);
        if (part.type !== "tool") return [];

        const state = part.state ?? {};
        const callID = part.callID ?? part.id;
        const tool = part.tool ?? "unknown";
        const toolPart: ToolPart = {
          callID,
          tool,
          state: {
            status: toToolStatus(state.status),
            input: asRecord(state.input),
            output: typeof state.output === "string" ? state.output : undefined,
            error: typeof state.error === "string" ? state.error : undefined,
            title: typeof state.title === "string" ? state.title : ctx.toolTitles?.[tool],
          },
        };
        return [{ type: "tool", part: toolPart }];
      }

      case "session.status": {
        const status = props.status?.type ?? "unknown";
        return [{ type: "status", status }];
      }

      case "session.idle":
        return [{ type: "done" }];

      case "session.error":
        return [{ type: "error", message: describeError(props.error) }];

      default:
        return [];
    }
  }

  return {
    name: "opencode-v1",
    translate,
    trackedParts: () => partTypes.size,
  };
}
