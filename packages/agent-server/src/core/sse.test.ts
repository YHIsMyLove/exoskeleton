import { describe, expect, it } from "vitest";
import { createSseHub, type SseResponse } from "./sse.js";

/** 假的响应对象：记录写入内容，便于断言帧格式。 */
function fakeResponse(): SseResponse & { chunks: string[]; headers: Record<string, string> } {
  const chunks: string[] = [];
  const headers: Record<string, string> = {};
  return {
    chunks,
    headers,
    writeHead(_status: number, h: Record<string, string>) {
      Object.assign(headers, h);
    },
    write(chunk: string) {
      chunks.push(chunk);
      return true;
    },
  };
}

function fakeRequest(lastEventID?: string) {
  let closeListener: (() => void) | undefined;
  return {
    headers: lastEventID === undefined ? {} : { "last-event-id": lastEventID },
    on(_event: "close", listener: () => void) {
      closeListener = listener;
    },
    close() {
      closeListener?.();
    },
  };
}

describe("createSseHub", () => {
  it("publish 写出 id + data 的标准帧", () => {
    const hub = createSseHub();
    const res = fakeResponse();
    hub.handle(fakeRequest(), res, "s1");
    res.chunks.length = 0; // 丢掉 connected 注释

    hub.publish("s1", { type: "done" });
    expect(res.chunks).toHaveLength(1);
    expect(res.chunks[0]).toMatch(/^id: \d+\ndata: \{"type":"done"\}\n\n$/);
  });

  it("只广播给订阅了该会话的客户端", () => {
    const hub = createSseHub();
    const a = fakeResponse();
    const b = fakeResponse();
    hub.handle(fakeRequest(), a, "s1");
    hub.handle(fakeRequest(), b, "s2");
    a.chunks.length = 0;
    b.chunks.length = 0;

    hub.publish("s1", { type: "delta" });
    expect(a.chunks).toHaveLength(1);
    expect(b.chunks).toHaveLength(0);
  });

  it("Last-Event-ID 重连只补断点之后的历史帧", () => {
    const hub = createSseHub();
    const first = fakeResponse();
    hub.handle(fakeRequest(), first, "s1");
    hub.publish("s1", { n: 1 });
    hub.publish("s1", { n: 2 });
    hub.publish("s1", { n: 3 });

    // 客户端说"我收到第 2 帧了"，应只补第 3 帧
    const replay = fakeResponse();
    hub.handle(fakeRequest("2"), replay, "s1");
    const dataLines = replay.chunks.filter((c) => c.includes("data:"));
    expect(dataLines).toHaveLength(1);
    expect(dataLines[0]).toContain('"n":3');
  });

  it("历史帧超上限时丢最旧的", () => {
    const hub = createSseHub({ historyLimit: 3 });
    const res = fakeResponse();
    hub.handle(fakeRequest(), res, "s1");
    for (let i = 1; i <= 5; i++) hub.publish("s1", { n: i });

    const replay = fakeResponse();
    hub.handle(fakeRequest("0"), replay, "s1");
    const dataLines = replay.chunks.filter((c) => c.includes("data:"));
    expect(dataLines).toHaveLength(3);
    expect(dataLines[0]).toContain('"n":3');
  });

  it("SSE 响应头包含防缓冲字段", () => {
    const hub = createSseHub();
    const res = fakeResponse();
    hub.handle(fakeRequest(), res, "s1");
    expect(res.headers["content-type"]).toContain("text/event-stream");
    expect(res.headers["x-accel-buffering"]).toBe("no");
  });

  it("客户端断开后不再收事件，且不残留", () => {
    const hub = createSseHub();
    const req = fakeRequest();
    const res = fakeResponse();
    hub.handle(req, res, "s1");
    expect(hub.clientCount()).toBe(1);

    req.close();
    expect(hub.clientCount()).toBe(0);

    res.chunks.length = 0;
    hub.publish("s1", { type: "done" });
    expect(res.chunks).toHaveLength(0);
  });

  it("close 清空一切", () => {
    const hub = createSseHub();
    hub.handle(fakeRequest(), fakeResponse(), "s1");
    hub.close();
    expect(hub.clientCount()).toBe(0);
  });
});
