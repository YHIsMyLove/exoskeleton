import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import type { AuditRecord } from "./audit.js";
import { type Bridge, startBridge } from "./bridge.js";
import {
  type CapabilityIndex,
  type CapabilityIndexEntry,
  readCapabilityIndex,
} from "./capability-index.js";
import { ConfigError } from "./config.js";
import { createMcpServer } from "./server.js";
import { createToolRuntime, type NeedsConfirmPayload, type ToolRuntime } from "./tool.js";

interface ToolReply {
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
}

const textOf = (reply: ToolReply): string => reply.content.map((item) => item.text ?? "").join("");

/** 没连页面的 bridge：用来测纯校验分支（绝不能真的转发出去）。 */
const noPageBridge: Bridge = {
  port: 0,
  call: () => Promise.resolve({ ok: false, message: "地图页面未连接，请确认 Demo 页面已打开" }),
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

async function startMcp(
  bridge: Bridge,
  index?: CapabilityIndex,
  env?: NodeJS.ProcessEnv,
): Promise<{ client: Client; runtime: ToolRuntime }> {
  const runtime = createToolRuntime(bridge, index, env);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await Promise.all([
    // 测试模拟宿主内部调用链：显式开启 call_capability（对外默认关闭）
    client.connect(clientTransport),
    createMcpServer({ runtime, exposeCallCapability: true }).connect(serverTransport),
  ]);
  return { client, runtime };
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
function indexOf(
  entries: CapabilityIndexEntry[],
  aliases: Record<string, string> = {},
): CapabilityIndex {
  return {
    ids: entries.map((entry) => entry.id),
    byId: new Map(entries.map((e) => [e.id, e])),
    aliases: new Map(Object.entries(aliases)),
  };
}

/** 让出两个 macrotask，确保「不该发的消息」有机会被页面收到。 */
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));

let cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  cleanups = [];
  vi.restoreAllMocks();
});

