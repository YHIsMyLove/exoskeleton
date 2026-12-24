import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { capabilityKey, startBridge } from "./bridge.js";
import type { CapabilityIndex, CapabilityIndexEntry } from "./capability-index.js";

const entry = (id: string, source: string): CapabilityIndexEntry => ({
  id,
  name: id,
  params: [],
  source,
  kind: "readonly",
});

const index: CapabilityIndex = {
  ids: ["map__zoom_in", "cesium__zoom_in"],
  byId: new Map([
    ["map__zoom_in", entry("map__zoom_in", "map")],
    ["cesium__zoom_in", entry("cesium__zoom_in", "cesium")],
  ]),
  aliases: new Map(),
};

async function connectPage(port: number): Promise<{ messages: unknown[]; socket: WebSocket }> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  const messages: unknown[] = [];
  socket.on("message", (raw) => messages.push(JSON.parse(String(raw))));
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  cleanups.push(() => socket.terminate());
  return { messages, socket };
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

let cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

describe("bridge source-aware hello", () => {
  it("多来源索引：hello 的 accepted 用 source__id，页面 kind 也按 key 记录", async () => {
    const bridge = await startBridge(0, 5000, { index });
    cleanups.push(() => bridge.close());

    const { messages: mapMessages, socket: mapSocket } = await connectPage(bridge.port);
    mapSocket.send(
      JSON.stringify({
        type: "hello",
        role: "page",
        app: "map",
        source: "map",
        capabilities: [{ id: "zoom_in", kind: "readonly" }],
      }),
    );
    await tick();

    const reply = mapMessages.find(
      (message) => (message as { type?: string }).type === "hello-ok",
    ) as { accepted: string[]; source?: string };
    expect(reply.source).toBe("map");
    expect(reply.accepted).toEqual(["map__zoom_in"]);

    const { messages: cesiumMessages, socket: cesiumSocket } = await connectPage(bridge.port);
    cesiumSocket.send(
      JSON.stringify({
        type: "hello",
        role: "page",
        app: "cesium",
        source: "cesium",
        capabilities: [{ id: "zoom_in", kind: "readonly" }],
      }),
    );
    await tick();

    const cesiumReply = cesiumMessages.find(
      (message) => (message as { type?: string }).type === "hello-ok",
    ) as { accepted: string[]; source?: string };
    expect(cesiumReply.source).toBe("cesium");
    expect(cesiumReply.accepted).toEqual(["cesium__zoom_in"]);
    // 活动页是最新可见的 cesium 页；来源跟着页面走，不串
    expect(bridge.page()?.source).toBe("cesium");
  });

  it("老页面不发 source：单来源索引仍按裸 id 接受", async () => {
    const single: CapabilityIndex = {
      ids: ["zoom_in"],
      byId: new Map([["zoom_in", entry("zoom_in", "map")]]),
      aliases: new Map(),
    };
    const bridge = await startBridge(0, 5000, { index: single });
    cleanups.push(() => bridge.close());

    const { messages, socket } = await connectPage(bridge.port);
    socket.send(
      JSON.stringify({
        type: "hello",
        role: "page",
        app: "map",
        capabilities: [{ id: "zoom_in", kind: "readonly" }],
      }),
    );
    await tick();

    const reply = messages.find(
      (message) => (message as { type?: string }).type === "hello-ok",
    ) as { accepted: string[] };
    expect(reply.accepted).toEqual(["zoom_in"]);
    expect(bridge.page()?.source).toBeUndefined();
  });

  it("多来源调用按 source__ 前缀路由到各自页面，并下发裸 id", async () => {
    const bridge = await startBridge(0, 5000, { index });
    cleanups.push(() => bridge.close());

    const mapHits: string[] = [];
    const { socket: mapSocket } = await connectPage(bridge.port);
    mapSocket.on("message", (raw) => {
      const req = JSON.parse(String(raw)) as { id?: string; name?: string };
      if (typeof req.name !== "string" || typeof req.id !== "string") return;
      mapHits.push(req.name);
      mapSocket.send(JSON.stringify({ id: req.id, ok: true, result: { from: "map" } }));
    });
    mapSocket.send(
      JSON.stringify({
        type: "hello",
        role: "page",
        app: "map",
        source: "map",
        visible: true,
        capabilities: [{ id: "zoom_in", kind: "readonly" }],
      }),
    );

    const cesiumHits: string[] = [];
    const { socket: cesiumSocket } = await connectPage(bridge.port);
    cesiumSocket.on("message", (raw) => {
      const req = JSON.parse(String(raw)) as { id?: string; name?: string };
      if (typeof req.name !== "string" || typeof req.id !== "string") return;
      cesiumHits.push(req.name);
      cesiumSocket.send(JSON.stringify({ id: req.id, ok: true, result: { from: "cesium" } }));
    });
    cesiumSocket.send(
      JSON.stringify({
        type: "hello",
        role: "page",
        app: "cesium",
        source: "cesium",
        visible: true,
        capabilities: [{ id: "zoom_in", kind: "mutation" }],
      }),
    );
    await tick();

    expect((await bridge.call("map__zoom_in", {})).result).toEqual({ from: "map" });
    expect((await bridge.call("cesium__zoom_in", {})).result).toEqual({ from: "cesium" });
    expect(mapHits).toEqual(["zoom_in"]);
    expect(cesiumHits).toEqual(["zoom_in"]);
  });
});

describe("capabilityKey", () => {
  it("多来源优先前缀，单来源/未知来源退回裸 id", () => {
    expect(capabilityKey(index, "map", "zoom_in")).toBe("map__zoom_in");
    expect(capabilityKey(index, "cesium", "zoom_in")).toBe("cesium__zoom_in");
    expect(capabilityKey(index, undefined, "map__zoom_in")).toBe("map__zoom_in");
    expect(capabilityKey(index, "unknown", "zoom_in")).toBe("unknown__zoom_in");

    const single: CapabilityIndex = {
      ids: ["zoom_in"],
      byId: new Map([["zoom_in", entry("zoom_in", "map")]]),
      aliases: new Map(),
    };
    expect(capabilityKey(single, "map", "zoom_in")).toBe("zoom_in");
    expect(capabilityKey(undefined, undefined, "zoom_in")).toBe("zoom_in");
    expect(capabilityKey(undefined, "map", "zoom_in")).toBe("map__zoom_in");
  });
});
