import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { PageReply } from "./bridge.js";
import { ConfigError } from "./config.js";

/**
 * exo-cap 的 MCP 聚合层：把外部/内置的 stdio MCP server 工具并入同一份能力索引，
 * 让模型仍然只看到 `call_capability(id, params)`，由这里按 id 路由到页面桥或对应 MCP server。
 *
 * 配置来自 `EXO_MCP_AGGREGATE_CONFIG` 指向的 JSON：
 *   { "servers": { "tianditu": { "command": "node", "args": ["..."], "env": {...} } } }
 * 未配置时零副作用，完全保持旧的页面桥行为。
 */

export interface AggregateServerConfig {
  /** 缺省用当前 node 可执行文件（生产避免依赖 PATH 里的 node 版本）。 */
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  timeoutMs?: number;
}

export interface AggregateConfig {
  servers: Record<string, AggregateServerConfig>;
}

/** 聚合器只需要的最小 MCP client 面（测试可注入替代实现）。 */
export interface McpToolClient {
  listTools(): Promise<{ tools: Tool[] }>;
  callTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<CallToolResult>;
  close(): Promise<void>;
}

export interface McpAggregator {
  /** id 是否由某个聚合 MCP 提供（是则路由到 MCP，否则回页面桥）。 */
  has(id: string): boolean;
  call(id: string, params: Record<string, unknown>): Promise<PageReply>;
  toolNames(): string[];
  servers(): Array<{ name: string; tools: string[] }>;
  close(): Promise<void>;
}

const DEFAULT_TOOL_TIMEOUT_MS = 20_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** 解析并校验配置对象；纯函数，不读文件。 */
export function parseAggregateConfig(raw: unknown): AggregateConfig {
  if (!isRecord(raw) || !isRecord(raw.servers)) {
    throw new ConfigError("MCP 聚合配置必须是 { servers: { ... } }");
  }
  const servers: Record<string, AggregateServerConfig> = {};
  for (const [name, value] of Object.entries(raw.servers)) {
    if (!isRecord(value)) throw new ConfigError(`MCP 聚合配置 servers.${name} 必须是对象`);
    const command = value.command;
    const args = value.args;
    const env = value.env;
    const cwd = value.cwd;
    const timeoutMs = value.timeoutMs;
    if (command !== undefined && (typeof command !== "string" || command.trim() === "")) {
      throw new ConfigError(`MCP 聚合配置 servers.${name}.command 必须是非空字符串`);
    }
    if (
      args !== undefined &&
      (!Array.isArray(args) || args.some((arg) => typeof arg !== "string"))
    ) {
      throw new ConfigError(`MCP 聚合配置 servers.${name}.args 必须是字符串数组`);
    }
    if (
      env !== undefined &&
      (!isRecord(env) || Object.values(env).some((item) => typeof item !== "string"))
    ) {
      throw new ConfigError(`MCP 聚合配置 servers.${name}.env 必须是字符串键值对象`);
    }
    if (cwd !== undefined && (typeof cwd !== "string" || cwd.trim() === "")) {
      throw new ConfigError(`MCP 聚合配置 servers.${name}.cwd 必须是非空字符串`);
    }
    if (
      timeoutMs !== undefined &&
      !(typeof timeoutMs === "number" && Number.isInteger(timeoutMs) && timeoutMs > 0)
    ) {
      throw new ConfigError(`MCP 聚合配置 servers.${name}.timeoutMs 必须是正整数`);
    }
    servers[name] = {
      ...(typeof command === "string" ? { command } : {}),
      ...(Array.isArray(args) ? { args: args as string[] } : {}),
      ...(isRecord(env) ? { env: env as Record<string, string> } : {}),
      ...(typeof cwd === "string" ? { cwd } : {}),
      ...(typeof timeoutMs === "number" ? { timeoutMs } : {}),
    };
  }
  if (Object.keys(servers).length === 0) {
    throw new ConfigError("MCP 聚合配置 servers 不能为空");
  }
  return { servers };
}

/** 从 env.EXO_MCP_AGGREGATE_CONFIG 读配置；未配置返回 undefined。 */
export function loadAggregateConfig(
  env: NodeJS.ProcessEnv = process.env,
): AggregateConfig | undefined {
  const file = env.EXO_MCP_AGGREGATE_CONFIG?.trim();
  if (!file) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ConfigError(`读取 MCP 聚合配置失败：${file}（${reason}）`);
  }
  return parseAggregateConfig(raw);
}

function responseText(result: CallToolResult): string {
  return (result.content ?? [])
    .map((item) => ("text" in item && typeof item.text === "string" ? item.text : ""))
    .join("\n")
    .trim();
}

