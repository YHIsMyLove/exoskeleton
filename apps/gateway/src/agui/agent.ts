/**
 * M4：把 opencode 的一轮对话包成进程内 AG-UI agent。
 *
 * 与旧 SSE 的关系：
 * - 只读复用 agent-server 的 v1 adapter 与 BrowserEvent，不改 /api/events 的既有行为
 * - 工具审批沿用 capability-mcp 的 token：NEEDS_CONFIRM → interrupt，
 *   批准走 runConfirmed 并把真实执行结果回写同一 opencode 会话续跑一轮（让模型基于事实汇报）；
 *   拒绝走 rejectConfirmed；审计带 threadId，自动确认带 auto 标识。
 *
 * 并发纪律：
 * - 所有能力调用最终都落到桥上的「单活动页面」，两个 run 同时操作同一张图会互相干扰；
 * - 且 opencode 1.19.3 的 MCP 回调不带 sessionID，ToolRuntime 兜底白名单只反映当前活跃 run。
 * - 因此用共享 RunGate（clone 间共享）保证同一时刻只有一个 run 处于模型执行窗口，其余 FIFO 排队。
 */
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { AbstractAgent } from "@ag-ui/client";
import type { BaseEvent, Context, RunAgentInput } from "@ag-ui/core";
import { createV1Adapter } from "@exoskeleton/agent-server";
import type { ToolRuntime } from "@exoskeleton/capability-mcp";
import { Observable } from "rxjs";
import { createAguiTranslator, type PendingApproval, toInterrupts } from "./events.js";

/** opencode SDK 的最小面：测试用假 client 即可驱动整条链路。 */
export interface AguiClient {
  session: {
    create(input?: unknown): Promise<{ data?: { id?: string } }>;
    promptAsync(input: unknown): Promise<{ error?: unknown }>;
    /** opencode SDK 的会话中止；取消前端 run 时尽力叫停后台执行。 */
    abort?(input: unknown): Promise<unknown>;
  };
  event: {
    subscribe(input: unknown): Promise<{ stream?: AsyncIterable<unknown> }>;
  };
}

export interface ExoAgentOptions {
  client: AguiClient;
  /** 进程内工具运行时；子进程 MCP 模式下没有，审批恢复会明确失败。 */
  runtime?: ToolRuntime;
  model: { providerID: string; modelID: string };
  buildSystemPrompt: (userText: string) => string;
  turnContextFile: string;
  toolTitles?: Record<string, string>;
  runTimeoutMs?: number;
  /** 审计决策人前缀，最终写成 `user:<threadId>`。 */
  actorPrefix?: string;
}

const DEFAULT_RUN_TIMEOUT_MS = 120_000;
const MAX_PENDING_APPROVALS = 200;
const MAX_THREAD_USER_TEXTS = 500;
/** 短确认语/标点继承上一任务允许集的时间窗。 */
const FOLLOW_UP_WINDOW_MS = 5 * 60_000;
const FOLLOW_UP_PUNCTUATION = /[\s，。,.!！?？~～、…]/g;
const PURE_FOLLOW_UP =
  /^(确认|好|好的|好呀|嗯|嗯嗯|是|是的|可以|行|执行|继续|对|同意|批准|ok|yes|吧|啦|了)+$/i;

export interface TurnTask {
  text: string;
  at: number;
}

/** 纯标点或短确认语（「。」「嗯。」「确认，确认。」）：本身不含任务语义。 */
export function isShortFollowUp(text: string): boolean {
  const compact = text.replace(FOLLOW_UP_PUNCTUATION, "");
  if (compact.length === 0) return true;
  if (compact.length > 16) return false;
  return PURE_FOLLOW_UP.test(compact);
}

