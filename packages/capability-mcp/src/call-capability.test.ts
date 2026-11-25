import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { type Bridge, startBridge } from "./bridge.js";
import {
  type CapabilityIndex,
  type CapabilityIndexEntry,
  readCapabilityIndex,
} from "./capability-index.js";
import { createServer } from "./server.js";

interface ToolReply {
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
}

const textOf = (reply: ToolReply): string => reply.content.map((item) => item.text ?? "").join("");

/** 没连页面的 bridge：用来测纯校验分支（绝不能真的转发出去）。 */
const noPageBridge: Bridge = {
  port: 0,
  call: () => Promise.resolve({ ok: false, message: "地图页面未连接，请确认 apps/map 已打开" }),
  close: () => Promise.resolve(),
};

/** 采样 schema 里所有对象，用于递归检查 llama.cpp grammar 不友好的写法。 */
function schemaObjects(
  value: unknown,
  out: Record<string, unknown>[] = [],
): Record<string, unknown>[] {
  if (typeof value !== "object" || value === null) return out;
  out.push(value as Record<string, unknown>);
  for (const child of Object.values(value)) schemaObjects(child, out);
  return out;
}

async function startMcp(bridge: Bridge, index?: CapabilityIndex): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([
    client.connect(clientTransport),
    createServer(bridge, index).connect(serverTransport),
  ]);
  return client;
}

