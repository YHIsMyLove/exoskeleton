import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  composeBridge,
  createAggregatorFromClients,
  loadServerCapabilities,
  type McpToolClient,
  parseAggregateConfig,
} from "./aggregate.js";
import type { Bridge } from "./bridge.js";
import { type CapabilityIndex, mergeCapabilityIndex } from "./capability-index.js";
import { ConfigError } from "./config.js";

const tool = (name: string) => ({
  name,
  description: `${name} desc`,
  inputSchema: { type: "object" as const, properties: {} },
});

function fakeClient(
  tools: string[],
  handler: (name: string, args: Record<string, unknown>) => Promise<unknown> = async () => ({
    content: [{ type: "text", text: JSON.stringify({ ok: true }) }],
  }),
): McpToolClient & { close: ReturnType<typeof vi.fn> } {
  return {
    listTools: async () => ({ tools: tools.map(tool) }),
    callTool: async (params) => (await handler(params.name, params.arguments ?? {})) as never,
    close: vi.fn(async () => undefined),
  };
}

describe("parseAggregateConfig", () => {
  it("接受缺省 command / args / env，并校验必填结构", () => {
    expect(parseAggregateConfig({ servers: { tianditu: { command: "node" } } })).toEqual({
      servers: { tianditu: { command: "node" } },
    });
    expect(() => parseAggregateConfig({})).toThrow(ConfigError);
    expect(() => parseAggregateConfig({ servers: {} })).toThrow(/不能为空/);
    expect(() => parseAggregateConfig({ servers: { bad: { args: "x" } } })).toThrow(/args/);
    expect(() => parseAggregateConfig({ servers: { bad: { timeoutMs: 0 } } })).toThrow(/timeoutMs/);
    expect(() => parseAggregateConfig({ servers: { bad: { capabilitiesFile: "" } } })).toThrow(
      /capabilitiesFile/,
    );
    expect(
      parseAggregateConfig({
        servers: { tianditu: { command: "node", capabilitiesFile: "caps.json" } },
      }),
    ).toEqual({
      servers: { tianditu: { command: "node", capabilitiesFile: "caps.json" } },
    });
  });
});

describe("createAggregatorFromClients", () => {
  it("汇总多个 MCP 的工具名，按 id 路由到对应 client，并把 JSON 文本解析成 result", async () => {
    const called: Array<[string, string, Record<string, unknown>]> = [];
    const first = fakeClient(["tdt_poi_search", "tdt_addr_to_geocode"], async (name, args) => {
      called.push(["first", name, args]);
      return { content: [{ type: "text", text: JSON.stringify({ from: "first", args }) }] };
    });
    const second = fakeClient(["other_tool"], async (name, args) => {
      called.push(["second", name, args]);
      return { content: [{ type: "text", text: "plain text" }] };
    });

    const aggregator = await createAggregatorFromClients([
      { name: "tianditu", client: first },
      { name: "extra", client: second },
    ]);
    expect(aggregator.toolNames()).toEqual(["tdt_poi_search", "tdt_addr_to_geocode", "other_tool"]);
    expect(aggregator.servers()).toEqual([
      { name: "tianditu", tools: ["tdt_poi_search", "tdt_addr_to_geocode"] },
      { name: "extra", tools: ["other_tool"] },
    ]);
    expect(aggregator.has("tdt_poi_search")).toBe(true);
    expect(aggregator.has("camera_fly_to")).toBe(false);

    await expect(aggregator.call("tdt_poi_search", { keyword: "x" })).resolves.toMatchObject({
      ok: true,
      result: { from: "first", args: { keyword: "x" } },
    });
    await expect(aggregator.call("other_tool", {})).resolves.toMatchObject({
      ok: true,
      result: "plain text",
    });
    expect(called).toEqual([
      ["first", "tdt_poi_search", { keyword: "x" }],
      ["second", "other_tool", {}],
    ]);

    await aggregator.close();
    expect(first.close).toHaveBeenCalledTimes(1);
    expect(second.close).toHaveBeenCalledTimes(1);
  });

  it("capabilities()：声明元数据优先，缺声明时从 MCP schema 派生参数", async () => {
    const declaredClient: McpToolClient = {
      listTools: async () => ({
        tools: [
          {
            name: "tdt_poi_search",
            description: "schema desc",
            inputSchema: {
              type: "object",
              properties: { keyword: { type: "string" } },
              required: ["keyword"],
            },
          },
        ] as never,
      }),
      callTool: async () => ({ content: [] }),
      close: async () => undefined,
    };
    const derivedClient: McpToolClient = {
      listTools: async () => ({
        tools: [
          {
            name: "other_lookup",
            title: "其他查询",
            description: "按名字查询",
            inputSchema: {
              type: "object",
              properties: { name: { type: "string" }, limit: { type: "number" } },
              required: ["name"],
            },
            annotations: { readOnlyHint: true },
          },
        ] as never,
      }),
      callTool: async () => ({ content: [] }),
      close: async () => undefined,
    };
    const aggregator = await createAggregatorFromClients([
      {
        name: "tianditu",
        client: declaredClient,
        capabilities: [
          {
            id: "tdt_poi_search",
            name: "天地图地名搜索",
            kind: "readonly",
            description: "中文描述",
            whenToUse: "找地名时用",
            params: [{ name: "keyword", required: true, type: "string" }],
          },
        ],
      },
      { name: "other", client: derivedClient },
    ]);
    expect(aggregator.capabilities()).toEqual([
      {
        id: "tdt_poi_search",
        name: "天地图地名搜索",
        kind: "readonly",
        description: "中文描述",
        whenToUse: "找地名时用",
        params: [{ name: "keyword", required: true, type: "string" }],
      },
      {
        id: "other_lookup",
        name: "其他查询",
        description: "按名字查询",
        whenToUse: "按名字查询",
        params: [
          { name: "name", required: true, type: "string" },
          { name: "limit", required: false, type: "number" },
        ],
        kind: "readonly",
      },
    ]);
    await aggregator.close();
  });

  it("MCP 工具返回 isError 或抛异常都折成 ok:false，不伪装成功", async () => {
    const errorClient = fakeClient(["bad_tool"], async () => {
      throw new Error("boom");
    });
    const flagged = fakeClient(["flagged_tool"], async () => ({
      isError: true,
      content: [{ type: "text", text: "参数错误" }],
    }));
    const aggregator = await createAggregatorFromClients([
      { name: "bad", client: errorClient },
      { name: "flagged", client: flagged },
    ]);
    await expect(aggregator.call("bad_tool", {})).resolves.toMatchObject({
      ok: false,
      code: "UPSTREAM_UNREACHABLE",
    });
    await expect(aggregator.call("flagged_tool", {})).resolves.toMatchObject({
      ok: false,
      code: "UPSTREAM_ERROR",
      message: "参数错误",
    });
    await expect(aggregator.call("missing_tool", {})).resolves.toMatchObject({
      ok: false,
      code: "NOT_FOUND",
    });
  });

  it("工具重名拒绝启动并关闭已连接 client", async () => {
    const a = fakeClient(["dup"]);
    const b = fakeClient(["dup"]);
    await expect(
      createAggregatorFromClients([
        { name: "a", client: a },
        { name: "b", client: b },
      ]),
    ).rejects.toThrow(/MCP 工具重名：dup/);
    expect(a.close).toHaveBeenCalledTimes(1);
    expect(b.close).toHaveBeenCalledTimes(1);
  });

  it("超时返回 TIMEOUT，不无限挂起", async () => {
    const slow = fakeClient(["slow_tool"], () => new Promise(() => {}));
    const aggregator = await createAggregatorFromClients([
      { name: "slow", client: slow, timeoutMs: 30 },
    ]);
    const reply = await aggregator.call("slow_tool", {});
    expect(reply).toMatchObject({ ok: false, code: "TIMEOUT" });
  });
});

