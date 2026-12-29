import { describe, expect, it } from "vitest";
import { createTaskLane } from "./task-lane.js";

const deferred = (): { promise: Promise<void>; resolve: () => void } => {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe("任务线待办与打断", () => {
  it("空闲时直接发送；执行中只保留最新一条待办，新话覆盖旧待办，不累积队列", async () => {
    const gate = deferred();
    const sent: string[] = [];
    const lane = createTaskLane({
      send: (text) => {
        sent.push(text);
        return sent.length === 1 ? gate.promise : Promise.resolve();
      },
      abort: () => undefined,
      isBusy: () => false,
    });

    expect(lane.submit("放大")).toBe("started");
    expect(lane.submit("定位北京")).toBe("queued");
    expect(lane.submit("换个底图")).toBe("queued");
    expect(sent).toEqual(["放大"]);
    expect(lane.snapshot()).toMatchObject({ running: true, pending: ["换个底图"] });

    gate.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(lane.snapshot().running).toBe(false);

    lane.resume();
    expect(sent).toEqual(["放大", "换个底图"]);
    await Promise.resolve();
    await Promise.resolve();
    expect(lane.snapshot()).toMatchObject({ running: false, pending: [] });
  });

  it("Agent 外部处于忙态时只留最新一条，resume 在忙态下不动", () => {
    let busy = true;
    const sent: string[] = [];
    const lane = createTaskLane({
      send: (text) => {
        sent.push(text);
        return Promise.resolve();
      },
      abort: () => undefined,
      isBusy: () => busy,
    });
    expect(lane.submit("定位北京")).toBe("queued");
    expect(lane.submit("定位上海")).toBe("queued");
    expect(lane.snapshot().pending).toEqual(["定位上海"]);
    lane.resume();
    expect(sent).toEqual([]);
    busy = false;
    lane.resume();
    expect(sent).toEqual(["定位上海"]);
  });

  it("明确打断：abort 当前 run、清空待办，旧 Promise 迟到的完成不污染新状态", async () => {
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
    lane.submit("待办命令一");
    lane.submit("待办命令二");
    expect(lane.snapshot()).toMatchObject({ pending: ["待办命令二"] });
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