/** 模拟已连接的页面；onRequest 收到每次转发的消息。 */
async function connectPage(port: number, onRequest: (msg: unknown) => void): Promise<WebSocket> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`);
  socket.on("message", (raw) => onRequest(JSON.parse(String(raw))));
  await new Promise<void>((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  return socket;
}

/** 现场构造 index：白名单 / 闸门用例只需要 id、name、kind、danger。 */
function indexOf(entries: CapabilityIndexEntry[]): CapabilityIndex {
  return { ids: entries.map((entry) => entry.id), byId: new Map(entries.map((e) => [e.id, e])) };
}

/** 让出两个 macrotask，确保「不该发的消息」有机会被页面收到。 */
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

let cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
});

describe("call_capability", () => {
  it("tools/list 只暴露 1 个 call_capability，schema 无 anyOf / type 数组 / required", async () => {
    const client = await startMcp(noPageBridge);
    cleanups.push(() => client.close());

    const { tools } = await client.listTools();
    expect(tools).toHaveLength(1);

    const tool = tools[0];
    expect(tool.name).toBe("call_capability");
    expect(Object.keys(tool.inputSchema.properties ?? {})).toEqual([
      "id",
      "params",
      "query",
      "confirmed",
    ]);

    for (const node of schemaObjects(tool.inputSchema)) {
      expect(node.anyOf).toBeUndefined();
      expect(node.oneOf).toBeUndefined();
      expect(Array.isArray(node.type)).toBe(false);
      expect(node.required).toBeUndefined();
      expect(node.additionalProperties).toBeUndefined();
    }
  });

  it("WS 往返：转发 {name,params} 给页面，按 id 匹配回执并返回结果", async () => {
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const client = await startMcp(bridge);
    cleanups.push(() => client.close());

    const page = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name: string; params: Record<string, unknown> };
      // 模拟 apps/map：收到请求就调 window.exoMap[name](params)，回传同 id
      expect(req.name).toBe("zoom_in");
      expect(req.params).toEqual({ delta: 2 });
      page.send(
        JSON.stringify({ id: req.id, ok: true, result: { zoom: 6 }, message: "放大 2 级" }),
      );
    });
    cleanups.push(() => page.terminate());

    const reply = (await client.callTool({
      name: "call_capability",
      arguments: { id: "zoom_in", params: { delta: 2 } },
    })) as ToolReply;

    expect(reply.isError).toBeUndefined();
    expect(textOf(reply)).toContain('ok: zoom_in\n{"zoom":6}');
  });

  it("id 白名单：能力 id 不在 index 时 isError，且不向页面发 WS", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exo-cap-"));
    const file = join(dir, "_capability-index.json");
    await writeFile(
      file,
      JSON.stringify({
        name: "demo",
        version: "1.0",
        count: 2,
        capabilities: [
          { id: "zoom_in", name: "放大地图", domain: "view", params: [] },
          { id: "locate", name: "定位", domain: "nav", params: [{ name: "lon", type: "number" }] },
        ],
      }),
      "utf8",
    );
    const index = readCapabilityIndex(file);
    expect(index?.ids).toEqual(["zoom_in", "locate"]);

    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const client = await startMcp(bridge, index);
    cleanups.push(() => client.close());

    const received: unknown[] = [];
    const page = await connectPage(bridge.port, (raw) => received.push(raw));
    cleanups.push(() => page.terminate());

    const reply = (await client.callTool({
      name: "call_capability",
      arguments: { id: "zoom_out", params: {} },
    })) as ToolReply;

    await tick();
    expect(reply.isError).toBe(true);
    expect(textOf(reply)).toContain("能力 id 不存在：zoom_out");
    expect(textOf(reply)).toContain("候选：");
    expect(received).toEqual([]);
  });

  it("缺参：index 标记为 required 的参数缺失时 isError，且不发 WS", async () => {
    const index: CapabilityIndex = {
      ids: ["locate"],
      byId: new Map([
        ["locate", { id: "locate", name: "定位", params: [{ name: "lon", required: true }] }],
      ]),
    };

    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const client = await startMcp(bridge, index);
    cleanups.push(() => client.close());

    const received: unknown[] = [];
    const page = await connectPage(bridge.port, (raw) => received.push(raw));
    cleanups.push(() => page.terminate());

    const reply = (await client.callTool({
      name: "call_capability",
      arguments: { id: "locate", params: { lat: 39.9 } },
    })) as ToolReply;

    await tick();
    expect(reply.isError).toBe(true);
    expect(textOf(reply)).toBe("缺少参数：lon");
    expect(received).toEqual([]);
  });

  it("页面未连接：直接 isError，不挂起", async () => {
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const client = await startMcp(bridge);
    cleanups.push(() => client.close());

    const reply = (await client.callTool({
      name: "call_capability",
      arguments: { id: "zoom_in", params: {} },
    })) as ToolReply;

    expect(reply.isError).toBe(true);
    expect(textOf(reply)).toBe("地图页面未连接，请确认 apps/map 已打开");
  });

  it("超时：页面不回执时按 EXO_WS_TIMEOUT_MS 返回 isError", async () => {
    const bridge = await startBridge(0, 200);
    cleanups.push(() => bridge.close());
    const client = await startMcp(bridge);
    cleanups.push(() => client.close());

    // 连上但永远不回执
    const page = await connectPage(bridge.port, () => {});
    cleanups.push(() => page.terminate());

    const reply = (await client.callTool({
      name: "call_capability",
      arguments: { id: "zoom_in", params: {} },
    })) as ToolReply;

    expect(reply.isError).toBe(true);
    expect(textOf(reply)).toContain("等待页面回执超时（200ms）");
  });

  it("新页面接管：c1 连接后 c2 连接，调用发给 c2；c2 断开后调用报未连接，不回退到 c1", async () => {
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const client = await startMcp(bridge);
    cleanups.push(() => client.close());

    const hits1: string[] = [];
    const page1 = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name: string };
      hits1.push(req.name);
      page1.send(JSON.stringify({ id: req.id, ok: true, result: { from: "c1" }, message: "" }));
    });
    cleanups.push(() => page1.terminate());

    const hits2: string[] = [];
    const page2 = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name: string };
      hits2.push(req.name);
      page2.send(JSON.stringify({ id: req.id, ok: true, result: { from: "c2" }, message: "" }));
    });
    cleanups.push(() => page2.terminate());
    await tick();

    const first = (await client.callTool({
      name: "call_capability",
      arguments: { id: "zoom_in", params: {} },
    })) as ToolReply;
    expect(textOf(first)).toContain('"from":"c2"');
    expect(hits1).toEqual([]);
    expect(hits2).toEqual(["zoom_in"]);

    // c2 断开后不得回退到 c1（否则又会出现"调了没反应"）
    page2.terminate();
    await tick();

    const second = (await client.callTool({
      name: "call_capability",
      arguments: { id: "zoom_in", params: {} },
    })) as ToolReply;
    expect(second.isError).toBe(true);
    expect(textOf(second)).toBe("地图页面未连接，请确认 apps/map 已打开");
    expect(hits1).toEqual([]);
  });

  it("无 index 时跳过白名单与缺参校验，仍转发 WS", async () => {
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const client = await startMcp(bridge);
    cleanups.push(() => client.close());

    const page = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name: string };
      page.send(JSON.stringify({ id: req.id, ok: true, result: { any: "id" }, message: "" }));
    });
    cleanups.push(() => page.terminate());

    const reply = (await client.callTool({
      name: "call_capability",
      arguments: { id: "whatever_id", params: {} },
    })) as ToolReply;

    expect(reply.isError).toBeUndefined();
    expect(textOf(reply)).toContain('ok: whatever_id\n{"any":"id"}');
  });

  it("本轮白名单：query 命中 2 条时只放行这 2 条，第 3 条 NOT_ALLOWED 且不下发", async () => {
    const index = indexOf([
      { id: "camera_zoom_in", name: "放大地图", params: [], kind: "readonly" },
      { id: "camera_zoom_out", name: "缩小地图", params: [], kind: "readonly" },
      { id: "camera_reset", name: "复位视角", params: [], kind: "readonly" },
      { id: "layer_show", name: "显示图层", params: [], kind: "readonly" },
      { id: "layer_hide", name: "隐藏图层", params: [], kind: "readonly" },
    ]);
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const client = await startMcp(bridge, index);
    cleanups.push(() => client.close());

    const received: string[] = [];
    const page = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name: string };
      received.push(req.name);
      page.send(JSON.stringify({ id: req.id, ok: true, result: { done: req.name } }));
    });
    cleanups.push(() => page.terminate());

    const blocked = (await client.callTool({
      name: "call_capability",
      arguments: { id: "camera_reset", query: "图层", params: {} },
    })) as ToolReply;
    expect(blocked.isError).toBe(true);
    expect(textOf(blocked)).toContain("NOT_ALLOWED");
    expect(textOf(blocked)).toContain("layer_show");
    expect(received).toEqual([]);

    const allowed = (await client.callTool({
      name: "call_capability",
      arguments: { id: "layer_show", query: "图层", params: {} },
    })) as ToolReply;
    expect(allowed.isError).toBeUndefined();
    expect(received).toEqual(["layer_show"]);
  });

  it("空集：query 零命中时退化为只读全集，mutation 被拒且文案说明只允许只读", async () => {
    const index = indexOf([
      { id: "camera_get_view", name: "取相机视角", params: [], kind: "readonly" },
      { id: "layer_hide", name: "隐藏图层", params: [], kind: "mutation" },
    ]);
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const client = await startMcp(bridge, index);
    cleanups.push(() => client.close());

    const received: string[] = [];
    const page = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name: string };
      received.push(req.name);
      page.send(JSON.stringify({ id: req.id, ok: true, result: {} }));
    });
    cleanups.push(() => page.terminate());

    const rejected = (await client.callTool({
      name: "call_capability",
      arguments: { id: "layer_hide", query: "外星人", params: {} },
    })) as ToolReply;
    expect(rejected.isError).toBe(true);
    expect(textOf(rejected)).toContain("NOT_ALLOWED");
    expect(textOf(rejected)).toContain("仅允许只读操作");
    expect(received).toEqual([]);

    const ok = (await client.callTool({
      name: "call_capability",
      arguments: { id: "camera_get_view", query: "外星人", params: {} },
    })) as ToolReply;
    expect(ok.isError).toBeUndefined();
    expect(received).toEqual(["camera_get_view"]);
  });

  it("危险闸门：danger/destructive 未 confirmed 返回 NEEDS_CONFIRM 且页面 0 次；confirmed 后执行", async () => {
    const index = indexOf([
      { id: "draw_clear", name: "清空绘制", params: [], kind: "mutation", danger: true },
      { id: "measure_clear", name: "清空量算", params: [], kind: "destructive" },
      { id: "camera_reset", name: "复位视角", params: [], kind: "mutation", danger: true },
    ]);
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const client = await startMcp(bridge, index);
    cleanups.push(() => client.close());

    const received: string[] = [];
    const page = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name: string };
      received.push(req.name);
      page.send(JSON.stringify({ id: req.id, ok: true, result: { done: req.name } }));
    });
    cleanups.push(() => page.terminate());

    for (const id of ["draw_clear", "measure_clear"]) {
      const blocked = (await client.callTool({
        name: "call_capability",
        arguments: { id, query: "清空", params: {} },
      })) as ToolReply;
      expect(blocked.isError).toBe(true);
      expect(textOf(blocked)).toContain("NEEDS_CONFIRM");
    }
    expect(received).toEqual([]);

    const confirmed = (await client.callTool({
      name: "call_capability",
      arguments: { id: "draw_clear", query: "清空", params: {}, confirmed: true },
    })) as ToolReply;
    expect(confirmed.isError).toBeUndefined();
    expect(received).toEqual(["draw_clear"]);

    // 免确认白名单：camera_* 即使 danger 也不拦
    const exempt = (await client.callTool({
      name: "call_capability",
      arguments: { id: "camera_reset", query: "复位", params: {} },
    })) as ToolReply;
    expect(exempt.isError).toBeUndefined();
    expect(received).toEqual(["draw_clear", "camera_reset"]);
  });

  it("错误码透出：页面回 INVALID_PARAMS 时工具文案带同样 code", async () => {
    const index = indexOf([
      { id: "camera_zoom_in", name: "放大地图", params: [], kind: "readonly" },
    ]);
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const client = await startMcp(bridge, index);
    cleanups.push(() => client.close());

    const page = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string };
      page.send(
        JSON.stringify({
          id: req.id,
          ok: false,
          code: "INVALID_PARAMS",
          message: "delta 必须是数字",
        }),
      );
    });
    cleanups.push(() => page.terminate());

    const reply = (await client.callTool({
      name: "call_capability",
      arguments: { id: "camera_zoom_in", query: "放大", params: { delta: "x" } },
    })) as ToolReply;

    expect(reply.isError).toBe(true);
    expect(textOf(reply)).toBe("INVALID_PARAMS: delta 必须是数字");
  });
});
