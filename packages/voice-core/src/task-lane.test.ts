import { describe, expect, it } from "vitest";
import { createTaskLane } from "./task-lane.js";

const deferred = (): { promise: Promise<void>; resolve: () => void } => {
  let resolve = (): void => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe("任务线排队与打断", () => {
  it("空闲时直接发送；执行中普通新话排队，完成后 resume 顺序执行", async () => {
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
    expect(lane.snapshot()).toMatchObject({ running: true, pending: ["定位北京", "换个底图"] });

    gate.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(lane.snapshot().running).toBe(false);

    lane.resume();
    expect(sent).toEqual(["放大", "定位北京"]);
    await Promise.resolve();
    await Promise.resolve();
    lane.resume();
    expect(sent).toEqual(["放大", "定位北京", "换个底图"]);
  });

  it("Agent 外部处于忙态时也入队，resume 在忙态下不动", () => {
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
    lane.resume();
    expect(sent).toEqual([]);
    busy = false;
    lane.resume();
    expect(sent).toEqual(["定位北京"]);
  });

  it("明确打断：abort 当前 run、清空队列，旧 Promise 迟到的完成不污染新状态", async () => {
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
    lane.submit("排队命令");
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
});
