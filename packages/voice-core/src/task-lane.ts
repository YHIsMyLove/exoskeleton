/**
 * 任务线（Agent lane）的待办与打断状态机。
 *
 * 与语音线解耦：
 * - Agent 正忙时收到普通新话 → 只保留最新一条待办（新话覆盖旧话，不累积队列）；
 * - 明确打断 → abort 当前 run、清空待办，并让旧的 send Promise 完成后不再影响状态；
 * - 任务完成、语音播报结束或审批处理完后由编排层调用 resume() 取待办执行。
 */

export interface TaskLaneSnapshot {
  running: boolean;
  pending: string[];
}

export interface TaskLaneOptions {
  send: (text: string) => Promise<void>;
  abort: () => void;
  isBusy: () => boolean;
  /** 单轮 run 自然结束（或被外部 abort 前的 finally）时通知，用来触发播报/取下一句。 */
  onIdle?: () => void;
  onChange?: (snapshot: TaskLaneSnapshot) => void;
}

export interface TaskLane {
  /** 返回 started = 已立即交给 Agent；queued = 进入待执行队列。 */
  submit(text: string): "started" | "queued";
  /** 明确打断：取消当前 run + 清空队列。 */
  interrupt(): void;
  /** 只清空尚未执行的排队命令，不影响当前 run。 */
  clearPending(): void;
  /** 在 Agent 空闲且无播报占用时取下一句执行。 */
  resume(): void;
  snapshot(): TaskLaneSnapshot;
  dispose(): void;
}

export function createTaskLane(options: TaskLaneOptions): TaskLane {
  let generation = 0;
  let running = false;
  let disposed = false;
  /** 最多一条最新待办：新话覆盖旧待办，不做多命令 FIFO 队列。 */
  let pending: string | null = null;

  const snapshot = (): TaskLaneSnapshot => ({
    running,
    pending: pending === null ? [] : [pending],
  });
  const emit = (): void => {
    options.onChange?.(snapshot());
  };

  const start = (text: string): void => {
    const current = ++generation;
    running = true;
    emit();
    void Promise.resolve(options.send(text))
      .catch(() => undefined)
      .finally(() => {
        if (disposed || current !== generation) return;
        running = false;
        emit();
        options.onIdle?.();
      });
  };

  return {
    submit(text) {
      const trimmed = text.trim();
      if (trimmed === "" || disposed) return "queued";
      if (running || options.isBusy()) {
        pending = trimmed;
        emit();
        return "queued";
      }
      start(trimmed);
      return "started";
    },

    interrupt() {
      if (disposed) return;
      generation += 1;
      const wasActive = running || pending !== null || options.isBusy();
      running = false;
      pending = null;
      if (wasActive) options.abort();
      emit();
    },

    clearPending() {
      if (disposed || pending === null) return;
      pending = null;
      emit();
    },

    resume() {
      if (disposed || running || pending === null || options.isBusy()) return;
      const next = pending;
      pending = null;
      start(next);
    },

    snapshot,

    dispose() {
      disposed = true;
      generation += 1;
      running = false;
      pending = null;
    },
  };
}
