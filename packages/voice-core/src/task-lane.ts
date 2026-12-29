/**
 * 任务线（Agent lane）的抢占状态机：latest-wins。
 *
 * 与语音线解耦：
 * - 执行中或 Agent 忙时收到新话 → 立刻中止旧 run 并启动新话，不保留待办队列；
 * - 明确打断 → abort 当前 run，并让旧的 send Promise 完成后不再影响状态；
 * - pending 仅保留在快照接口中（恒为空），兼容调用方读取 queue。
 */

export interface TaskLaneSnapshot {
  running: boolean;
  pending: string[];
}

export interface TaskLaneOptions {
  send: (text: string) => Promise<void>;
  abort: () => void;
  isBusy: () => boolean;
  /** 单轮 run 自然结束（或被外部 abort 前的 finally）时通知，用来触发播报。 */
  onIdle?: () => void;
  onChange?: (snapshot: TaskLaneSnapshot) => void;
}

export interface TaskLane {
  /** 返回 started = 已立即交给 Agent；空文本/已销毁返回 queued。 */
  submit(text: string): "started" | "queued";
  /** 明确打断：取消当前 run。 */
  interrupt(): void;
  /** 兼容旧接口：latest-wins 下不再有待办队列。 */
  clearPending(): void;
  /** 兼容旧接口：latest-wins 下不再有待办队列。 */
  resume(): void;
  snapshot(): TaskLaneSnapshot;
  dispose(): void;
}

export function createTaskLane(options: TaskLaneOptions): TaskLane {
  let generation = 0;
  let running = false;
  let disposed = false;

  const snapshot = (): TaskLaneSnapshot => ({
    running,
    pending: [],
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
      // latest-wins：忙则先中止旧 run，再立即启动新话，不保留待办
      if (running || options.isBusy()) {
        generation += 1;
        running = false;
        options.abort();
      }
      start(trimmed);
      return "started";
    },

    interrupt() {
      if (disposed) return;
      generation += 1;
      const wasActive = running || options.isBusy();
      running = false;
      if (wasActive) options.abort();
      emit();
    },

    clearPending() {
      if (disposed) return;
    },

    resume() {
      if (disposed) return;
    },

    snapshot,

    dispose() {
      disposed = true;
      generation += 1;
      running = false;
    },
  };
}
