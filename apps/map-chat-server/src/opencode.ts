import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import type { Duplex } from "node:stream";
import { buildPromptCatalog, renderCatalogEntry } from "@exoskeleton/capability-core";
import {
  type AuditSink,
  type CapabilityIndex,
  type CapabilityIndexEntry,
  composeBridge,
  createMcpAggregatorFromEnv,
  createMcpServer,
  createToolRuntime,
  loadConfig,
  type McpAggregator,
  mergeCapabilityIndex,
  readCapabilityIndex,
  startBridge,
  type ToolRuntime,
} from "@exoskeleton/capability-mcp";
import { type Config, createOpencode, type OpencodeClient } from "@opencode-ai/sdk";
import { loadAppConfig } from "./app-config.js";
import { resolvePackageRoot } from "./root.js";

const ROOT = resolvePackageRoot(import.meta.url);

/** 外置配置：exo.config.json + env 覆盖。详见 docs/deployment.md。 */
export const APP = loadAppConfig();
/**
 * opencode v1.19.3 本体目录（旧 V2 CLI 在 PATH 前面，必须前置）。
 * 默认空 = 靠 PATH；离线包/演示机由 exo.config.json 指向包内 runtime。
 */
const OPENCODE_BIN_DIR = APP.opencode.binDir;
/** 全局 opencode.json 的 V2 permissions 会让 v1.19.3 校验失败，用空 XDG 目录隔离。 */
const XDG_DIR = path.join(ROOT, "apps/map-chat-server/.xdg");
/**
 * 数据目录也必须隔离：全局 v2 已把 SQLite 升级成新 schema，v1.19.3 读它会在
 * Project.migrateProjectId 报 `no such column: project_id`，mcp.status 恒 500。
 */
const DATA_DIR = APP.opencode.dataDir || path.join(XDG_DIR, "data");
const CONFIG_DIR = APP.opencode.configDir || XDG_DIR;
/** 兜底：进程内托管不可用时，仍按老路子起 MCP 子进程，行为与改造前一致。 */
const MCP_ENTRY =
  process.env.EXO_MCP_ENTRY ?? path.join(ROOT, "packages/capability-mcp/dist/index.js");
/**
 * 进程内托管 MCP：能力执行（bridge）与工具状态（runtime）都搬进本进程，
 * 这样 setTurnContext / runConfirmed 才是同一份状态，不会跨会话串号。
 * 设 `EXO_MCP_INPROC=0` 可退回子进程老路（调试用）。惰性读取，不在 import 期固化 env。
 */
function inprocMcpEnabled(): boolean {
  return process.env.EXO_MCP_INPROC !== "0";
}
/** S2 产物：capability-core 生成的 wiki。predev/prestart 会先跑 gen 补齐。 */
export const WIKI_DIR =
  process.env.EXO_WIKI_DIR ?? path.join(ROOT, "apps/map-chat-server/.cap-wiki");
export const CAPABILITY_INDEX = path.join(WIKI_DIR, "_capability-index.json");
/** 本轮用户原话的跨进程侧信道：子进程 MCP 读它算白名单（进程内模式用 runtime 内存值）。 */
export const TURN_CONTEXT_FILE = path.join(WIKI_DIR, ".turn-context.txt");
/** 必须与被服务的前端（apps/demo）里的 WS_URL 一致。 */
const WS_PORT = process.env.EXO_WS_PORT ?? "8099";

/**
 * 模型配置：一律从环境变量读，按自己的 OpenAI 兼容服务填写 .env.local。
 * 每次调用时现读 env（不在 import 期固化），避免 import 产生副作用或被加载顺序影响。
 */
export type ModelConfig = { readonly providerID: string; readonly modelID: string };

export function readModel(): ModelConfig {
  return {
    providerID: process.env.EXO_PROVIDER_ID ?? "openai",
    modelID: process.env.EXO_MODEL ?? "your-model",
  };
}

/** 密钥只从环境变量读，缺省为空，绝不硬编码；缺密钥时 warn（启动装配模型配置时调用一次）。 */
function readApiKey(): string {
  const key = process.env.EXO_API_KEY ?? "";
  if (!key) {
    console.warn(
      "[opencode] 警告：EXO_API_KEY 未设置，模型请求将鉴权失败；请配置 .env.local 或环境变量。",
    );
  }
  return key;
}