describe("call_capability", () => {
  it("tools/list 只暴露 1 个 call_capability，schema 无 query/confirmed / anyOf / type 数组 / required", async () => {
    const { client } = await startMcp(noPageBridge);
    cleanups.push(() => client.close());

    const { tools } = await client.listTools();
    expect(tools).toHaveLength(1);

    const tool = tools[0];
    expect(tool.name).toBe("call_capability");
    // 白名单走侧信道、确认走服务端 token：模型能填的只有 id 与 params
    expect(Object.keys(tool.inputSchema.properties ?? {})).toEqual(["id", "params"]);

    for (const node of schemaObjects(tool.inputSchema)) {
      expect(node.anyOf).toBeUndefined();
      expect(node.oneOf).toBeUndefined();
      expect(Array.isArray(node.type)).toBe(false);
      expect(node.required).toBeUndefined();
      expect(node.additionalProperties).toBeUndefined();
    }
  });

  it("别名：调用旧 id 解析到新 id，页面收到新 id", async () => {
    const index = indexOf(
      [
        {
          id: "camera_zoom_in",
          name: "放大地图",
          params: [{ name: "delta" }],
          kind: "readonly",
        },
      ],
      { camera_zoom_plus: "camera_zoom_in" },
    );
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const { client } = await startMcp(bridge, index);
    cleanups.push(() => client.close());

    const page = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name: string };
      // registry 的 aliasOf：旧 id 不应原样下发到页面
      expect(req.name).toBe("camera_zoom_in");
      page.send(JSON.stringify({ id: req.id, ok: true, result: { zoom: 5 } }));
    });
    cleanups.push(() => page.terminate());

    const reply = (await client.callTool({
      name: "call_capability",
      arguments: { id: "camera_zoom_plus", params: { delta: 1 } },
    })) as { isError?: boolean; content: Array<{ text?: string }> };
    expect(reply.isError).not.toBe(true);
    expect(reply.content.map((item) => item.text ?? "").join("")).toContain("zoom");
  });

  it("WS 往返：转发 {name,params} 给页面，按 id 匹配回执并返回结果", async () => {
    const index = indexOf([
      {
        id: "camera_zoom_in",
        name: "放大地图",
        params: [{ name: "delta" }],
        kind: "readonly",
      },
    ]);
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const { client } = await startMcp(bridge, index);
    cleanups.push(() => client.close());

    const page = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name: string; params: Record<string, unknown> };
      // 模拟 Demo 页面：收到请求就调 window.exoMap[name](params)，回传同 id
      expect(req.name).toBe("camera_zoom_in");
      expect(req.params).toEqual({ delta: 2 });
      page.send(
        JSON.stringify({ id: req.id, ok: true, result: { zoom: 6 }, message: "放大 2 级" }),
      );
    });
    cleanups.push(() => page.terminate());

    const reply = (await client.callTool({
      name: "call_capability",
      arguments: { id: "camera_zoom_in", params: { delta: 2 } },
    })) as ToolReply;

    expect(reply.isError).toBeUndefined();
    expect(textOf(reply)).toContain('ok: camera_zoom_in\n{"zoom":6}');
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
    const { client } = await startMcp(bridge, index);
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

  it("index 直读：description/whenToUse 带进条目，检索才有语料", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exo-cap-"));
    const file = join(dir, "_capability-index.json");
    await writeFile(
      file,
      JSON.stringify({
        name: "demo",
        version: "1.0",
        capabilities: [
          {
            id: "draw_clear",
            name: "清空绘制",
            domain: "draw",
            description: "清掉所有已画的图形",
            whenToUse: "用户要求清空标绘时",
            params: [],
          },
        ],
      }),
      "utf8",
    );
    const entry = readCapabilityIndex(file)?.byId.get("draw_clear");
    expect(entry?.description).toBe("清掉所有已画的图形");
    expect(entry?.whenToUse).toBe("用户要求清空标绘时");
  });

  it("缺参：index 标记为 required 的参数缺失时 isError，且不发 WS", async () => {
    const index = indexOf([
      {
        id: "locate",
        name: "定位",
        params: [{ name: "lon", required: true }],
        kind: "readonly",
      },
    ]);

    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const { client } = await startMcp(bridge, index);
    cleanups.push(() => client.close());

    const received: unknown[] = [];
    const page = await connectPage(bridge.port, (raw) => received.push(raw));
    cleanups.push(() => page.terminate());

    const reply = (await client.callTool({
      name: "call_capability",
      arguments: { id: "locate", params: {} },
    })) as ToolReply;

    await tick();
    expect(reply.isError).toBe(true);
    expect(textOf(reply)).toBe("缺少参数：lon");
    expect(received).toEqual([]);
  });

  it("params 白名单：未声明参数直接 INVALID_PARAMS，页面零调用", async () => {
    const index = indexOf([
      {
        id: "camera_zoom_in",
        name: "放大地图",
        params: [{ name: "delta" }],
        kind: "readonly",
      },
    ]);
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const { client, runtime } = await startMcp(bridge, index);
    cleanups.push(() => client.close());

    const received: unknown[] = [];
    const page = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string };
      received.push(raw);
      page.send(JSON.stringify({ id: req.id, ok: true, result: {} }));
    });
    cleanups.push(() => page.terminate());

    runtime.setTurnContext("放大");
    const rejected = (await client.callTool({
      name: "call_capability",
      arguments: { id: "camera_zoom_in", params: { delta: 1, evil: true } },
    })) as ToolReply;

    await tick();
    expect(rejected.isError).toBe(true);
    expect(textOf(rejected)).toContain("INVALID_PARAMS");
    expect(textOf(rejected)).toContain("evil");
    expect(received).toEqual([]);

    const ok = (await client.callTool({
      name: "call_capability",
      arguments: { id: "camera_zoom_in", params: { delta: 1 } },
    })) as ToolReply;
    expect(ok.isError).toBeUndefined();
    expect(received).toHaveLength(1);
  });

  it("页面未连接：直接 isError，不挂起", async () => {
    const index = indexOf([
      { id: "camera_zoom_in", name: "放大地图", params: [], kind: "readonly" },
    ]);
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const { client } = await startMcp(bridge, index);
    cleanups.push(() => client.close());

    const reply = (await client.callTool({
      name: "call_capability",
      arguments: { id: "camera_zoom_in", params: {} },
    })) as ToolReply;

    expect(reply.isError).toBe(true);
    expect(textOf(reply)).toBe("地图页面未连接，请确认 Demo 页面已打开");
  });

  it("超时：页面不回执时按 EXO_WS_TIMEOUT_MS 返回 isError", async () => {
    const index = indexOf([
      { id: "camera_zoom_in", name: "放大地图", params: [], kind: "readonly" },
    ]);
    const bridge = await startBridge(0, 200);
    cleanups.push(() => bridge.close());
    const { client } = await startMcp(bridge, index);
    cleanups.push(() => client.close());

    // 连上但永远不回执
    const page = await connectPage(bridge.port, () => {});
    cleanups.push(() => page.terminate());

    const reply = (await client.callTool({
      name: "call_capability",
      arguments: { id: "camera_zoom_in", params: {} },
    })) as ToolReply;

    expect(reply.isError).toBe(true);
    expect(textOf(reply)).toContain("等待页面回执超时（200ms）");
  });

  it("新页面接管：c1 连接后 c2 连接，调用发给 c2；c2 断开后调用报未连接，不回退到 c1", async () => {
    const index = indexOf([
      { id: "camera_zoom_in", name: "放大地图", params: [], kind: "readonly" },
    ]);
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const { client } = await startMcp(bridge, index);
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
      arguments: { id: "camera_zoom_in", params: {} },
    })) as ToolReply;
    expect(textOf(first)).toContain('"from":"c2"');
    expect(hits1).toEqual([]);
    expect(hits2).toEqual(["camera_zoom_in"]);

    // c2 断开后不得回退到 c1（否则又会出现"调了没反应"）
    page2.terminate();
    await tick();

    const second = (await client.callTool({
      name: "call_capability",
      arguments: { id: "camera_zoom_in", params: {} },
    })) as ToolReply;
    expect(second.isError).toBe(true);
    expect(textOf(second)).toBe("地图页面未连接，请确认 Demo 页面已打开");
    expect(hits1).toEqual([]);
  });

  it("无 index：不再转发，一律 NOT_ALLOWED（fail-closed）", async () => {
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const { client, runtime } = await startMcp(bridge);
    cleanups.push(() => client.close());

    const received: unknown[] = [];
    const page = await connectPage(bridge.port, (raw) => received.push(raw));
    cleanups.push(() => page.terminate());

    runtime.setTurnContext("放大");
    const reply = (await client.callTool({
      name: "call_capability",
      arguments: { id: "whatever_id", params: {} },
    })) as ToolReply;

    await tick();
    expect(reply.isError).toBe(true);
    expect(textOf(reply)).toContain("NOT_ALLOWED");
    expect(textOf(reply)).toContain("未加载能力索引");
    expect(received).toEqual([]);
  });

  it("默认不启用本轮检索闸门：未命中的通用写能力也可调用并走确认", async () => {
    const index = indexOf([
      {
        id: "geometry_load",
        name: "加载几何",
        params: [{ name: "geojson", required: true }],
        kind: "mutation",
        description: "把 GeoJSON 加载成场景几何。",
        whenToUse: "用户要把点线面画到地图上时使用。",
      },
      { id: "camera_get_view", name: "读取相机视角", params: [], kind: "readonly" },
    ]);
    const runtime = createToolRuntime(noPageBridge, index, {});
    runtime.setTurnContext("把这两个地方中间连一条线");
    const res = await runtime.call({ id: "geometry_load", params: { geojson: "LineString" } });
    expect(textOf(res)).toContain("NEEDS_CONFIRM");
    runtime.close();
  });

  it("白名单来源是侧信道：参数里塞 query 无效，setTurnContext 才决定允许集", async () => {
    const index = indexOf([
      { id: "camera_zoom_in", name: "放大地图", params: [], kind: "readonly" },
      { id: "camera_zoom_out", name: "缩小地图", params: [], kind: "readonly" },
      { id: "layer_hide", name: "隐藏图层", params: [], kind: "mutation" },
      { id: "remove_layer", name: "删除图层", params: [], kind: "destructive" },
    ]);
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const { client, runtime } = await startMcp(bridge, index, { EXO_TURN_GATE: "search" });
    cleanups.push(() => client.close());

    const received: string[] = [];
    const page = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name: string };
      received.push(req.name);
      page.send(JSON.stringify({ id: req.id, ok: true, result: { done: req.name } }));
    });
    cleanups.push(() => page.terminate());

    // 模型在参数里伪造 query：不参与任何判定
    runtime.setTurnContext("放大");
    const blocked = (await client.callTool({
      name: "call_capability",
      arguments: { id: "layer_hide", query: "图层", params: {} },
    })) as ToolReply;
    expect(blocked.isError).toBe(true);
    expect(textOf(blocked)).toContain("NOT_ALLOWED");
    expect(textOf(blocked)).toContain("本轮用户原话只放行：camera_zoom_in、camera_zoom_out");
    expect(received).toEqual([]);

    const allowed = (await client.callTool({
      name: "call_capability",
      arguments: { id: "camera_zoom_in", query: "删除图层", params: {} },
    })) as ToolReply;
    expect(allowed.isError).toBeUndefined();
    expect(received).toEqual(["camera_zoom_in"]);

    // 换成本轮原话后允许集才跟着变；mutation 现在要审批，不再直接下发
    runtime.setTurnContext("图层");
    const allowedByText = (await client.callTool({
      name: "call_capability",
      arguments: { id: "layer_hide", params: {} },
    })) as ToolReply;
    expect(allowedByText.isError).toBe(true);
    expect(textOf(allowedByText)).toContain("NEEDS_CONFIRM");
    expect(received).toEqual(["camera_zoom_in"]);

    const payload = JSON.parse(textOf(allowedByText)) as NeedsConfirmPayload;
    const confirmed = await runtime.runConfirmed(payload.confirmToken, {});
    expect(textOf(confirmed)).toContain("ok: layer_hide");
    expect(received).toEqual(["camera_zoom_in", "layer_hide"]);
  });

  it("跨进程侧信道：子进程模式靠 EXO_TURN_CONTEXT_FILE 拿到本轮原话", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exo-turn-"));
    const file = join(dir, "turn.txt");
    await writeFile(file, "放大", "utf8");
    const index = indexOf([
      { id: "camera_zoom_in", name: "放大地图", params: [], kind: "readonly" },
      { id: "layer_hide", name: "隐藏图层", params: [], kind: "mutation" },
    ]);
    const pageCalls: string[] = [];
    const recording: Bridge = {
      port: 0,
      call: (name) => {
        pageCalls.push(name);
        return Promise.resolve({ ok: true, result: {} });
      },
      close: () => Promise.resolve(),
    };
    const runtime = createToolRuntime(recording, index, {
      EXO_TURN_CONTEXT_FILE: file,
      EXO_TURN_GATE: "search",
    });

    const blocked = await runtime.call({ id: "layer_hide", params: {} });
    expect(textOf(blocked)).toContain("NOT_ALLOWED");
    expect(pageCalls).toEqual([]);

    const allowed = await runtime.call({ id: "camera_zoom_in", params: {} });
    expect(allowed.isError).toBeUndefined();

    await new Promise((resolve) => setTimeout(resolve, 10));
    await writeFile(file, "图层", "utf8");
    const switched = await runtime.call({ id: "layer_hide", params: {} });
    expect(textOf(switched)).toContain("NEEDS_CONFIRM");
    expect(pageCalls).toEqual(["camera_zoom_in"]);
  });

  it("零命中退化为只读兜底：无 kind 的能力不进只读集，拒绝并打日志", async () => {
    const warn = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const index = indexOf([
      { id: "camera_get_view", name: "取相机视角", params: [], kind: "readonly" },
      { id: "legacy_purge", name: "历史清空", params: [] },
    ]);
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const { client, runtime } = await startMcp(bridge, index, { EXO_TURN_GATE: "search" });
    cleanups.push(() => client.close());

    const received: string[] = [];
    const page = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name: string };
      received.push(req.name);
      page.send(JSON.stringify({ id: req.id, ok: true, result: {} }));
    });
    cleanups.push(() => page.terminate());

    runtime.setTurnContext("外星人");
    const rejected = (await client.callTool({
      name: "call_capability",
      arguments: { id: "legacy_purge", params: {} },
    })) as ToolReply;
    expect(rejected.isError).toBe(true);
    expect(textOf(rejected)).toContain("NOT_ALLOWED");
    expect(textOf(rejected)).toContain("仅允许只读操作");
    expect(received).toEqual([]);

    const logs = warn.mock.calls.map((call) => String(call[0])).join("");
    expect(logs).toContain("legacy_purge 的 kind=(缺失)，按 mutation 处理");
    warn.mockRestore();

    const ok = (await client.callTool({
      name: "call_capability",
      arguments: { id: "camera_get_view", params: {} },
    })) as ToolReply;
    expect(ok.isError).toBeUndefined();
    expect(received).toEqual(["camera_get_view"]);
  });

  it("危险闸门：danger/destructive 返回一次性 token，runConfirmed 校验后才下发，重放即拒", async () => {
    const index = indexOf([
      {
        id: "draw_clear",
        name: "清空绘制",
        params: [{ name: "level" }],
        kind: "mutation",
        danger: true,
      },
      { id: "measure_clear", name: "清空量算", params: [], kind: "destructive" },
    ]);
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const { client, runtime } = await startMcp(bridge, index);
    cleanups.push(() => client.close());

    const received: string[] = [];
    const page = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name: string };
      received.push(req.name);
      page.send(JSON.stringify({ id: req.id, ok: true, result: { done: req.name } }));
    });
    cleanups.push(() => page.terminate());

    runtime.setTurnContext("清空");
    const blocked = (await client.callTool({
      name: "call_capability",
      arguments: { id: "draw_clear", params: { level: 1 } },
    })) as ToolReply;
    expect(blocked.isError).toBe(true);
    const payload = JSON.parse(textOf(blocked)) as NeedsConfirmPayload;
    expect(payload.code).toBe("NEEDS_CONFIRM");
    expect(payload.name).toBe("清空绘制");
    expect(payload.id).toBe("draw_clear");
    expect(payload.confirmToken.length).toBeGreaterThan(10);
    expect(payload.expiresAt).toBeGreaterThan(Date.now());
    expect(received).toEqual([]);

    // 模型自己塞 confirmed:true 也不再有任何作用（schema 已无该字段）
    const selfConfirmed = (await client.callTool({
      name: "call_capability",
      arguments: { id: "draw_clear", params: { level: 1 }, confirmed: true },
    })) as ToolReply;
    expect(selfConfirmed.isError).toBe(true);
    expect(textOf(selfConfirmed)).toContain("NEEDS_CONFIRM");
    const second = JSON.parse(textOf(selfConfirmed)) as NeedsConfirmPayload;

    // 伪造 token
    const forged = await runtime.runConfirmed("not-a-token", { level: 1 });
    expect(textOf(forged)).toContain("INVALID_TOKEN");

    // 参数变了：拒，且该 token 作废
    const mismatch = await runtime.runConfirmed(second.confirmToken, { level: 2 });
    expect(textOf(mismatch)).toContain("INVALID_TOKEN");
    expect(textOf(mismatch)).toContain("paramsHash");

    // v2 口径：danger:true 按破坏性处理，参数一致也必须带 receipt 才执行；重放即拒
    expect(payload.level).toBe("destructive");
    const ok = await runtime.runConfirmed(
      payload.confirmToken,
      { level: 1 },
      { receipt: payload.receipt },
    );
    expect(textOf(ok)).toContain("ok: draw_clear");
    expect(received).toEqual(["draw_clear"]);
    const replay = await runtime.runConfirmed(
      payload.confirmToken,
      { level: 1 },
      { receipt: payload.receipt },
    );
    expect(textOf(replay)).toContain("INVALID_TOKEN");
    expect(received).toEqual(["draw_clear"]);

    // destructive 同样要 token
    const destructive = (await client.callTool({
      name: "call_capability",
      arguments: { id: "measure_clear", params: {} },
    })) as ToolReply;
    expect(JSON.parse(textOf(destructive)).code).toBe("NEEDS_CONFIRM");
  });

  it("本轮写能力命中时仍放行只读辅助能力（飞到武汉可先调天地图地理编码）", async () => {
    const index = indexOf([
      {
        id: "camera_fly_to",
        name: "相机飞行到目标",
        params: [{ name: "target", required: true }],
        kind: "mutation",
        description: "把相机飞到指定地点并保持俯视高度，带过渡动画。",
        whenToUse: "用户说去某地、定位到某个位置或飞到某个坐标时使用。",
      },
      {
        id: "tdt_addr_to_geocode",
        name: "天地图地理编码",
        params: [{ name: "address", required: true }],
        kind: "readonly",
        description: "把完整地址解析为经纬度（CGCS2000/WGS84），返回 lon、lat、score、level。",
        whenToUse: "用户给出详细地址要查坐标，或需要把地址转换为经纬度再调用地图能力时使用。",
      },
      { id: "layer_hide", name: "隐藏图层", params: [], kind: "mutation" },
    ]);
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const { runtime } = await startMcp(bridge, index);
    const received: string[] = [];
    const page = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name: string };
      received.push(req.name);
      page.send(JSON.stringify({ id: req.id, ok: true, result: { lon: 114.3055, lat: 30.5928 } }));
    });
    cleanups.push(() => page.terminate());

    runtime.setTurnContext("嗯，帮忙飞到武汉。");
    const geocode = await runtime.call({
      id: "tdt_addr_to_geocode",
      params: { address: "湖北省武汉市" },
    });
    expect(textOf(geocode)).not.toContain("NOT_ALLOWED");
    expect(received).toEqual(["tdt_addr_to_geocode"]);

    const fly = await runtime.call({ id: "camera_fly_to", params: { target: "114.30,30.59" } });
    expect(textOf(fly)).toContain("NEEDS_CONFIRM");
    expect(received).toEqual(["tdt_addr_to_geocode"]);
  });

  it("默认确认 TTL 足够人工确认（≥120s）", async () => {
    const index = indexOf([{ id: "layer_hide", name: "隐藏图层", params: [], kind: "mutation" }]);
    const runtime = createToolRuntime(noPageBridge, index, {});
    runtime.setTurnContext("隐藏图层");
    const before = Date.now();
    const issued = JSON.parse(textOf(await runtime.call({ id: "layer_hide", params: {} }))) as {
      code: string;
      expiresAt: number;
    };
    expect(issued.code).toBe("NEEDS_CONFIRM");
    expect(issued.expiresAt - before).toBeGreaterThanOrEqual(110_000);
  });

  it("token TTL：过期后 runConfirmed 拒绝", async () => {
    const env = { EXO_CONFIRM_TTL_MS: "1" };
    const index = indexOf([{ id: "draw_clear", name: "清空绘制", params: [], danger: true }]);
    const runtime = createToolRuntime(noPageBridge, index, env);
    runtime.setTurnContext("清空");

    const issued = JSON.parse(textOf(await runtime.call({ id: "draw_clear", params: {} })));
    expect(issued.code).toBe("NEEDS_CONFIRM");
    await new Promise((resolve) => setTimeout(resolve, 10));
    const expired = await runtime.runConfirmed(issued.confirmToken, {});
    expect(textOf(expired)).toContain("INVALID_TOKEN");
    expect(textOf(expired)).toContain("已过期");
  });

  it("多实例隔离：A 签发的 token 在 B 里无效", async () => {
    const index = indexOf([{ id: "draw_clear", name: "清空绘制", params: [], danger: true }]);
    const a = createToolRuntime(noPageBridge, index);
    const b = createToolRuntime(noPageBridge, index);
    a.setTurnContext("清空");
    b.setTurnContext("清空");

    const issued = JSON.parse(textOf(await a.call({ id: "draw_clear", params: {} })));
    expect(textOf(await b.runConfirmed(issued.confirmToken, {}))).toContain("INVALID_TOKEN");
  });

  it("pending 表周期清理：TTL 到期后一个清理周期内回落，close 清空定时器与表", async () => {
    const env = { EXO_CONFIRM_TTL_MS: "10", EXO_CONFIRM_SWEEP_MS: "400" };
    const index = indexOf([{ id: "draw_clear", name: "清空绘制", params: [], danger: true }]);
    const runtime = createToolRuntime(noPageBridge, index, env);
    runtime.setTurnContext("清空");

    for (let i = 0; i < 50; i += 1) await runtime.call({ id: "draw_clear", params: {} });
    const before = runtime.pendingCount();
    await new Promise((resolve) => setTimeout(resolve, 560));
    const after = runtime.pendingCount();
    runtime.close();

    expect(before).toBe(50);
    expect(after).toBe(0);
    expect(runtime.pendingCount()).toBe(0);
  });

  it("危险优先级：camera_* 前缀不再豁免 danger:true", async () => {
    const index = indexOf([
      {
        id: "camera_danger_demo",
        name: "危险相机演示",
        params: [],
        kind: "mutation",
        danger: true,
      },
      { id: "camera_zoom_in", name: "放大地图", params: [], kind: "readonly" },
    ]);
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const { client, runtime } = await startMcp(bridge, index);
    cleanups.push(() => client.close());

    const received: string[] = [];
    const page = await connectPage(bridge.port, (raw) => {
      const req = raw as { id: string; name: string };
      received.push(req.name);
      page.send(JSON.stringify({ id: req.id, ok: true, result: {} }));
    });
    cleanups.push(() => page.terminate());

    runtime.setTurnContext("danger");
    const flagged = (await client.callTool({
      name: "call_capability",
      arguments: { id: "camera_danger_demo", params: {} },
    })) as ToolReply;
    expect(flagged.isError).toBe(true);
    const payload = JSON.parse(textOf(flagged)) as NeedsConfirmPayload;
    expect(payload.code).toBe("NEEDS_CONFIRM");
    expect(payload.name).toBe("危险相机演示");
    expect(received).toEqual([]);

    // 同样 camera_*、但没标 danger 的，直接放行
    runtime.setTurnContext("放大");
    const plain = (await client.callTool({
      name: "call_capability",
      arguments: { id: "camera_zoom_in", params: {} },
    })) as ToolReply;
    expect(plain.isError).toBeUndefined();
    expect(received).toEqual(["camera_zoom_in"]);
  });

  it("页面自报 kind 与 index 冲突：以 index 为准并打日志，超时也按 index 的 kind", async () => {
    const warn = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const index = indexOf([{ id: "layer_hide", name: "隐藏图层", params: [], kind: "mutation" }]);
    const bridge = await startBridge(0, 5000, { index });
    cleanups.push(() => bridge.close());

    const page = await connectPage(bridge.port, () => {});
    cleanups.push(() => page.terminate());
    page.send(
      JSON.stringify({
        type: "hello",
        role: "page",
        app: "demo",
        capabilities: [
          { id: "layer_hide", kind: "readonly" },
          { id: "page_only", kind: "readonly" },
        ],
      }),
    );
    await tick();

    const info = bridge.page();
    expect(info?.legacy).toBe(false);
    // index 有该能力 → 忽略自报；index 没有 → 兜底收下
    expect(info?.capabilities.get("layer_hide")).toBeUndefined();
    expect(info?.capabilities.get("page_only")).toBe("readonly");
    // 超时按 index 的 mutation（30s），不是页面自报的 readonly（10s）
    expect(bridge.timeoutFor("layer_hide")).toBe(30000);
    expect(bridge.timeoutFor("page_only")).toBe(10000);

    const logs = warn.mock.calls.map((call) => String(call[0])).join("");
    expect(logs).toContain("layer_hide 页面自报 kind=readonly 与 index kind=mutation 冲突");
    warn.mockRestore();
  });

  it("错误码透出：页面回 INVALID_PARAMS 时工具文案带同样 code", async () => {
    const index = indexOf([
      {
        id: "camera_zoom_in",
        name: "放大地图",
        params: [{ name: "delta" }],
        kind: "readonly",
      },
    ]);
    const bridge = await startBridge(0, 5000);
    cleanups.push(() => bridge.close());
    const { client } = await startMcp(bridge, index);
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
      arguments: { id: "camera_zoom_in", params: { delta: "x" } },
    })) as ToolReply;

    expect(reply.isError).toBe(true);
    expect(textOf(reply)).toBe("INVALID_PARAMS: delta 必须是数字");
  });
});