/** 短确认语在时间窗内拼上一条任务文本供本轮允许集检索；否则按新任务处理。 */
export function composeTurnUserText(
  previous: TurnTask | undefined,
  message: string,
  now: number,
): string {
  if (!isShortFollowUp(message)) return message;
  if (!previous) return message;
  if (now - previous.at > FOLLOW_UP_WINDOW_MS) return message;
  return `${previous.text} ${message}`;
}
/**
 * 把 AG-UI 本轮 context（如 CopilotKit 生成式 UI 中间件注入的指南）附到系统提示末尾。
 * 只透过 `value`，空 context 原样返回。
 */
export function withRunContext(system: string, context: readonly Context[] | undefined): string {
  if (!context || context.length === 0) return system;
  const parts = context.map((entry) => (entry.value ?? "").trim()).filter((value) => value !== "");
  if (parts.length === 0) return system;
  return `${system}\n\n【本轮上下文】\n${parts.join("\n\n")}`;
}

const DEFAULT_TOOL_TITLES: Record<string, string> = {
  call_capability: "调用页面能力",
  read: "读取能力文档",
};

/**
 * 可取消互斥闸门。ExoAgent 入口会取消所有旧 run（最新优先），因此不会形成 FIFO 待执行队列；
 * 闸门只保证同一时刻恰好一个 run 进入模型执行窗口。
 */
export class RunGate {
  private tail: Promise<void> = Promise.resolve();

  acquire(signal?: AbortSignal): Promise<(() => void) | null> {
    let releaseSlot!: () => void;
    const mySlot = new Promise<void>((resolve) => {
      releaseSlot = resolve;
    });
    const prev = this.tail;
    this.tail = prev.then(() => mySlot);

    return new Promise((resolve) => {
      let settled = false;
      const cleanup = (): void => {
        if (signal) signal.removeEventListener("abort", onAbort);
      };
      const onAbort = (): void => {
        if (settled) return;
        settled = true;
        releaseSlot();
        cleanup();
        resolve(null);
      };
      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      void prev.then(() => {
        if (settled) return;
        settled = true;
        cleanup();
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          releaseSlot();
        });
      });
    });
  }
}

/** 从 opencode 原始事件里取 sessionID（与 map-chat-server events.ts 同规则）。 */
function sessionIdOf(raw: unknown): string | undefined {
  const outer = raw as { payload?: unknown } | undefined;
  const event = (outer?.payload ?? raw) as
    | { properties?: { sessionID?: string; part?: { sessionID?: string } } }
    | undefined;
  return event?.properties?.sessionID ?? event?.properties?.part?.sessionID;
}

/** 本轮用户原话：取最后一条 user 消息的文本部分。 */
export function lastUserText(messages: unknown): string {
  if (!Array.isArray(messages)) return "";
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index] as { role?: string; content?: unknown } | undefined;
    if (message?.role !== "user") continue;
    if (typeof message.content === "string") return message.content.trim();
    if (Array.isArray(message.content)) {
      return message.content
        .map((part) => {
          const item = part as { type?: string; text?: string };
          return item.type === "text" ? (item.text ?? "") : "";
        })
        .join("")
        .trim();
    }
    return "";
  }
  return "";
}

function replyText(result: { content: Array<{ type: string; text?: string }> }): string {
  return result.content.map((part) => (part.type === "text" ? (part.text ?? "") : "")).join("\n");
}

type NextResult = IteratorResult<unknown> | "timeout" | "aborted";