/**
 * 能力目录直接写进系统提示（不再让模型 read 文件）。
 *
 * 真机经验：opencode 的 read 工具在非工作目录的 wiki 路径上
 * 会一直 running 不返回，整轮卡死。deepseek 64k 上下文完全放得下 35 条目录，
 * 把「读 wiki → 找 id → 调工具」压成「看目录 → 直接调」，少 4~5 次工具往返。
 *
 * 2026-12-12：≤80 条全量平铺；>80 条按本轮用户原话做 top-k 召回再注入，
 * 避免 200+ 能力把 system prompt 撑爆（检索逻辑复用 capability-core/search.ts）。
 */
/** 进程内聚合 MCP 工具的能力条目；startMcpHost 启动聚合器后写入，供 prompt 目录一并展示。 */
let aggregatedCapabilities: CapabilityIndexEntry[] = [];

function entriesWithAggregated(index: CapabilityIndex): CapabilityIndexEntry[] {
  if (aggregatedCapabilities.length === 0) return [...index.byId.values()];
  const byId = new Map(index.byId);
  for (const entry of aggregatedCapabilities) byId.set(entry.id, entry);
  return [...byId.values()];
}

function promptCatalog(
  query: string,
  file = process.env.EXO_CAPABILITY_INDEX ?? CAPABILITY_INDEX,
): { mode: "flat" | "top-k"; text: string } {
  try {
    const index = readCapabilityIndex(file, { allowUnindexed: true });
    if (!index) return { mode: "flat", text: "" };
    const catalog = buildPromptCatalog(entriesWithAggregated(index), query);
    return { mode: catalog.mode, text: catalog.text };
  } catch (error: unknown) {
    process.stderr.write(
      `[map-chat-server] 能力目录读取失败：${error instanceof Error ? error.message : String(error)}\n`,
    );
    return { mode: "flat", text: "" };
  }
}

/** check-capabilities 用的全量目录文本（flat，不注入 query）。 */
export function buildCatalog(file = process.env.EXO_CAPABILITY_INDEX ?? CAPABILITY_INDEX): string {
  try {
    const index = readCapabilityIndex(file, { allowUnindexed: true });
    if (!index) return "";
    return entriesWithAggregated(index).map(renderCatalogEntry).join("\n");
  } catch {
    return "";
  }
}

/**
 * 系统提示词外置文件：不参与打包/编译，每次 /api/chat 现读，改完文件即时生效（不用重启/重构建）。
 * 默认 `apps/map-chat-server/system-prompt.md`，可用 `EXO_SYSTEM_PROMPT_FILE` 指到外部路径
 * （例如 `/opt/exoskeleton-chat/system-prompt.md`）。文件内 `{{CATALOG}}` 会被当前能力目录替换：
 * ≤80 条全量平铺，>80 条按本轮用户原话 top-k 召回（promptCatalog）。
 */
export const SYSTEM_PROMPT_FILE =
  process.env.EXO_SYSTEM_PROMPT_FILE?.trim() ||
  path.join(ROOT, "apps/map-chat-server/system-prompt.md");

export function loadSystemPrompt(query = ""): string {
  let template: string;
  try {
    template = fs.readFileSync(SYSTEM_PROMPT_FILE, "utf8");
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`读取系统提示词失败：${SYSTEM_PROMPT_FILE}（${reason}）`);
  }
  if (!template.includes("{{CATALOG}}")) return template;
  return template.replaceAll("{{CATALOG}}", promptCatalog(query).text);
}

/** 兼容旧调用方：每轮对话请传用户原话（≤80 全量、>80 top-k 召回）。 */
export function buildSystemPrompt(query = ""): string {
  return loadSystemPrompt(query);
}

export type Opencode = {
  client: OpencodeClient;
  url: string;
  close: () => void;
  /** 进程内托管时的工具运行时；子进程模式下为 undefined（确认通道不可用）。 */
  runtime?: ToolRuntime;
  /** 单端口 gateway 模式下：把 /bridge 的 upgrade 交给它；旧模式为 undefined。 */
  handleUpgrade?: (req: http.IncomingMessage, socket: Duplex, head: Buffer) => void;
};

