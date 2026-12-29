/**
 * headless 会话控制器：把一次 AG-UI run 的生命周期折进 ExoChatState。
 *
 * 设计边界：
 * - 不碰 DOM、不依赖框架；ui-vue 只负责渲染状态与调用方法。
 * - 传输层注入 `AguiAgent`（生产是 @ag-ui/client 的 HttpAgent，测试是假 agent）。
 * - 重连只做“首帧前”的有限重试；一旦收到事件，断流按 run 级失败处理，
 *   不做 Last-Event-ID 续传（AG-UI 当前协议不提供）。
 */

import type { BaseEvent, ResumeEntry, RunAgentInput } from "@ag-ui/core";
import type { Observable, Subscription } from "rxjs";
import { mapError } from "./errors.js";
import { t } from "./i18n.js";
import { reduceEvent } from "./reducer.js";
import {
  type ApprovalCard,
  type ApprovalStatus,
  createInitialState,
  type ExoChatState,
  hasPendingApproval,
  type Locale,
} from "./types.js";

/** ui-core 需要的 agent 最小面；HttpAgent 与测试假 agent 都满足。 */
export interface AguiAgent {
  run(input: RunAgentInput): Observable<BaseEvent>;
  abortRun?(): void;
}

export interface ReconnectOptions {
  /** 首帧前允许的重试次数；0 表示不重试。默认 2。 */
  attempts?: number;
  /** 指数退避基数，默认 500ms。 */
  baseDelayMs?: number;
}

export interface ExoChatOptions {
  agent: AguiAgent;
  threadId?: string;
  locale?: Locale;
  /** 单次 run 无事件容忍时间，默认 120s。 */
  runTimeoutMs?: number;
  reconnect?: ReconnectOptions;
  now?: () => number;
  idFactory?: () => string;
}

