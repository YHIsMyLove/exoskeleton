import { describe, expect, it } from "vitest";
import { createTaskLane } from "./task-lane.js";

const deferred = (): { promise: Promise<void>; resolve: () => void } => {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe("任务线 latest-wins 与打断", () => {
  it("空闲时直接发送；空文本忽略，快照不再保留待办", async () => {
    const sent: string[] = [];
    const lane = createTaskLane({
      send: (text) => {
        sent.push(text);
        return Promise.resolve();
      },
      abort: () => undefined,
      isBusy: () => false,
    });

    expect(lane.submit("   ")).toBe("queued");
    expect(lane.submit("放大")).toBe("started");
    expect(sent).toEqual(["放大"]);
    expect(lane.snapshot()).toEqual({ running: true, pending: [] });
    await Promise.resolve();
    await Promise.resolve();
    expect(lane.snapshot()).toEqual({ running: false, pending: [] });
  });

  it("明确打断：abort 当前 run，旧 Promise 迟到的完成不污染新状态", async () => {
    const oldGate = deferred();
    const newGate = deferred();
    const sent: string[] = [];
    let aborts = 0;
    const lane = createTaskLane({
      send: (text) => {
        sent.push(text);
        return sent.length === 1 ? oldGate.promise : newGate.promise;
      },
      abort: () => {
        aborts += 1;
      },
      isBusy: () => false,
    });

    lane.submit("放大");
    lane.interrupt();
    expect(aborts).toBe(1);
    expect(lane.snapshot()).toMatchObject({ running: false, pending: [] });

    expect(lane.submit("新命令")).toBe("started");
    expect(sent).toEqual(["放大", "新命令"]);
    oldGate.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(lane.snapshot().running).toBe(true);
    newGate.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(lane.snapshot().running).toBe(false);
  });

  it("执行中提交新话：abort 旧 run 并立即启动新话（latest-wins），不排队", async () => {
    const first = deferred();
    const second = deferred();
    const sent: string[] = [];
    let aborts = 0;
    const lane = createTaskLane({
      send: (text) => {
        sent.push(text);
        return sent.length === 1 ? first.promise : second.promise;
      },
      abort: () => {
        aborts += 1;
      },
      isBusy: () => false,
    });

    expect(lane.submit("旧命令")).toBe("started");
    expect(lane.submit("新命令")).toBe("started");
    expect(aborts).toBe(1);
    expect(sent).toEqual(["旧命令", "新命令"]);
    expect(lane.snapshot()).toMatchObject({ running: true, pending: [] });

    first.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(lane.snapshot().running).toBe(true);
    second.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(lane.snapshot().running).toBe(false);
  });

  it("Agent 外部忙态下提交新话：先 abort 再立即发送", () => {
    const sent: string[] = [];
    let aborts = 0;
    const lane = createTaskLane({
      send: (text) => {
        sent.push(text);
        return Promise.resolve();
      },
      abort: () => {
        aborts += 1;
      },
      isBusy: () => true,
    });

    expect(lane.submit("定位上海")).toBe("started");
    expect(aborts).toBe(1);
    expect(sent).toEqual(["定位上海"]);
    expect(lane.snapshot().pending).toEqual([]);
  });
});