describe("call_capability 暴露面与三级闸门", () => {
  it("对外 MCP 默认零工具：不暴露 call_capability，直接调用被拒", async () => {
    const index = indexOf([
      { id: "camera_zoom_in", name: "放大地图", params: [], kind: "readonly" },
    ]);
    const runtime = createToolRuntime(noPageBridge, index);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "external", version: "0.0.0" });
    await Promise.all([
      client.connect(clientTransport),
      createMcpServer({ runtime }).connect(serverTransport),
    ]);
    cleanups.push(() => client.close());

    const { tools } = await client.listTools();
    expect(tools).toEqual([]);

    const reply = (await client.callTool({
      name: "call_capability",
      arguments: { id: "camera_zoom_in", params: {} },
    })) as ToolReply;
    expect(reply.isError).toBe(true);
    expect(textOf(reply)).toContain("不对外暴露");
  });

  it("暴露矩阵：读自动放行、写需审批、破坏性需审批 + 一次性回执", async () => {
    const index = indexOf([
      { id: "camera_get_view", name: "取相机视角", params: [], kind: "readonly" },
      { id: "layer_hide", name: "隐藏图层", params: [], kind: "mutation" },
      { id: "remove_layer", name: "删除图层", params: [{ name: "name" }], kind: "destructive" },
    ]);
    const calls: string[] = [];
    const bridge: Bridge = {
      port: 0,
      call: (name) => {
        calls.push(name);
        return Promise.resolve({ ok: true, result: {} });
      },
      close: () => Promise.resolve(),
    };
    const runtime = createToolRuntime(bridge, index);
    runtime.setTurnContext("视角 图层 删除");

    // 读：自动放行，直接下发
    const read = await runtime.call({ id: "camera_get_view", params: {} });
    expect(read.isError).toBeUndefined();
    expect(calls).toEqual(["camera_get_view"]);

    // 写：只签发 token，不下发
    const write = await runtime.call({ id: "layer_hide", params: {} });
    const writePayload = JSON.parse(textOf(write)) as NeedsConfirmPayload;
    expect(writePayload.code).toBe("NEEDS_CONFIRM");
    expect(writePayload.level).toBe("write");
    expect(writePayload.receipt).toBeUndefined();
    expect(calls).toEqual(["camera_get_view"]);

    const writeOk = await runtime.runConfirmed(writePayload.confirmToken, {});
    expect(writeOk.isError).toBeUndefined();
    expect(calls).toEqual(["camera_get_view", "layer_hide"]);

    // 破坏性：签发 receipt，必须原样回传
    const destructive = await runtime.call({ id: "remove_layer", params: { name: "管线" } });
    const destructivePayload = JSON.parse(textOf(destructive)) as NeedsConfirmPayload;
    expect(destructivePayload.level).toBe("destructive");
    expect(typeof destructivePayload.receipt).toBe("string");
    expect(calls).toEqual(["camera_get_view", "layer_hide"]);

    const noReceipt = await runtime.runConfirmed(destructivePayload.confirmToken, { name: "管线" });
    expect(textOf(noReceipt)).toContain("INVALID_RECEIPT");
    expect(calls).toEqual(["camera_get_view", "layer_hide"]);

    // token 已因回执失败作废：即使补 receipt 也不能重放
    const replay = await runtime.runConfirmed(
      destructivePayload.confirmToken,
      { name: "管线" },
      { receipt: destructivePayload.receipt, actor: "user:test" },
    );
    expect(textOf(replay)).toContain("INVALID_TOKEN");

    // 重新签发并用正确回执执行一次
    const again = JSON.parse(
      textOf(await runtime.call({ id: "remove_layer", params: { name: "管线" } })),
    ) as NeedsConfirmPayload;
    const ok = await runtime.runConfirmed(
      again.confirmToken,
      { name: "管线" },
      { receipt: again.receipt, actor: "user:test" },
    );
    expect(ok.isError).toBeUndefined();
    expect(calls).toEqual(["camera_get_view", "layer_hide", "remove_layer"]);
  });

  it("审计：允许/被拒/待确认都留痕，字段齐全", async () => {
    const records: AuditRecord[] = [];
    const index = indexOf([
      { id: "camera_zoom_in", name: "放大地图", params: [{ name: "delta" }], kind: "readonly" },
      { id: "layer_hide", name: "隐藏图层", params: [], kind: "mutation" },
    ]);
    const bridge: Bridge = {
      port: 0,
      call: () => Promise.resolve({ ok: true, result: {} }),
      close: () => Promise.resolve(),
    };
    const runtime = createToolRuntime(
      bridge,
      index,
      { EXO_TURN_GATE: "search" },
      { audit: (r) => records.push(r) },
    );
    runtime.setTurnContext("放大");

    await runtime.call({ id: "camera_zoom_in", params: { delta: 2 } }); // allowed
    await runtime.call({ id: "layer_hide", params: {} }); // denied（白名单）
    await runtime.call({ id: "not_exist", params: {} }); // denied（不存在）
    await runtime.call({}); // denied（缺 id）

    expect(records.length).toBe(4);
    for (const record of records) {
      expect(record.schemaVersion).toBe(1);
      expect(record.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
      expect(record.actor.kind).toBe("policy");
      expect(typeof record.operation).toBe("string");
      expect(record.input).toBeDefined();
      expect(["auto", "pending", "approved", "rejected", "denied", "expired"]).toContain(
        record.decision,
      );
      expect(["read", "write", "destructive"]).toContain(record.level);
      expect(typeof record.result.durationMs).toBe("number");
    }
    const allowed = records.find((r) => r.operation === "camera_zoom_in");
    expect(allowed?.decision).toBe("auto");
    expect(allowed?.result.ok).toBe(true);
    expect(allowed?.input.params).toEqual({ delta: 2 });
    const denied = records.find((r) => r.operation === "layer_hide");
    expect(denied?.decision).toBe("denied");
    expect(denied?.result.code).toBe("NOT_ALLOWED");
    expect(records.some((r) => r.operation === "not_exist" && r.decision === "denied")).toBe(true);
    expect(records.some((r) => r.operation === "" && r.decision === "denied")).toBe(true);
  });

  it("审计：写操作签发 token 记 pending，确认执行后记 allowed 且决策人为 user:<session>", async () => {
    const records: AuditRecord[] = [];
    const index = indexOf([{ id: "layer_hide", name: "隐藏图层", params: [], kind: "mutation" }]);
    const bridge: Bridge = {
      port: 0,
      call: () => Promise.resolve({ ok: true, result: {} }),
      close: () => Promise.resolve(),
    };
    const runtime = createToolRuntime(bridge, index, {}, { audit: (r) => records.push(r) });
    runtime.setTurnContext("图层");

    const issued = JSON.parse(
      textOf(await runtime.call({ id: "layer_hide", params: {} })),
    ) as NeedsConfirmPayload;
    expect(records.at(-1)?.decision).toBe("pending");
    expect(records.at(-1)?.result.code).toBe("NEEDS_CONFIRM");
    expect(records.at(-1)?.approvalId).toMatch(/^sha256:[0-9a-f]{64}$/);

    await runtime.runConfirmed(issued.confirmToken, {}, { actor: "user:session-1" });
    const executed = records.at(-1);
    expect(executed?.decision).toBe("approved");
    expect(executed?.result.ok).toBe(true);
    expect(executed?.actor).toEqual({ kind: "user", id: "user:session-1" });
    expect(executed?.operation).toBe("layer_hide");
    // 两段式同 approvalId 关联；token 原文一个字符都不落审计
    expect(executed?.approvalId).toBe(records.find((r) => r.decision === "pending")?.approvalId);
    expect(JSON.stringify(records)).not.toContain(issued.confirmToken);
  });

  it("审计 threadId：AG-UI 显式传入，legacy setSession 清空", async () => {
    const records: AuditRecord[] = [];
    const index = indexOf([{ id: "layer_hide", name: "隐藏图层", params: [], kind: "mutation" }]);
    const bridge: Bridge = {
      port: 0,
      call: () => Promise.resolve({ ok: true, result: {} }),
      close: () => Promise.resolve(),
    };
    const runtime = createToolRuntime(bridge, index, {}, { audit: (r) => records.push(r) });
    runtime.setTurnContext("图层");
    runtime.setSession("ses-agui");
    runtime.setThreadId("thread-9");

    const issued = JSON.parse(
      textOf(await runtime.call({ id: "layer_hide", params: {} })),
    ) as NeedsConfirmPayload;
    expect(records.at(-1)?.decision).toBe("pending");
    expect(records.at(-1)?.threadId).toBe("thread-9");

    await runtime.runConfirmed(
      issued.confirmToken,
      {},
      { actor: "user:thread-9", threadId: "thread-9" },
    );
    expect(records.at(-1)?.decision).toBe("approved");
    expect(records.at(-1)?.threadId).toBe("thread-9");

    const rejectedIssue = JSON.parse(
      textOf(await runtime.call({ id: "layer_hide", params: {} })),
    ) as NeedsConfirmPayload;
    runtime.rejectConfirmed(rejectedIssue.confirmToken, {
      actor: "user:thread-9",
      threadId: "thread-9",
    });
    expect(records.at(-1)?.decision).toBe("rejected");
    expect(records.at(-1)?.threadId).toBe("thread-9");

    // 旧 SSE 每轮先 setSession：不能继承上一轮 AG-UI 的 threadId
    runtime.setSession("ses-legacy");
    await runtime.call({ id: "layer_hide", params: {} });
    expect(records.at(-1)?.decision).toBe("pending");
    expect(records.at(-1)?.threadId).toBeUndefined();
  });

  it("bridge 抛错：返回 INTERNAL 且审计记 failed，不漏记", async () => {
    const records: AuditRecord[] = [];
    const index = indexOf([
      { id: "camera_zoom_in", name: "放大地图", params: [], kind: "readonly" },
    ]);
    const bridge: Bridge = {
      port: 0,
      call: () => Promise.reject(new Error("boom")),
      close: () => Promise.resolve(),
    };
    const runtime = createToolRuntime(bridge, index, {}, { audit: (r) => records.push(r) });
    runtime.setTurnContext("放大");

    const reply = await runtime.call({ id: "camera_zoom_in", params: {} });
    expect(textOf(reply)).toContain("INTERNAL: boom");
    expect(records.at(-1)?.result.ok).toBe(false);
    expect(records.at(-1)?.result.code).toBe("INTERNAL");
    expect(records.at(-1)?.operation).toBe("camera_zoom_in");
  });

  it("限流：同一能力超过配额后 RATE_LIMITED 并留痕", async () => {
    const records: AuditRecord[] = [];
    const index = indexOf([
      { id: "camera_zoom_in", name: "放大地图", params: [], kind: "readonly" },
    ]);
    const bridge: Bridge = {
      port: 0,
      call: () => Promise.resolve({ ok: true, result: {} }),
      close: () => Promise.resolve(),
    };
    const runtime = createToolRuntime(
      bridge,
      index,
      { EXO_RATE_LIMIT_PER_MIN: "2" },
      { audit: (r) => records.push(r) },
    );
    runtime.setTurnContext("放大");

    expect((await runtime.call({ id: "camera_zoom_in", params: {} })).isError).toBeUndefined();
    expect((await runtime.call({ id: "camera_zoom_in", params: {} })).isError).toBeUndefined();
    const limited = await runtime.call({ id: "camera_zoom_in", params: {} });
    expect(textOf(limited)).toContain("RATE_LIMITED");
    expect(records.at(-1)?.decision).toBe("denied");
    expect(records.at(-1)?.result.code).toBe("RATE_LIMITED");
  });
});

describe("readCapabilityIndex fail-closed", () => {
  it("未配置且未显式允许 → ConfigError；显式允许才返回 undefined", () => {
    expect(() => readCapabilityIndex(undefined)).toThrow(ConfigError);
    expect(readCapabilityIndex(undefined, { allowUnindexed: true })).toBeUndefined();
  });

  it("路径不存在 / JSON 损坏 / 无有效条目 → ConfigError，绝不静默跳过", async () => {
    expect(() => readCapabilityIndex(join(tmpdir(), "definitely-nope.json"))).toThrow(
      /读取能力索引失败/,
    );

    const dir = await mkdtemp(join(tmpdir(), "exo-cap-bad-"));
    const broken = join(dir, "broken.json");
    await writeFile(broken, "{ not json", "utf8");
    expect(() => readCapabilityIndex(broken)).toThrow(/读取能力索引失败/);

    const empty = join(dir, "empty.json");
    await writeFile(empty, JSON.stringify({ capabilities: [] }), "utf8");
    expect(() => readCapabilityIndex(empty)).toThrow(/没有可用条目/);
  });
});