export interface ExoChatController {
  getState(): ExoChatState;
  subscribe(listener: (state: ExoChatState) => void): () => void;
  send(text: string): Promise<void>;
  /** 打断当前 run：取消订阅/请求、冻结流式消息、拒绝待审批，回到 idle 可立即发新命令。 */
  abort(): void;
  /** 批准后以新 run 提交 resume；执行成功才把卡片标为 approved。 */
  approve(interruptId: string): Promise<void>;
  reject(interruptId: string): Promise<void>;
  retry(): Promise<void>;
  newThread(): void;
  setLocale(locale: Locale): void;
  /** 开启/关闭「跳过确认」；开启后当前待审批也会自动批准。 */
  setAutoApprove(enabled: boolean): void;
  destroy(): void;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_ATTEMPTS = 2;
const DEFAULT_BASE_DELAY_MS = 500;

type Decision = { interruptId: string; status: ApprovalStatus };

function toAguiMessages(state: ExoChatState): RunAgentInput["messages"] {
  return state.messages
    .filter((message) => message.role === "user" || message.content !== "")
    .map((message) => ({ id: message.id, role: message.role, content: message.content }));
}

export function createExoChat(options: ExoChatOptions): ExoChatController {
  const now = options.now ?? (() => Date.now());
  const idFactory = options.idFactory ?? (() => globalThis.crypto.randomUUID());
  const timeoutMs = options.runTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const attempts = Math.max(0, options.reconnect?.attempts ?? DEFAULT_ATTEMPTS);
  const baseDelayMs = Math.max(0, options.reconnect?.baseDelayMs ?? DEFAULT_BASE_DELAY_MS);

  let state = createInitialState({
    threadId: options.threadId ?? idFactory(),
    ...(options.locale === undefined ? {} : { locale: options.locale }),
  });
  const listeners = new Set<(state: ExoChatState) => void>();
  let subscription: Subscription | null = null;
  let runTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let lastInput: RunAgentInput | null = null;
  let destroyed = false;
  /** 当前是否有仍存活的 run；只有它还活着才需要调 agent.abortRun()。 */
  let runAlive = false;
  /** 当前 execute Promise 的 resolve；abort/新 run 时必须让它收尾，避免调用方永久挂起。 */
  let resolveActiveRun: (() => void) | null = null;
  /** 已自动提交过的审批 id：resume 失败后不自动重试，留给用户手动处理，避免死循环。 */
  const autoApproveAttempted = new Set<string>();
  let autoApproveScheduled = false;

  const publish = (next: ExoChatState): void => {
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener(state);
  };

  const clearRunTimer = (): void => {
    if (runTimer !== null) clearTimeout(runTimer);
    runTimer = null;
  };

  const clearRetryTimer = (): void => {
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
  };

  const cancelActiveRun = (): void => {
    clearRunTimer();
    clearRetryTimer();
    const wasAlive = runAlive;
    runAlive = false;
    subscription?.unsubscribe();
    subscription = null;
    if (wasAlive) options.agent.abortRun?.();
    const settle = resolveActiveRun;
    resolveActiveRun = null;
    settle?.();
  };

  const buildInput = (resume?: ResumeEntry[]): RunAgentInput => ({
    threadId: state.threadId,
    runId: idFactory(),
    messages: toAguiMessages(state),
    tools: [],
    context: [],
    state: {},
    forwardedProps: {},
    ...(resume === undefined ? {} : { resume }),
  });

  const execute = (input: RunAgentInput, attempt = 0): Promise<void> =>
    new Promise((resolve) => {
      cancelActiveRun();
      const settleThisRun = (): void => resolve();
      resolveActiveRun = settleThisRun;
      lastInput = input;
      publish({ ...state, status: "streaming", error: null });

      let eventsSeen = 0;
      let settled = false;

      const finish = (): void => {
        if (settled) return;
        settled = true;
        runAlive = false;
        clearRunTimer();
        if (resolveActiveRun === settleThisRun) resolveActiveRun = null;
        resolve();
      };

      const fail = (error: unknown): void => {
        runAlive = false;
        if (eventsSeen === 0 && attempt < attempts) {
          // 首帧前失败才自动重连：已经吐过事件的流无法续传，重发会重复内容
          publish({ ...state, status: "reconnecting", error: null });
          retryTimer = setTimeout(
            () => {
              retryTimer = null;
              if (destroyed) {
                resolve();
                return;
              }
              // 下一轮 execute 会接管 resolveActiveRun；先清空避免它取消上一轮时提前 resolve 外层
              resolveActiveRun = null;
              void execute(input, attempt + 1).then(resolve, resolve);
            },
            baseDelayMs * 2 ** attempt,
          );
          settled = true;
          return;
        }
        publish({ ...state, status: "error", error: mapError(error, state.locale) });
        finish();
      };

      const armTimeout = (): void => {
        clearRunTimer();
        runTimer = setTimeout(() => {
          cancelActiveRun();
          publish({
            ...state,
            status: "error",
            error: {
              code: "TIMEOUT",
              message: t(state.locale, "error.TIMEOUT"),
              detail: "run timeout",
            },
          });
          finish();
        }, timeoutMs);
        runTimer.unref?.();
      };

      armTimeout();
      runAlive = true;
      try {
        subscription = options.agent.run(input).subscribe({
          next: (event) => {
            eventsSeen += 1;
            armTimeout();
            publish(reduceEvent(state, event, { now: now() }));
            // 「跳过确认」模式：审批 interrupt 出现后由前端自动提交 resume（仍走服务端 token 校验）
            scheduleAutoApprove();
          },
          error: (error: unknown) => {
            // RUN_ERROR 已经收尾时不再用传输层错误覆盖
            if (state.status === "error") {
              finish();
              return;
            }
            fail(error);
          },
          complete: () => {
            runAlive = false;
            clearRunTimer();
            if (state.status === "streaming" || state.status === "reconnecting") {
              publish({
                ...state,
                status: "error",
                error: {
                  code: "STREAM_INCOMPLETE",
                  message: t(state.locale, "error.STREAM_INCOMPLETE"),
                  detail: "stream completed without RUN_FINISHED",
                },
              });
            }
            finish();
          },
        });
      } catch (error) {
        fail(error);
      }
    });

  const markDecision = (decision: Decision): void => {
    publish({
      ...state,
      approvals: state.approvals.map((approval) =>
        approval.id === decision.interruptId ? { ...approval, status: decision.status } : approval,
      ),
    });
  };

  /** 审批执行完后补一条结果消息：避免聊天区还停留在「需要你确认」，也让语音有最终播报。 */
  const appendApprovalOutcome = (approval: ApprovalCard, auto: boolean): void => {
    const tool = approval.toolCallId
      ? state.toolCalls.find((card) => card.id === approval.toolCallId)
      : state.toolCalls.at(-1);
    const result = tool?.result?.trim() ?? "";
    const succeeded = result.startsWith("ok:");
    const label =
      approval.message.replace(/^(需要确认|Approval required)[：:]\s*/i, "").trim() ||
      approval.operation ||
      "";
    const key = auto
      ? succeeded
        ? "approval.autoDone"
        : "approval.autoFailed"
      : succeeded
        ? "approval.done"
        : "approval.failed";
    const base = t(state.locale, key);
    const content = succeeded
      ? label === ""
        ? `${base}。`
        : `${base}：${label}。`
      : result === ""
        ? `${base}。`
        : `${base}：${result.split("\n")[0]?.slice(0, 120) ?? ""}`;
    publish({
      ...state,
      messages: [
        ...state.messages,
        {
          id: idFactory(),
          role: "assistant",
          content,
          status: "done",
          createdAt: now(),
        },
      ],
    });
  };

  const decide = async (interruptId: string, entry: ResumeEntry, auto = false): Promise<void> => {
    if (destroyed) return;
    const approval = state.approvals.find(
      (item) => item.id === interruptId && item.status === "pending",
    );
    if (!approval) return;
    const decision: Decision = {
      interruptId,
      status: entry.status === "resolved" ? "approved" : "rejected",
    };
    const actualEntry: ResumeEntry = auto
      ? {
          ...entry,
          payload: {
            ...((entry.payload as Record<string, unknown> | undefined) ?? {}),
            auto: true,
          },
        }
      : entry;
    const messagesBefore = state.messages.length;
    await execute(buildInput([actualEntry]));
    if (!destroyed && state.status !== "error") {
      markDecision(decision);
      // 后端 resume 会把结果回写模型并流式输出模型总结；已有新总结时不重复本地拼接
      const modelSummarized = state.messages
        .slice(messagesBefore)
        .some((item) => item.role === "assistant" && item.content.trim() !== "");
      if (decision.status === "approved" && !modelSummarized) {
        appendApprovalOutcome(approval, auto);
      }
    }
  };

  /** 开启「跳过确认」后，对仍出现的待审批逐个自动提交 resume（一次只处理一个）。 */
  function scheduleAutoApprove(): void {
    if (destroyed || autoApproveScheduled) return;
    const pending = state.approvals.find(
      (approval) => approval.status === "pending" && !autoApproveAttempted.has(approval.id),
    );
    if (!state.autoApprove || !pending) return;
    autoApproveScheduled = true;
    queueMicrotask(() => {
      autoApproveScheduled = false;
      if (destroyed || !state.autoApprove) return;
      const next = state.approvals.find(
        (approval) => approval.status === "pending" && !autoApproveAttempted.has(approval.id),
      );
      if (!next) return;
      autoApproveAttempted.add(next.id);
      void decide(next.id, { interruptId: next.id, status: "resolved", payload: {} }, true);
    });
  }

  return {
    getState: () => state,

    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async send(text) {
      if (destroyed) return;
      const trimmed = text.trim();
      if (trimmed === "") return;
      if (state.status === "streaming" || state.status === "reconnecting") return;
      if (hasPendingApproval(state)) return;

      const userMessage = {
        id: idFactory(),
        role: "user" as const,
        content: trimmed,
        status: "done" as const,
        createdAt: now(),
      };
      publish({
        ...state,
        messages: [...state.messages, userMessage],
        lastUserText: trimmed,
        error: null,
      });
      await execute(buildInput());
    },

    abort() {
      if (destroyed) return;
      const busy =
        state.status === "streaming" ||
        state.status === "reconnecting" ||
        state.status === "awaiting-approval";
      if (!busy) return;
      cancelActiveRun();
      publish({
        ...state,
        status: "idle",
        error: null,
        runId: null,
        messages: state.messages.map((message) =>
          message.role === "assistant" && message.status === "streaming"
            ? { ...message, status: "done" as const }
            : message,
        ),
        approvals: state.approvals.map((approval) =>
          approval.status === "pending" ? { ...approval, status: "rejected" as const } : approval,
        ),
      });
    },

    approve(interruptId) {
      return decide(interruptId, { interruptId, status: "resolved", payload: {} });
    },

    reject(interruptId) {
      return decide(interruptId, { interruptId, status: "cancelled" });
    },

    async retry() {
      if (destroyed || lastInput === null) return;
      if (state.status === "streaming" || state.status === "reconnecting") return;
      // 新 run 用新 runId；重发的是同一份消息/resume
      await execute({ ...lastInput, runId: idFactory() });
    },

    newThread() {
      cancelActiveRun();
      lastInput = null;
      autoApproveAttempted.clear();
      publish({
        ...createInitialState({ threadId: idFactory(), locale: state.locale }),
        autoApprove: state.autoApprove,
      });
    },

    setAutoApprove(enabled) {
      if (state.autoApprove === enabled) return;
      publish({ ...state, autoApprove: enabled });
      scheduleAutoApprove();
    },

    setLocale(locale) {
      if (locale === state.locale) return;
      publish({
        ...state,
        locale,
        error:
          state.error === null
            ? null
            : {
                ...state.error,
                message: t(locale, `error.${state.error.code}`),
              },
      });
    },

    destroy() {
      destroyed = true;
      cancelActiveRun();
      listeners.clear();
    },
  };
}
