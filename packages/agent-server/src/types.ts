/**
 * 统一浏览器事件契约。
 *
 * 这是 agent-server 的核心价值：opencode 两代协议的事件形状完全不同，
 * 上层（前端 SSE 消费方）只认这一份形状，adapter 负责各自的翻译。
 *
 * 字段命名刻意保持与 exoskeleton 早期前端约定一致（type/tool/status 等），
 * 这样已有页面无需改动即可切到新协议。
 */

/** 工具调用的生命周期状态。 */
export type ToolStatus = "pending" | "running" | "completed" | "error";

export interface ToolState {
  status: ToolStatus;
  input?: Record<string, unknown>;
  output?: string;
  error?: string;
  title?: string;
}

/** 一次工具调用（按 callID 归并增量）。 */
export interface ToolPart {
  callID: string;
  tool: string;
  state: ToolState;
}

/** 发送给浏览器的统一事件。 */
export type BrowserEvent =
  /** 正文增量：直接追加到气泡。 */
  | { type: "delta"; messageID: string; delta: string }
  /** 思考增量：默认不渲染，调试面板可选用。 */
  | { type: "reasoning"; messageID: string; delta: string }
  /** 工具调用（含状态更新，同一 callID 会多次推送）。 */
  | { type: "tool"; part: ToolPart }
  /** 会话状态变化（如 running / idle）。 */
  | { type: "status"; status: string }
  /** 本轮结束：前端解除 busy。 */
  | { type: "done" }
  /** 出错：message 已脱敏，可直接展示。 */
  | { type: "error"; message: string };

/**
 * adapter 的输入：一条原始事件（形状由各协议自定）+ 该会话的上下文。
 * adapter 返回 0~N 个统一事件；返回空数组表示这条事件不需要下发。
 */
export interface AdapterContext {
  /** 只处理属于该会话的事件，其余丢弃。 */
  sessionID: string;
  /** 工具调用名称 → 展示用标题（可选）。 */
  toolTitles?: Record<string, string>;
}

export type AdapterResult = BrowserEvent[];

/** 各 adapter 必须实现的签名。 */
export interface EventAdapter<RawEvent = unknown> {
  /** adapter 名，便于日志与健康检查。 */
  readonly name: string;
  /**
   * 翻译一条原始事件。
   * 纯函数：不读外部状态，不写日志，不抛异常（错误转成 error 事件）。
   * 需要跨事件记忆（如 partID→type 映射）时，由 adapter 工厂闭包持有。
   */
  translate(raw: RawEvent, ctx: AdapterContext): AdapterResult;
}
