import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { startBridge } from "./bridge.js";

/** 模拟已连接的页面；onRequest 收到每次转发的请求（hello-ok 也会进来，按 name 过滤）。 */
async function connectPage(port: number, onRequest: (msg: unknown) => void): Promise<WebSocket> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  socket.on("message", (raw) => onRequest(JSON.parse(String(raw))));
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  return socket;
}

/** 页面 hello：visible=false 表示标签在后台。 */
function hello(socket: WebSocket, visible: boolean): void {
  socket.send(
    JSON.stringify({
      type: "hello",
      role: "page",
      pageId: `p-${Math.random().toString(36).slice(2, 8)}`,
      visible,
      capabilities: [{ id: "camera_zoom_in", kind: "readonly" }],
    }),
  );
}

/** 让出两个 macrotask，确保已发消息被桥处理完。 */
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

let cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

describe("bridge 可见性路由", () => {
  it("可见页 A 在先，后台页 B 连上不抢活动页：调用打到 A", async () => {
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());

    const hitsA: string[] = [];
    const pageA = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name?: string };
      if (typeof req.name !== "string") return;
      hitsA.push(req.name);
      pageA.send(JSON.stringify({ id: req.id, ok: true, result: { from: "A" } }));
    });
    cleanups.push(() => pageA.terminate());
    hello(pageA, true);

    const hitsB: string[] = [];
    const pageB = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name?: string };
      if (typeof req.name !== "string") return;
      hitsB.push(req.name);
      pageB.send(JSON.stringify({ id: req.id, ok: true, result: { from: "B" } }));
    });
    cleanups.push(() => pageB.terminate());
    hello(pageB, false);
    await tick();

    expect((await bridge.call("camera_zoom_in", {})).result).toEqual({ from: "A" });
    expect(hitsA).toEqual(["camera_zoom_in"]);
    expect(hitsB).toEqual([]);
  });

  it("后台页 B 后来自报 visible:true：调用改打到 B", async () => {
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());

    const pageA = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name?: string };
      if (typeof req.name !== "string") return;
      pageA.send(JSON.stringify({ id: req.id, ok: true, result: { from: "A" } }));
    });
    cleanups.push(() => pageA.terminate());
    hello(pageA, true);

    const pageB = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name?: string };
      if (typeof req.name !== "string") return;
      pageB.send(JSON.stringify({ id: req.id, ok: true, result: { from: "B" } }));
    });
    cleanups.push(() => pageB.terminate());
    hello(pageB, false);
    await tick();
    expect((await bridge.call("camera_zoom_in", {})).result).toEqual({ from: "A" });

    // 用户切到 B 所在的标签：hello 报 visible:true 重新认领
    hello(pageB, true);
    await tick();
    expect((await bridge.call("camera_zoom_in", {})).result).toEqual({ from: "B" });
  });

  it("只有后台页时不再静默路由：call() 返回 NO_PAGE", async () => {
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());

    const page = await connectPage(bridge.port, () => {});
    cleanups.push(() => page.terminate());
    hello(page, false);
    await tick();

    const reply = await bridge.call("camera_zoom_in", {});
    expect(reply.ok).toBe(false);
    expect(reply.message).toContain("地图页面未连接");
  });

  it("只有不发 hello 的老页面：仍然可用（不回归）", async () => {
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());

    const legacy = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name?: string };
      if (typeof req.name !== "string") return;
      legacy.send(JSON.stringify({ id: req.id, ok: true, result: { from: "legacy" } }));
    });
    cleanups.push(() => legacy.terminate());
    await tick();

    expect((await bridge.call("camera_zoom_in", {})).result).toEqual({ from: "legacy" });
  });

  it("活动页被 hello:false 顶掉后，能回落到另一个可见页", async () => {
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());

    const hitsA: string[] = [];
    const pageA = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name?: string };
      if (typeof req.name !== "string") return;
      hitsA.push(req.name);
      pageA.send(JSON.stringify({ id: req.id, ok: true, result: { from: "A" } }));
    });
    cleanups.push(() => pageA.terminate());
    hello(pageA, true);
    await tick();

    const pageB = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name?: string };
      if (typeof req.name !== "string") return;
      pageB.send(JSON.stringify({ id: req.id, ok: true, result: { from: "B" } }));
    });
    cleanups.push(() => pageB.terminate());
    hello(pageB, true);
    await tick();
    expect((await bridge.call("camera_zoom_in", {})).result).toEqual({ from: "B" });

    // B 切后台：应回落到可见的 A，而不是清空活动页变成 NO_PAGE
    hello(pageB, false);
    await tick();
    expect((await bridge.call("camera_zoom_in", {})).result).toEqual({ from: "A" });
    expect(hitsA).toEqual(["camera_zoom_in"]);
  });

  it("legacy 活动页被新页 hello:false 顶掉后，调用仍能路由到 legacy", async () => {
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());

    const legacy = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name?: string };
      if (typeof req.name !== "string") return;
      legacy.send(JSON.stringify({ id: req.id, ok: true, result: { from: "legacy" } }));
    });
    cleanups.push(() => legacy.terminate());
    await tick();

    // 新页面连上并自报不可见：旧实现会把活动页抢走后清空，跌成 NO_PAGE
    const pageB = await connectPage(bridge.port, () => {});
    cleanups.push(() => pageB.terminate());
    hello(pageB, false);
    await tick();

    expect((await bridge.call("camera_zoom_in", {})).result).toEqual({ from: "legacy" });
  });
});