/** 单步读取带超时/取消：opencode 卡住或被 stop 时必须能立刻收尾，不能吊死客户端。 */
async function nextWithTimeout(
  iterator: AsyncIterator<unknown>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<NextResult> {
  if (signal?.aborted) return "aborted";
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), timeoutMs);
    timer.unref();
  });
  const racers: Array<Promise<NextResult>> = [iterator.next(), timeout];
  if (signal) {
    racers.push(
      new Promise<"aborted">((resolve) => {
        onAbort = () => resolve("aborted");
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    );
  }
  try {
    return await Promise.race(racers);
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  }
}

/** 等 promise 完成，但 signal 中止时立即返回 "aborted"（避免 promptAsync 挂起卡住闸门）。 */
async function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T | "aborted"> {
  if (!signal) return promise;
  if (signal.aborted) return "aborted";
  return new Promise<T | "aborted">((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      resolve("aborted");
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

type TurnStreamResult =
  | { kind: "done"; closing: ReturnType<ReturnType<typeof createAguiTranslator>["finish"]> }
  | { kind: "stopped" }
  | { kind: "error"; message: string; code: string };

interface PromptTurnInput {
  sessionID: string;
  promptText: string;
  system: string;
  turnUserText: string;
  threadId: string;
  emit: (event: BaseEvent) => void;
  isStopped: () => boolean;
  signal?: AbortSignal;
}

export class ExoAgent extends AbstractAgent {
  private readonly options: ExoAgentOptions;
  private readonly threadSessions = new Map<string, string>();
  private readonly threadUserTexts = new Map<string, string>();
  private readonly threadTasks = new Map<string, TurnTask>();
  private readonly approvals = new Map<string, PendingApproval>();
  /** threadId → 该线程当前待审批 token 集合；新指令抢占时据此作废旧审批。 */
  private readonly threadApprovals = new Map<string, Set<string>>();
  /** 已作废/已消费的旧 token：旧轮事件回放时据此过滤 interrupt。 */
  private readonly invalidatedTokens = new Set<string>();
  /** threadId → 最近一次 session.abort 的 Promise；新 run 需等旧 abort 完成再发 prompt。 */
  private readonly threadAborts = new Map<string, Promise<unknown>>();
  /** 所有 clone 共享的活跃/待执行 run；新 run 会取消旧 run（最新优先，不排队）。 */
  private readonly activeRuns = new Map<symbol, { cancel: () => void; threadId: string }>();
  /** 共享互斥闸门：clone 后仍指向同一个实例。 */
  private readonly gate = new RunGate();

  constructor(options: ExoAgentOptions) {
    super({ agentId: "exo", description: "外骨骼地图助手（opencode + 页面能力桥）" });
    this.options = options;
  }

  /**
   * CopilotKit 每次请求会 clone agent；AbstractAgent.clone 走 Object.create，
   * 只拷基类字段，子类状态（会话映射/待审批表/运行闸门）必须在这里显式共享。
   */
  clone(): this {
    const next = super.clone() as this;
    return Object.assign(next, {
      options: this.options,
      threadSessions: this.threadSessions,
      threadUserTexts: this.threadUserTexts,
      threadTasks: this.threadTasks,
      approvals: this.approvals,
      threadApprovals: this.threadApprovals,
      invalidatedTokens: this.invalidatedTokens,
      threadAborts: this.threadAborts,
      activeRuns: this.activeRuns,
      gate: this.gate,
    });
  }

  /** runner.stop / stop 路由调用：中止所有活跃/等待中的旧 run 并通知 opencode 中断。 */
  abortRun(threadId?: string): void {
    for (const entry of [...this.activeRuns.values()]) {
      if (threadId === undefined || entry.threadId === threadId) entry.cancel();
    }
  }

  run(input: RunAgentInput): Observable<BaseEvent> {
    return new Observable<BaseEvent>((subscriber) => {
      let unsubscribed = false;
      let cancelled = false;
      let settled = false;
      const stopController = new AbortController();
      const emit = (event: BaseEvent): void => {
        if (!cancelled) subscriber.next(event);
      };
      const abortSession = (): void => {
        if (settled) return;
        // 前端或 runner.stop 取消后立刻叫停 opencode 会话；记录 Promise 供后续新 run 等待完成再发 prompt
        const threadId = input.threadId;
        const sessionID = this.threadSessions.get(threadId);
        const abort = this.options.client.session.abort;
        if (!sessionID || !abort) return;
        const promise = Promise.resolve(
          abort.call(this.options.client.session, { path: { id: sessionID } }),
        ).catch(() => undefined);
        this.threadAborts.set(threadId, promise);
      };
      const cancel = (): void => {
        if (cancelled) return;
        cancelled = true;
        stopController.abort();
        abortSession();
      };
      const runKey = Symbol("run");
      this.activeRuns.set(runKey, { cancel, threadId: input.threadId });
      // 最新优先：新 run 到来立刻中止所有旧 run（含等待闸门的旧 run），不保留 FIFO 队列
      for (const [key, entry] of [...this.activeRuns]) {
        if (key !== runKey) entry.cancel();
      }
      const work =
        input.resume !== undefined && input.resume.length > 0
          ? this.resumeRun(input, emit, () => cancelled, stopController.signal)
          : this.chatRun(input, emit, () => cancelled, stopController.signal);
      work
        .catch((error: unknown) => {
          if (cancelled) return;
          emit({
            type: "RUN_ERROR",
            message: error instanceof Error ? error.message : String(error),
            code: "AGUI_RUN_FAILED",
          } as BaseEvent);
        })
        .finally(() => {
          settled = true;
          this.activeRuns.delete(runKey);
          if (!unsubscribed) subscriber.complete();
        });
      return () => {
        this.activeRuns.delete(runKey);
        if (unsubscribed) return;
        unsubscribed = true;
        cancel();
      };
    });
  }

  private actorOf(threadId: string): string {
    return `${this.options.actorPrefix ?? "user"}:${threadId}`;
  }

  private rememberUserText(threadId: string, text: string): void {
    this.threadUserTexts.set(threadId, text);
    if (this.threadUserTexts.size > MAX_THREAD_USER_TEXTS) {
      const oldest = this.threadUserTexts.keys().next().value;
      if (oldest !== undefined) this.threadUserTexts.delete(oldest);
    }
  }

  private rememberTask(threadId: string, task: TurnTask): void {
    this.threadTasks.set(threadId, task);
    if (this.threadTasks.size > MAX_THREAD_USER_TEXTS) {
      const oldest = this.threadTasks.keys().next().value;
      if (oldest !== undefined) this.threadTasks.delete(oldest);
    }
  }

  private async sessionFor(threadId: string): Promise<string> {
    const existing = this.threadSessions.get(threadId);
    if (existing) return existing;
    const created = await this.options.client.session.create({ body: { title: "agui" } });
    const sessionID = created.data?.id;
    if (!sessionID) throw new Error("session.create 未返回 id");
    this.threadSessions.set(threadId, sessionID);
    return sessionID;
  }

  /** 跑一轮 prompt 并把 opencode 事件流转成 AG-UI 事件（订阅用完即关，不留常驻流）。 */
  private async streamPromptTurn(input: PromptTurnInput): Promise<TurnStreamResult> {
    const { sessionID, threadId, emit, isStopped, signal } = input;
    const runtime = this.options.runtime;
    runtime?.setTurnContext(input.turnUserText);
    runtime?.setSession(sessionID);
    runtime?.setThreadId(threadId);
    // 子进程 MCP 模式靠这个文件拿到同一份原话；进程内模式内存值优先
    try {
      writeFileSync(this.options.turnContextFile, input.turnUserText, "utf8");
    } catch {
      // 写不了只影响子进程兜底，进程内模式不受影响
    }

    // 先订阅再 prompt：避免 opencode 在订阅建立前就把首帧发完
    const sub = await this.options.client.event.subscribe({});
    if (!sub.stream) throw new Error("event.subscribe 未返回 stream");
    if (signal?.aborted || isStopped()) {
      await sub.stream[Symbol.asyncIterator]()
        .return?.(undefined)
        .catch(() => undefined);
      return { kind: "stopped" };
    }
    const sent = await raceAbort(
      this.options.client.session.promptAsync({
        path: { id: sessionID },
        body: {
          parts: [{ type: "text", text: input.promptText }],
          model: { ...this.options.model },
          system: input.system,
        },
      }),
      signal,
    );
    if (sent === "aborted") {
      const iterator = sub.stream[Symbol.asyncIterator]();
      await Promise.race([
        iterator.return?.(undefined)?.catch(() => undefined) ?? Promise.resolve(),
        new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 50);
          timer.unref?.();
        }),
      ]);
      return { kind: "stopped" };
    }
    if (sent.error) throw new Error(String(sent.error));

    const adapter = createV1Adapter();
    const translator = createAguiTranslator();
    const iterator = sub.stream[Symbol.asyncIterator]();
    const deadline = Date.now() + (this.options.runTimeoutMs ?? DEFAULT_RUN_TIMEOUT_MS);

    try {
      while (!isStopped()) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          return { kind: "error", message: "run 超时", code: "AGUI_TIMEOUT" };
        }
        const next = await nextWithTimeout(iterator, remaining, signal);
        if (next === "aborted") return { kind: "stopped" };
        if (next === "timeout") {
          return { kind: "error", message: "run 超时", code: "AGUI_TIMEOUT" };
        }
        if (next.done) break;
        if (sessionIdOf(next.value) !== sessionID) continue;

        let finished = false;
        for (const event of adapter.translate(next.value, {
          sessionID,
          toolTitles: this.options.toolTitles ?? DEFAULT_TOOL_TITLES,
        })) {
          for (const agui of translator.feed(event)) emit(agui);
          if (event.type === "error") {
            return { kind: "error", message: event.message, code: "AGUI_SESSION_ERROR" };
          }
          if (event.type === "done") finished = true;
        }
        if (finished) break;
      }
    } finally {
      const closing = iterator.return?.(undefined);
      if (closing) {
        // 取消时 iterator.next() 可能仍挂起，return() 不会立刻 settle；最多等 50ms 防止 run 收尾被拖住
        await Promise.race([
          closing.catch(() => undefined),
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 50);
            timer.unref?.();
          }),
        ]);
      }
    }
    if (isStopped() || signal?.aborted) return { kind: "stopped" };
    return { kind: "done", closing: translator.finish() };
  }

  private emitTurnResult(
    result: TurnStreamResult,
    emit: (event: BaseEvent) => void,
    threadId: string,
  ): { finished: boolean; interrupts: PendingApproval[] } {
    if (result.kind === "stopped") return { finished: false, interrupts: [] };
    if (result.kind === "error") {
      emit({
        type: "RUN_ERROR",
        message: result.message,
        code: result.code,
      } as BaseEvent);
      return { finished: false, interrupts: [] };
    }
    for (const event of result.closing.events) emit(event);
    // 旧轮待审批 token 已作废：同会话事件流回放旧 tool part 时不再当作本轮 interrupt
    const interrupts = result.closing.interrupts.filter(
      (approval) => !this.invalidatedTokens.has(approval.token),
    );
    for (const approval of interrupts) {
      this.rememberApproval(threadId, approval);
    }
    return { finished: true, interrupts };
  }

  private async chatRun(
    input: RunAgentInput,
    emit: (event: BaseEvent) => void,
    isStopped: () => boolean,
    signal: AbortSignal,
  ): Promise<void> {
    const threadId = input.threadId || randomUUID();
    const runId = input.runId || randomUUID();
    emit({ type: "RUN_STARTED", threadId, runId } as BaseEvent);

    const message = lastUserText(input.messages);
    if (message === "") {
      emit({ type: "RUN_ERROR", message: "缺少用户消息", code: "AGUI_NO_MESSAGE" } as BaseEvent);
      return;
    }

    const release = await this.gate.acquire(signal);
    if (!release) return;
    try {
      if (signal.aborted || isStopped()) return;
      // 抢占新指令：旧 run 的 session.abort 先完成，再作废旧审批并启动新 prompt（不等首个工具结果）
      await this.awaitThreadAbort(threadId);
      if (signal.aborted || isStopped()) return;
      this.invalidateThreadApprovals(threadId);
      const now = Date.now();
      const turnUserText = composeTurnUserText(this.threadTasks.get(threadId), message, now);
      if (!isShortFollowUp(message)) this.rememberTask(threadId, { text: message, at: now });
      this.rememberUserText(threadId, turnUserText);
      const sessionID = await this.sessionFor(threadId);
      if (signal.aborted || isStopped()) return;
      const result = await this.streamPromptTurn({
        sessionID,
        promptText: message,
        system: withRunContext(this.options.buildSystemPrompt(turnUserText), input.context),
        turnUserText,
        threadId,
        emit,
        isStopped,
        signal,
      });
      if (isStopped()) return;
      const { finished, interrupts } = this.emitTurnResult(result, emit, threadId);
      if (!finished) return;
      emit({
        type: "RUN_FINISHED",
        threadId,
        runId,
        outcome:
          interrupts.length > 0
            ? { type: "interrupt", interrupts: toInterrupts(interrupts) }
            : { type: "success" },
      } as BaseEvent);
    } finally {
      release();
    }
  }

  private rememberApproval(threadId: string, approval: PendingApproval): void {
    this.approvals.set(approval.token, approval);
    let tokens = this.threadApprovals.get(threadId);
    if (!tokens) {
      tokens = new Set<string>();
      this.threadApprovals.set(threadId, tokens);
    }
    tokens.add(approval.token);
    if (this.approvals.size > MAX_PENDING_APPROVALS) {
      const oldest = this.approvals.keys().next().value;
      if (oldest !== undefined) this.approvals.delete(oldest);
    }
  }

  private markTokenInvalidated(token: string): void {
    if (this.invalidatedTokens.size >= MAX_PENDING_APPROVALS * 5) this.invalidatedTokens.clear();
    this.invalidatedTokens.add(token);
  }

  private forgetApproval(threadId: string, token: string): void {
    this.approvals.delete(token);
    const tokens = this.threadApprovals.get(threadId);
    if (tokens) {
      tokens.delete(token);
      if (tokens.size === 0) this.threadApprovals.delete(threadId);
    }
    this.markTokenInvalidated(token);
  }

  /** 新指令抢占：作废该线程所有旧待审批 token（runtime 侧同步删除），防止旧 interrupt 串入新 run。 */
  private invalidateThreadApprovals(threadId: string): void {
    const tokens = this.threadApprovals.get(threadId);
    if (!tokens) return;
    this.threadApprovals.delete(threadId);
    for (const token of [...tokens]) {
      const pending = this.approvals.get(token);
      this.approvals.delete(token);
      if (pending) {
        this.options.runtime?.rejectConfirmed(pending.token, {
          actor: this.actorOf(threadId),
          threadId,
        });
      }
      this.markTokenInvalidated(token);
    }
  }

  /** 等旧 run 的 session.abort 完成后再启动同线程新 prompt。 */
  private async awaitThreadAbort(threadId: string): Promise<void> {
    const pending = this.threadAborts.get(threadId);
    if (!pending) return;
    await pending;
    if (this.threadAborts.get(threadId) === pending) this.threadAborts.delete(threadId);
  }

  /** resume 是新 run：先执行批准/拒绝，再把真实结果回写同一 opencode 会话让模型总结收尾。 */
  private async resumeRun(
    input: RunAgentInput,
    emit: (event: BaseEvent) => void,
    isStopped: () => boolean,
    signal: AbortSignal,
  ): Promise<void> {
    const threadId = input.threadId || randomUUID();
    const runId = input.runId || randomUUID();
    emit({ type: "RUN_STARTED", threadId, runId } as BaseEvent);

    const release = await this.gate.acquire(signal);
    if (!release) return;
    try {
      if (signal.aborted || isStopped()) return;
      await this.awaitThreadAbort(threadId);
      if (signal.aborted || isStopped()) return;
      const runtime = this.options.runtime;
      const sessionID = this.threadSessions.get(threadId);
      const feedbacks: string[] = [];
      let executedAny = false;

      for (const entry of input.resume ?? []) {
        const pending = this.approvals.get(entry.interruptId);
        const toolCallId = pending?.toolCallId ?? entry.interruptId;
        const label = pending
          ? `能力 ${pending.operation}（参数 ${JSON.stringify(pending.params)}）`
          : `工具调用 ${toolCallId}`;

        if (entry.status === "cancelled") {
          if (pending) {
            runtime?.rejectConfirmed(pending.token, {
              actor: this.actorOf(threadId),
              threadId,
            });
            this.forgetApproval(threadId, pending.token);
          }
          const content = "REJECTED: 用户拒绝执行";
          feedbacks.push(`${label}：用户拒绝了该操作，未执行（${content}）。`);
          emit({
            type: "TOOL_CALL_RESULT",
            messageId: `resume-${entry.interruptId}-cancelled`,
            toolCallId,
            content,
            role: "tool",
          } as BaseEvent);
          executedAny = true;
          continue;
        }

        if (runtime === undefined) {
          const content = "UNAVAILABLE: 确认通道未启用（子进程 MCP 模式）";
          feedbacks.push(`${label}：确认通道不可用（${content}），未执行。`);
          emit({
            type: "TOOL_CALL_RESULT",
            messageId: `resume-${entry.interruptId}-unavailable`,
            toolCallId,
            content,
            role: "tool",
          } as BaseEvent);
          executedAny = true;
          continue;
        }

        const payload = entry.payload as { receipt?: string; auto?: boolean } | undefined;
        const receipt = payload?.receipt ?? pending?.receipt;
        const auto = payload?.auto === true;
        const reply = await runtime.runWithContext(
          { sessionId: sessionID ?? "", threadId, source: "confirm" },
          () =>
            runtime.runConfirmed(pending?.token ?? entry.interruptId, pending?.params ?? {}, {
              actor: this.actorOf(threadId),
              threadId,
              ...(receipt === undefined ? {} : { receipt }),
              ...(auto ? { auto: true } : {}),
            }),
        );
        if (pending) this.forgetApproval(threadId, pending.token);
        const content = replyText(reply);
        feedbacks.push(
          `${label}：${auto ? "用户开启了跳过确认（自动批准）" : "用户已批准"}，实际执行返回：${content}`,
        );
        executedAny = true;
        emit({
          type: "TOOL_CALL_RESULT",
          messageId: `resume-${entry.interruptId}-result`,
          toolCallId,
          content,
          role: "tool",
        } as BaseEvent);
      }

      // 回写模型会话并续跑一轮：让 opencode 会话历史与真实世界一致，前端也能拿到模型的自然语言汇报
      const userText =
        this.threadUserTexts.get(threadId) || lastUserText(input.messages) || "审批结果确认";
      const baseSystem = withRunContext(this.options.buildSystemPrompt(userText), input.context);
      const summarySystem =
        baseSystem +
        "\n\n【当前轮规则】这是审批结果回执轮：用户刚对上一轮待确认操作做了决定，真实执行结果已作为最新一条消息给出。" +
        "请直接根据回执里的真实结果（成功/失败/拒绝及原因）用一两句话向用户汇报结论；" +
        "不要重复执行刚才已处理的操作。";
      if (executedAny && !isStopped() && !signal.aborted) {
        const followSessionID = sessionID ?? (await this.sessionFor(threadId));
        const result = await this.streamPromptTurn({
          sessionID: followSessionID,
          promptText: `[系统审批回执 · 请汇报结果]\n${feedbacks.join("\n")}`,
          system: summarySystem,
          turnUserText: userText,
          threadId,
          emit,
          isStopped,
          signal,
        });
        if (isStopped()) return;
        const { finished, interrupts } = this.emitTurnResult(result, emit, threadId);
        if (!finished) return;
        emit({
          type: "RUN_FINISHED",
          threadId,
          runId,
          outcome:
            interrupts.length > 0
              ? { type: "interrupt", interrupts: toInterrupts(interrupts) }
              : { type: "success" },
        } as BaseEvent);
        return;
      }

      emit({
        type: "RUN_FINISHED",
        threadId,
        runId,
        outcome: { type: "success" },
      } as BaseEvent);
    } finally {
      release();
    }
  }
}