/** 数字段版本比较（忽略 v 前缀与预发布后缀）；a<b 返回 -1。 */
export function compareVersion(a: string, b: string): number {
  const parse = (value: string): number[] =>
    value
      .trim()
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((part) => Number(part) || 0);
  const left = parse(a);
  const right = parse(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return diff < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * 宿主预装 opencode 的版本闸门（不自动下载）：低于 EXO_OPENCODE_MIN_VERSION 拒绝启动。
 * shortcut: 只校验数字版本，不探测 API 协议；v1/v2 适配由 agent-server adapter 负责。
 */
/**
 * binDir 下的可执行文件名：Windows 上 Node spawn 不认无扩展名脚本，
 * npm 装的 opencode 目录里同时有 opencode / opencode.exe，必须显式取 .exe。
 */
export function opencodeCommand(binDir: string): string {
  if (!binDir) return "opencode";
  if (process.platform === "win32") {
    const exe = path.join(binDir, "opencode.exe");
    if (fs.existsSync(exe)) return exe;
  }
  return path.join(binDir, "opencode");
}

export function assertOpencodeVersion(
  env: NodeJS.ProcessEnv = process.env,
  binDir = OPENCODE_BIN_DIR,
): void {
  const min = env.EXO_OPENCODE_MIN_VERSION ?? "1.19.3";
  const cmd = opencodeCommand(binDir);
  const result = spawnSync(cmd, ["--version"], { encoding: "utf8" });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  const version = /(\d+\.\d+\.\d+)/.exec(output)?.[1];
  if (result.error || !version) {
    throw new Error(
      `找不到可用的 opencode（${cmd} --version 失败）。请预装 opencode ≥ ${min}，` +
        "或用 exo.config.json 的 opencode.binDir / EXO_OPENCODE_BIN_DIR 指定目录。",
    );
  }
  if (compareVersion(version, min) < 0) {
    throw new Error(`opencode ${version} 低于最低要求 ${min}，请升级后再启动。`);
  }
  // SDK 锁 @opencode-ai/sdk 1.3.2：它只解析 1.x 的 server 启动日志（"opencode server listening"），
  // v2 改成了 "server listening" + password 鉴权，继续启动只会 30s 超时。fail-fast 给出明确提示。
  if (compareVersion(version, "2.0.0") >= 0) {
    throw new Error(
      `opencode ${version} 与当前 @opencode-ai/sdk 1.3.2 不兼容（需要 1.x）。` +
        "请安装 opencode-ai@1.19.x，并用 opencode.binDir / EXO_OPENCODE_BIN_DIR 指向它。",
    );
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

const MCP_HOST = "127.0.0.1";

export type McpHost = {
  url: string;
  runtime: ToolRuntime;
  close: () => Promise<void>;
  handleUpgrade?: (req: http.IncomingMessage, socket: Duplex, head: Buffer) => void;
};

/**
 * 本进程托管 MCP：bridge + runtime + MCP server 三件套同进程，
 * runtime 显式传给 createMcpServer，HTTP 层与工具层共用同一个实例（不串号）。
 */
export async function startMcpHost(
  options: { server?: http.Server; audit?: AuditSink } = {},
): Promise<McpHost | null> {
  if (!inprocMcpEnabled()) return null;
  // bridge 以前在子进程里由它自己起，现在搬到这里；env 契约与子进程完全一致
  process.env.EXO_CAPABILITY_INDEX ??= CAPABILITY_INDEX;
  process.env.EXO_WS_PORT ??= WS_PORT;
  // WS 与 HTTP 同一监听地址：对外监听时 capability-mcp 会强制要求令牌（fail-closed）
  process.env.EXO_WS_HOST ??= APP.host;
  process.env.EXO_TURN_CONTEXT_FILE ??= TURN_CONTEXT_FILE;
  const config = loadConfig();
  const baseIndex = readCapabilityIndex(config.indexFile, {
    allowUnindexed: config.allowUnindexed,
  });
  const pageBridge = await startBridge(config.port, config.timeoutMs, {
    index: baseIndex,
    kindTimeouts: config.kindTimeouts,
    maxCallTimeoutMs: config.maxCallTimeoutMs,
    host: config.host,
    token: config.token,
    requireToken: config.requireToken,
    allowedOrigins: config.allowedOrigins,
    // gateway 提供 http.Server 时，/bridge 与 HTTP 共用同一个监听端口
    noServer: options.server !== undefined,
  });
  let aggregator: McpAggregator | undefined;
  try {
    aggregator = await createMcpAggregatorFromEnv();
  } catch (error: unknown) {
    aggregatedCapabilities = [];
    await pageBridge.close();
    throw error;
  }
  // 聚合 MCP 工具并入本次运行的索引：既能被 call_capability 查到/校验参数，也进 prompt 目录
  aggregatedCapabilities = aggregator?.capabilities() ?? [];
  const index = mergeCapabilityIndex(baseIndex, aggregatedCapabilities);
  const bridge = composeBridge(pageBridge, aggregator);
  const runtime = createToolRuntime(
    bridge,
    index,
    process.env,
    options.audit === undefined ? {} : { audit: options.audit },
  );
  const { StreamableHTTPServerTransport } = await import(
    "@modelcontextprotocol/sdk/server/streamableHttp.js"
  );
  // 无状态模式：SDK 1.29 的单个 transport 不能复用（initialize/notification 会 500），
  // 官方做法是每个 HTTP 请求一套 server+transport；runtime 仍共享同一个，确认状态不丢。
  const host = http.createServer((req, res) => {
    // 进程内 MCP 只绑 127.0.0.1 临时端口，属于宿主内部调用链；显式开启 call_capability。
    // 对外的 stdio MCP（packages/capability-mcp/dist/index.js）默认不暴露任何工具。
    const server = createMcpServer({ runtime, exposeCallCapability: true });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.on("close", () => {
      void transport.close();
      void server.close();
    });
    void server
      .connect(transport)
      .then(() => transport.handleRequest(req, res))
      .catch((error: unknown) => {
        process.stderr.write(`[map-chat-server] mcp request 失败：${String(error)}\n`);
        if (!res.headersSent) res.writeHead(500).end();
      });
  });
  await new Promise<void>((resolve, reject) => {
    host.once("error", reject);
    host.listen(0, MCP_HOST, resolve);
  });
  const port = (host.address() as net.AddressInfo).port;
  const bridgeWhere =
    options.server !== undefined ? "bridge=/bridge（同端口）" : `ws=${MCP_HOST}:${bridge.port}`;
  process.stderr.write(
    `[map-chat-server] mcp=${MCP_HOST}:${port} ${bridgeWhere} mcp_tools=${aggregator ? aggregator.toolNames().length : 0}\n`,
  );
  return {
    url: `http://${MCP_HOST}:${port}/mcp`,
    runtime,
    ...(bridge.handleUpgrade ? { handleUpgrade: bridge.handleUpgrade } : {}),
    close: async () => {
      await new Promise<void>((resolve) => host.close(() => resolve()));
      await bridge.close();
    },
  };
}

/** 起一个进程级共享的 opencode server；配置经 OPENCODE_CONFIG_CONTENT 注入，不改全局文件。 */
export async function startOpencode(
  options: { server?: http.Server; mcpHost?: McpHost | null } = {},
): Promise<Opencode> {
  // 版本闸门在起子进程前：不满足直接拒绝启动，避免半启动后反复重试
  assertOpencodeVersion();
  // 顺序要求：MCP 先就绪，opencode 启动时才连得上。
  // gateway 可以先起 MCP host 拿 /bridge，再单独承担 opencode 启动失败（桥不依赖模型进程）。
  // 外部传入 mcpHost（gateway）时生命周期归调用方：opencode 启动失败或关闭都不能连带关掉 /bridge。
  const ownMcpHost = options.mcpHost === undefined;
  const mcpHost = options.mcpHost !== undefined ? options.mcpHost : await startMcpHost(options);
  if (!mcpHost) {
    // 回落也必须可观测：日志里能看到走的是子进程，而不是静默降级
    process.stderr.write(`[map-chat-server] mcp=subprocess entry=${MCP_ENTRY}\n`);
  }
  fs.mkdirSync(path.join(CONFIG_DIR, "opencode"), { recursive: true });
  fs.mkdirSync(DATA_DIR, { recursive: true });

  fs.writeFileSync(path.join(CONFIG_DIR, "opencode", "opencode.json"), "{}");
  if (OPENCODE_BIN_DIR) {
    process.env.PATH = [OPENCODE_BIN_DIR, process.env.PATH ?? ""].join(path.delimiter);
  }
  process.env.XDG_CONFIG_HOME = CONFIG_DIR;
  process.env.XDG_DATA_HOME = DATA_DIR;

  const MODEL = readModel();
  const PROVIDER_NAME = process.env.EXO_PROVIDER_NAME ?? MODEL.providerID;
  const BASE_URL = process.env.EXO_BASE_URL ?? "http://127.0.0.1:9000/v1";
  const API_KEY = readApiKey();
  const CONTEXT_LIMIT = Number(process.env.EXO_CONTEXT ?? 32768);
  const OUTPUT_LIMIT = Number(process.env.EXO_MAX_OUTPUT ?? 2048);
  /**
   * 关思考默认走 reasoning_effort（OpenAI 兼容服务常用；留空则不发送）。
   * EXO_DISABLE_THINKING=1 时才发 qwen 风格的 chat_template_kwargs.enable_thinking。
   */
  const DISABLE_THINKING = process.env.EXO_DISABLE_THINKING === "1";
  const REASONING_EFFORT = process.env.EXO_REASONING_EFFORT ?? "none";
  /** provider / model 两级共用的请求选项：按需带 reasoning_effort / enable_thinking */
  const REQUEST_OPTIONS = {
    ...(DISABLE_THINKING ? { chat_template_kwargs: { enable_thinking: false } } : {}),
    ...(REASONING_EFFORT ? { reasoning_effort: REASONING_EFFORT } : {}),
  };

  const config: Config = {
    model: `${MODEL.providerID}/${MODEL.modelID}`,
    small_model: `${MODEL.providerID}/${MODEL.modelID}`,
    enabled_providers: [MODEL.providerID],
    // 关闭 git 快照：演示仓库无需每步快照，且并发/频繁工具调用时 git index.lock 会互相冲突
    snapshot: false,
    provider: {
      [MODEL.providerID]: {
        name: PROVIDER_NAME,
        npm: "@ai-sdk/openai-compatible",
        options: {
          baseURL: BASE_URL,
          apiKey: API_KEY,
          ...REQUEST_OPTIONS,
        },
        models: {
          [MODEL.modelID]: {
            name: MODEL.modelID,
            options: REQUEST_OPTIONS,
            limit: { context: CONTEXT_LIMIT, output: OUTPUT_LIMIT },
            cost: { input: 0, output: 0 },
          },
        },
      },
    },
    mcp: {
      "exo-cap": mcpHost
        ? { type: "remote", url: mcpHost.url, enabled: true }
        : {
            type: "local",
            command: [process.execPath, MCP_ENTRY],
            environment: {
              EXO_CAPABILITY_INDEX: CAPABILITY_INDEX,
              EXO_WS_PORT: WS_PORT,
              EXO_WS_HOST: APP.host,
              ...(process.env.EXO_WS_ORIGINS ? { EXO_WS_ORIGINS: process.env.EXO_WS_ORIGINS } : {}),
              // 对外监听时 WS 也要令牌：沿用后端同一套密钥来源，只经 env 传递
              ...(process.env.EXO_SERVER_API_KEY
                ? { EXO_SERVER_API_KEY: process.env.EXO_SERVER_API_KEY }
                : {}),
              ...(process.env.EXO_API_KEY ? { EXO_API_KEY: process.env.EXO_API_KEY } : {}),
              EXO_TURN_CONTEXT_FILE: TURN_CONTEXT_FILE,
              // 审计/限流是运维旋钮：子进程模式也要与主进程用同一套配置
              ...(process.env.EXO_AUDIT_LOG ? { EXO_AUDIT_LOG: process.env.EXO_AUDIT_LOG } : {}),
              ...(process.env.EXO_RATE_LIMIT_PER_MINUTE
                ? { EXO_RATE_LIMIT_PER_MINUTE: process.env.EXO_RATE_LIMIT_PER_MINUTE }
                : {}),
              ...(process.env.EXO_RATE_LIMIT_PER_MIN
                ? { EXO_RATE_LIMIT_PER_MIN: process.env.EXO_RATE_LIMIT_PER_MIN }
                : {}),
              // 聚合外部 MCP：天地图等工具经同一份能力索引路由
              ...(process.env.EXO_MCP_AGGREGATE_CONFIG
                ? { EXO_MCP_AGGREGATE_CONFIG: process.env.EXO_MCP_AGGREGATE_CONFIG }
                : {}),
              ...(process.env.TIANDITU_API_KEY
                ? { TIANDITU_API_KEY: process.env.TIANDITU_API_KEY }
                : {}),
              // 这个子进程由宿主自己拉起、stdio 只连宿主，仍属内部调用链；外部独立启动默认不暴露。
              EXO_EXPOSE_CALL_CAPABILITY: "1",
            },
            enabled: true,
          },
    },
    tools: {
      write: false,
      edit: false,
      patch: false,
      bash: false,
      webfetch: false,
      glob: false,
      grep: false,
      lsp: false,
      todowrite: false,
      todoread: false,
      batch: false,
      // 能力目录已进系统提示；禁读文件，避免 read 工具在 wiki 目录上挂死（2026-11-26 实测）
      read: false,
    },
  };

  try {
    const { client, server } = await createOpencode({
      port: await freePort(),
      timeout: 30000,
      config,
    });
    return {
      client,
      url: server.url,
      runtime: mcpHost?.runtime,
      ...(mcpHost?.handleUpgrade ? { handleUpgrade: mcpHost.handleUpgrade } : {}),
      close: () => {
        server.close();
        if (ownMcpHost && mcpHost) void mcpHost.close();
      },
    };
  } catch (error) {
    // 自建的 bridge + MCP host 必须回收（否则占着 loopback 端口与索引）；
    // 外部传入的 mcpHost 由调用方决定去留（gateway 在 opencode 失败时仍需 /bridge）。
    if (ownMcpHost && mcpHost) await mcpHost.close();
    throw error;
  }
}