describe("loadServerCapabilities / mergeCapabilityIndex", () => {
  it("读取 capabilitiesFile 并只保留合法条目；结构不对明确报错", () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-caps-"));
    try {
      const file = join(dir, "caps.json");
      writeFileSync(
        file,
        JSON.stringify({
          capabilities: [
            { id: "tdt_poi_search", name: "地名搜索", kind: "readonly", params: [] },
            { name: "缺 id" },
          ],
        }),
        "utf8",
      );
      expect(loadServerCapabilities(file).map((entry) => entry.id)).toEqual(["tdt_poi_search"]);
      const bad = join(dir, "bad.json");
      writeFileSync(bad, JSON.stringify({ servers: {} }), "utf8");
      expect(() => loadServerCapabilities(bad)).toThrow(ConfigError);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("合并聚合工具条目：追加新 id、同名覆盖、不改原索引", () => {
    const base: CapabilityIndex = {
      ids: ["camera_fly_to", "tdt_poi_search"],
      byId: new Map([
        ["camera_fly_to", { id: "camera_fly_to", name: "相机", params: [] }],
        ["tdt_poi_search", { id: "tdt_poi_search", name: "旧", params: [] }],
      ]),
      aliases: new Map(),
    };
    const merged = mergeCapabilityIndex(base, [
      { id: "tdt_poi_search", name: "天地图地名搜索", kind: "readonly", params: [] },
      { id: "tdt_drive_plan", name: "驾车路线", kind: "readonly", params: [] },
    ]);
    expect(merged?.ids).toEqual(["camera_fly_to", "tdt_poi_search", "tdt_drive_plan"]);
    expect(merged?.byId.get("tdt_poi_search")?.name).toBe("天地图地名搜索");
    expect(base.byId.get("tdt_poi_search")?.name).toBe("旧");
    expect(mergeCapabilityIndex(undefined, [])).toBeUndefined();
    expect(mergeCapabilityIndex(base, [])).toBe(base);
  });
});

describe("composeBridge", () => {
  it("聚合器命中的 id 优先走 MCP，其余回页面桥；close 两者都关", async () => {
    const pageCalls: string[] = [];
    const page: Bridge = {
      port: 8099,
      call: async (name) => {
        pageCalls.push(name);
        return { ok: true, result: { page: name } };
      },
      close: vi.fn(async () => undefined),
    };
    const mcpClient = fakeClient(["tdt_poi_search"], async () => ({
      content: [{ type: "text", text: JSON.stringify({ from: "mcp" }) }],
    }));
    const aggregator = await createAggregatorFromClients([{ name: "tianditu", client: mcpClient }]);
    const combined = composeBridge(page, aggregator);
    expect(combined.port).toBe(8099);
    await expect(combined.call("tdt_poi_search", { keyword: "x" })).resolves.toMatchObject({
      ok: true,
      result: { from: "mcp" },
    });
    await expect(combined.call("camera_fly_to", { target: "1,2" })).resolves.toMatchObject({
      ok: true,
      result: { page: "camera_fly_to" },
    });
    expect(pageCalls).toEqual(["camera_fly_to"]);
    await combined.close();
    expect(page.close).toHaveBeenCalledTimes(1);
    expect(mcpClient.close).toHaveBeenCalledTimes(1);
  });

  it("未配置聚合器时原样返回页面桥", () => {
    const page: Bridge = {
      port: 1,
      call: async () => ({ ok: true }),
      close: async () => undefined,
    };
    expect(composeBridge(page, undefined)).toBe(page);
  });
});
