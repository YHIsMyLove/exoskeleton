/**
 * M4：把 opencode 的一轮对话包成进程内 AG-UI agent。
 *
 * 与旧 SSE 的关系：
 * - 只读复用 agent-server 的 v1 adapter 与 BrowserEvent，不改 /api/events 的既有行为
 * - 工具审批沿用 capability-mcp 的 token：NEEDS_CONFIRM → interrupt，
 *   批准走 runConfirmed，拒绝走 rejectConfirmed，审计带 threadId
 */
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { AbstractAgent } from "@ag-ui/client";
import type { BaseEvent, RunAgentInput } from "@ag-ui/core";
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
const DEFAULT_TOOL_TITLES: Record<string, string> = {
  call_capability: "调用页面能力",
  read: "读取能力文档",
};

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

function replyText(result: { content: Array<{ type: string; text?: string }>; isError?: boolean }) {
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

export class ExoAgent extends AbstractAgent {
  private readonly options: ExoAgentOptions;
  private readonly threadSessions = new Map<string, string>();
  private readonly approvals = new Map<string, PendingApproval>();
  /** 本 agent 实例上仍在执行的 run 的取消回调（runner.stop / abortRun 触发）。 */
  private activeAborts = new Set<() => void>();

  constructor(options: ExoAgentOptions) {
    super({ agentId: "exo", description: "外骨骼地图助手（opencode + 页面能力桥）" });
    this.options = options;
  }

  /**
   * CopilotKit 每次请求会 clone agent；AbstractAgent.clone 走 Object.create，
   * 只拷基类字段，子类状态（会话映射/待审批表）必须在这里显式共享。
   */
  clone(): this {
    const next = super.clone() as this;
    return Object.assign(next, {
      options: this.options,
      threadSessions: this.threadSessions,
      approvals: this.approvals,
      activeAborts: new Set<() => void>(),
    });
  }

  /** runner.stop / stop 路由调用：让当前 run 立刻退出等待并通知 opencode 中断。 */
  abortRun(): void {
    for (const cancel of [...this.activeAborts]) cancel();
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
        // 前端或 runner.stop 取消后立刻尽力叫停 opencode 会话，避免旧任务在后台继续调工具
        const sessionID = this.threadSessions.get(input.threadId);
        const abort = this.options.client.session.abort;
        if (sessionID && abort) {
          void Promise.resolve(
            abort.call(this.options.client.session, { path: { id: sessionID } }),
          ).catch(() => undefined);
        }
      };
      const cancel = (): void => {
        if (cancelled) return;
        cancelled = true;
        stopController.abort();
        abortSession();
      };
      this.activeAborts.add(cancel);
      const work =
        input.resume !== undefined && input.resume.length > 0
          ? this.resumeRun(input, emit)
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
          this.activeAborts.delete(cancel);
          if (!unsubscribed) subscriber.complete();
        });
      return () => {
        this.activeAborts.delete(cancel);
        if (unsubscribed) return;
        unsubscribed = true;
        cancel();
      };
    });
  }

  private actorOf(threadId: string): string {
    return `${this.options.actorPrefix ?? "user"}:${threadId}`;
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

  private async chatRun(
    input: RunAgentInput,
    emit: (event: BaseEvent) => void,
    isStopped: () => boolean,
    signal?: AbortSignal,
  ): Promise<void> {
    const threadId = input.threadId || randomUUID();
    const runId = input.runId || randomUUID();
    emit({ type: "RUN_STARTED", threadId, runId } as BaseEvent);

    const message = lastUserText(input.messages);
    if (message === "") {
      emit({ type: "RUN_ERROR", message: "缺少用户消息", code: "AGUI_NO_MESSAGE" } as BaseEvent);
      return;
    }

    const sessionID = await this.sessionFor(threadId);
    if (signal?.aborted || isStopped()) return;
    const runtime = this.options.runtime;
    runtime?.setTurnContext(message);
    runtime?.setSession(sessionID);
    runtime?.setThreadId(threadId);
    // 子进程 MCP 模式靠这个文件拿到同一份原话；进程内模式内存值优先
    try {
      writeFileSync(this.options.turnContextFile, message, "utf8");
    } catch {
      // 写不了只影响子进程兜底，进程内模式不受影响
    }

    // 先订阅再 prompt：避免 opencode 在订阅建立前就把首帧发完
    const sub = await this.options.client.event.subscribe({});
    if (!sub.stream) throw new Error("event.subscribe 未返回 stream");
    if (signal?.aborted || isStopped()) return;
    const sent = await this.options.client.session.promptAsync({
      path: { id: sessionID },
      body: {
        parts: [{ type: "text", text: message }],
        model: { ...this.options.model },
        system: this.options.buildSystemPrompt(message),
      },
    });
    if (sent.error) throw new Error(String(sent.error));

    const adapter = createV1Adapter();
    const translator = createAguiTranslator();
    const iterator = sub.stream[Symbol.asyncIterator]();
    const deadline = Date.now() + (this.options.runTimeoutMs ?? DEFAULT_RUN_TIMEOUT_MS);

    try {
      while (!isStopped()) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          emit({ type: "RUN_ERROR", message: "run 超时", code: "AGUI_TIMEOUT" } as BaseEvent);
          return;
        }
        const next = await nextWithTimeout(iterator, remaining, signal);
        if (next === "aborted") return;
        if (next === "timeout") {
          emit({ type: "RUN_ERROR", message: "run 超时", code: "AGUI_TIMEOUT" } as BaseEvent);
          return;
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
            emit({
              type: "RUN_ERROR",
              message: event.message,
              code: "AGUI_SESSION_ERROR",
            } as BaseEvent);
            return;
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
    if (isStopped()) return;

    const closing = translator.finish();
    for (const event of closing.events) emit(event);
    for (const approval of closing.interrupts) {
      this.rememberApproval(approval);
    }
    emit({
      type: "RUN_FINISHED",
      threadId,
      runId,
      outcome:
        closing.interrupts.length > 0
          ? { type: "interrupt", interrupts: toInterrupts(closing.interrupts) }
          : { type: "success" },
    } as BaseEvent);
  }

  private rememberApproval(approval: PendingApproval): void {
    this.approvals.set(approval.token, approval);
    if (this.approvals.size > MAX_PENDING_APPROVALS) {
      const oldest = this.approvals.keys().next().value;
      if (oldest !== undefined) this.approvals.delete(oldest);
    }
  }

  /** resume 是新 run：批准/拒绝都在这里执行，token 仍由工具层校验。 */
  private async resumeRun(input: RunAgentInput, emit: (event: BaseEvent) => void): Promise<void> {
    const threadId = input.threadId || randomUUID();
    const runId = input.runId || randomUUID();
    emit({ type: "RUN_STARTED", threadId, runId } as BaseEvent);

    const runtime = this.options.runtime;
    for (const entry of input.resume ?? []) {
      const pending = this.approvals.get(entry.interruptId);
      const toolCallId = pending?.toolCallId ?? entry.interruptId;

      if (entry.status === "cancelled") {
        if (pending) {
          runtime?.rejectConfirmed(pending.token, {
            actor: this.actorOf(threadId),
            threadId,
          });
          this.approvals.delete(pending.token);
        }
        emit({
          type: "TOOL_CALL_RESULT",
          messageId: `resume-${entry.interruptId}-cancelled`,
          toolCallId,
          content: "REJECTED: 用户拒绝执行",
          role: "tool",
        } as BaseEvent);
        continue;
      }

      if (runtime === undefined) {
        emit({
          type: "TOOL_CALL_RESULT",
          messageId: `resume-${entry.interruptId}-unavailable`,
          toolCallId,
          content: "UNAVAILABLE: 确认通道未启用（子进程 MCP 模式）",
          role: "tool",
        } as BaseEvent);
        continue;
      }

      const payload = entry.payload as { receipt?: string } | undefined;
      const receipt = payload?.receipt ?? pending?.receipt;
      const reply = await runtime.runConfirmed(
        pending?.token ?? entry.interruptId,
        pending?.params ?? {},
        {
          actor: this.actorOf(threadId),
          threadId,
          ...(receipt === undefined ? {} : { receipt }),
        },
      );
      if (pending) this.approvals.delete(pending.token);
      emit({
        type: "TOOL_CALL_RESULT",
        messageId: `resume-${entry.interruptId}-result`,
        toolCallId,
        content: replyText(reply),
        role: "tool",
      } as BaseEvent);
    }

    emit({
      type: "RUN_FINISHED",
      threadId,
      runId,
      outcome: { type: "success" },
    } as BaseEvent);
  }
}