/** 组装路由表：同名工具跨 server 重复直接拒绝启动（不猜该调谁）。 */
export async function createAggregatorFromClients(
  entries: Array<{ name: string; client: McpToolClient; timeoutMs?: number }>,
): Promise<McpAggregator> {
  const routes = new Map<string, { server: string; client: McpToolClient; timeoutMs: number }>();
  const servers: Array<{ name: string; tools: string[] }> = [];
  for (const entry of entries) {
    const listed = await entry.client.listTools();
    const names: string[] = [];
    for (const tool of listed.tools ?? []) {
      if (typeof tool?.name !== "string" || tool.name === "") continue;
      const existing = routes.get(tool.name);
      if (existing) {
        await Promise.allSettled(entries.map((item) => item.client.close()));
        throw new ConfigError(
          `MCP 工具重名：${tool.name}（${existing.server} / ${entry.name}），无法自动路由`,
        );
      }
      routes.set(tool.name, {
        server: entry.name,
        client: entry.client,
        timeoutMs: entry.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS,
      });
      names.push(tool.name);
    }
    servers.push({ name: entry.name, tools: names });
  }

  const callWithTimeout = async (
    route: { server: string; client: McpToolClient; timeoutMs: number },
    id: string,
    params: Record<string, unknown>,
  ): Promise<PageReply> => {
    let timer: NodeJS.Timeout | undefined;
    const perform = async (): Promise<PageReply> => {
      try {
        const result = await route.client.callTool({ name: id, arguments: params });
        const text = responseText(result);
        if (result.isError) {
          return {
            ok: false,
            code: "UPSTREAM_ERROR",
            message: text || `MCP ${route.server} 工具返回错误`,
          };
        }
        if (text === "") {
          return { ok: true, result: null, message: `来自 MCP ${route.server} 的 ${id}` };
        }
        try {
          return {
            ok: true,
            result: JSON.parse(text),
            message: `来自 MCP ${route.server} 的 ${id}`,
          };
        } catch {
          return { ok: true, result: text, message: `来自 MCP ${route.server} 的 ${id}` };
        }
      } catch (error: unknown) {
        return {
          ok: false,
          code: "UPSTREAM_UNREACHABLE",
          message: `MCP ${route.server} 调用失败：${error instanceof Error ? error.message : String(error)}`,
        };
      }
    };
    const timeout = new Promise<PageReply>((resolve) => {
      timer = setTimeout(
        () =>
          resolve({
            ok: false,
            code: "TIMEOUT",
            message: `等待 MCP ${route.server} 返回超时（${route.timeoutMs}ms）`,
          }),
        route.timeoutMs,
      );
      timer.unref?.();
    });
    try {
      return await Promise.race([perform(), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  return {
    has: (id) => routes.has(id),
    toolNames: () => [...routes.keys()],
    servers: () => servers.map((server) => ({ ...server, tools: [...server.tools] })),
    call: async (id, params) => {
      const route = routes.get(id);
      if (!route) {
        return { ok: false, code: "NOT_FOUND", message: `MCP 聚合器没有工具：${id}` };
      }
      return callWithTimeout(route, id, params);
    },
    close: async () => {
      await Promise.allSettled(entries.map((entry) => entry.client.close()));
    },
  };
}

/** 按配置启动所有 stdio MCP server 并建路由；未配置返回 undefined。 */
export async function createMcpAggregator(
  config: AggregateConfig | undefined,
): Promise<McpAggregator | undefined> {
  if (!config) return undefined;
  const entries: Array<{ name: string; client: McpToolClient; timeoutMs?: number }> = [];
  for (const [name, server] of Object.entries(config.servers)) {
    const command = server.command ?? process.execPath;
    const resolvedCommand = command === "node" ? process.execPath : command;
    const env = Object.fromEntries(
      Object.entries({ ...process.env, ...(server.env ?? {}) }).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
    const transport = new StdioClientTransport({
      command: resolvedCommand,
      args: server.args ?? [],
      env,
      ...(server.cwd ? { cwd: server.cwd } : {}),
      stderr: "inherit",
    });
    const client = new Client({ name: `exo-cap-${name}`, version: "0.0.0" });
    try {
      await client.connect(transport);
    } catch (error: unknown) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new ConfigError(`启动 MCP 聚合 server 失败：${name}（${reason}）`);
    }
    entries.push({
      name,
      client: client as unknown as McpToolClient,
      ...(server.timeoutMs !== undefined ? { timeoutMs: server.timeoutMs } : {}),
    });
  }
  try {
    // listTools 在构造时全部跑完：server 配置或工具重名错误在启动期就暴露
    const aggregator = await createAggregatorFromClients(entries);
    return aggregator;
  } catch (error: unknown) {
    await Promise.allSettled(entries.map((entry) => entry.client.close()));
    throw error;
  }
}

export async function createMcpAggregatorFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Promise<McpAggregator | undefined> {
  return createMcpAggregator(loadAggregateConfig(env));
}

/** 组合页面桥与聚合 MCP：聚合器有该 id 就优先走 MCP，其余仍走页面桥。 */
export function composeBridge(
  pageBridge: {
    port: number;
    call(name: string, params: Record<string, unknown>): Promise<PageReply>;
    close(): Promise<void>;
    handleUpgrade?: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  },
  aggregator: McpAggregator | undefined,
): {
  port: number;
  call(name: string, params: Record<string, unknown>): Promise<PageReply>;
  close(): Promise<void>;
  handleUpgrade?: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
} {
  if (!aggregator) return pageBridge;
  return {
    port: pageBridge.port,
    call: (name, params) =>
      aggregator.has(name) ? aggregator.call(name, params) : pageBridge.call(name, params),
    close: async () => {
      await Promise.allSettled([aggregator.close(), pageBridge.close()]);
    },
    // 单端口 gateway：/bridge 的 upgrade 仍由原页面桥处理
    ...(pageBridge.handleUpgrade ? { handleUpgrade: pageBridge.handleUpgrade } : {}),
  };
}
