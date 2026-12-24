import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import type { Duplex } from "node:stream";
import { buildPromptCatalog, renderCatalogEntry } from "@exoskeleton/capability-core";
import {
  type AuditSink,
  composeBridge,
  createMcpAggregatorFromEnv,
  createMcpServer,
  createToolRuntime,
  loadConfig,
  readCapabilityIndex,
  startBridge,
  type McpAggregator,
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
 * 设 `EXO_MCP_INPROC=0` 可退回子进程老路（调试用）。
 */
const INPROC_MCP = process.env.EXO_MCP_INPROC !== "0";
/** S2 产物：capability-core 生成的 wiki。predev/prestart 会先跑 gen 补齐。 */
export const WIKI_DIR =
  process.env.EXO_WIKI_DIR ?? path.join(ROOT, "apps/map-chat-server/.cap-wiki");
export const CAPABILITY_INDEX = path.join(WIKI_DIR, "_capability-index.json");
/** 本轮用户原话的跨进程侧信道：子进程 MCP 读它算白名单（进程内模式用 runtime 内存值）。 */
export const TURN_CONTEXT_FILE = path.join(WIKI_DIR, ".turn-context.txt");
/** 必须与被服务的前端（apps/map 或 apps/cesium-map）里的 WS_URL 一致。 */
const WS_PORT = process.env.EXO_WS_PORT ?? "8099";

/**
 * 模型配置：一律从环境变量读，代码里只留默认值（旧的 local-qwen 本机模型）。
 * 换模型 = 改 systemd 的 EnvironmentFile，不改代码、不重新打包。
 */
// CONFIG：默认接 127.0.0.1:9000 的 openai（your-model），不再用本机 qwen/opencode。
// 一律从环境变量读，代码里只留默认值；换模型改 systemd EnvironmentFile，不改代码。
const PROVIDER_ID = process.env.EXO_PROVIDER_ID ?? "openai";
const MODEL_ID = process.env.EXO_MODEL ?? "your-model";
const PROVIDER_NAME = process.env.EXO_PROVIDER_NAME ?? PROVIDER_ID;
const BASE_URL = process.env.EXO_BASE_URL ?? "http://127.0.0.1:9000/v1";
// CONFIG：密钥只从环境变量读，缺省为空，绝不硬编码；缺密钥时启动 warn（下方）。
const API_KEY = process.env.EXO_API_KEY ?? "";
if (!API_KEY) {
  console.warn(
    "[opencode] 警告：EXO_API_KEY 未设置，openai 请求将鉴权失败；请用 EnvironmentFile 注入。",
  );
}
const CONTEXT_LIMIT = Number(process.env.EXO_CONTEXT ?? 32768);
const OUTPUT_LIMIT = Number(process.env.EXO_MAX_OUTPUT ?? 2048);
/**
 * CONFIG：关思考统一走 openai 的 reasoning_effort='none'（实测唯一有效）。
 * EXO_DISABLE_THINKING 默认 0：不再发 qwen 的 chat_template_kwargs.enable_thinking（openai 无效）。
 */
const DISABLE_THINKING = process.env.EXO_DISABLE_THINKING === "1"; // 仅显式 1 才发 enable_thinking（兼容旧机）
const REASONING_EFFORT = process.env.EXO_REASONING_EFFORT ?? "none";

/** provider / model 两级共用的请求选项：openai 用 reasoning_effort 关思考，不发 enable_thinking/thinking */
const REQUEST_OPTIONS = {
  ...(DISABLE_THINKING ? { chat_template_kwargs: { enable_thinking: false } } : {}),
  ...(REASONING_EFFORT ? { reasoning_effort: REASONING_EFFORT } : {}),
};

export const MODEL = { providerID: PROVIDER_ID, modelID: MODEL_ID } as const;

/**
 * 能力目录直接写进系统提示（不再让模型 read 文件）。
 *
 * 2026-11-26 真机：opencode 的 read 工具在非工作目录 /opt/exoskeleton-chat/wiki 上
 * 会一直 running 不返回，整轮卡死。deepseek 64k 上下文完全放得下 35 条目录，
 * 把「读 wiki → 找 id → 调工具」压成「看目录 → 直接调」，少 4~5 次工具往返。
 *
 * 2026-12-12：≤80 条全量平铺；>80 条按本轮用户原话做 top-k 召回再注入，
 * 避免 200+ 能力把 system prompt 撑爆（检索逻辑复用 capability-core/search.ts）。
 */
function promptCatalog(
  query: string,
  file = process.env.EXO_CAPABILITY_INDEX ?? CAPABILITY_INDEX,
): { mode: "flat" | "top-k"; text: string } {
  try {
    const index = readCapabilityIndex(file, { allowUnindexed: true });
    if (!index) return { mode: "flat", text: "" };
    const catalog = buildPromptCatalog([...index.byId.values()], query);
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
    return [...index.byId.values()].map(renderCatalogEntry).join("\n");
  } catch {
    return "";
  }
}

/**
 * 系统提示词外置文件：不参与打包/编译，每次 /api/chat 现读，改完文件即时生效（不用重启/重构建）。
 * 默认 `apps/map-chat-server/system-prompt.md`，可用 `EXO_SYSTEM_PROMPT_FILE` 指到外部路径
 * （例如服务器上的 `/opt/exoskeleton-chat/system-prompt.md`）。文件内 `{{CATALOG}}` 会被当前能力目录替换：
 * ≤80 条全量平铺，>80 条按本轮用户原话 top-k 召回（promptCatalog）。
 */
export const SYSTEM_PROMPT_FILE =
  process.env.EXO_SYSTEM_PROMPT_FILE?.trim() || path.join(ROOT, "apps/map-chat-server/system-prompt.md");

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

/** 兼容旧调用方：模块加载时构建一次（空 query）；每轮对话请用 buildSystemPrompt(message)。 */
export const SYSTEM_PROMPT = buildSystemPrompt();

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
  if (!INPROC_MCP) return null;
  // bridge 以前在子进程里由它自己起，现在搬到这里；env 契约与子进程完全一致
  process.env.EXO_CAPABILITY_INDEX ??= CAPABILITY_INDEX;
  process.env.EXO_WS_PORT ??= WS_PORT;
  // WS 与 HTTP 同一监听地址：对外监听时 capability-mcp 会强制要求令牌（fail-closed）
  process.env.EXO_WS_HOST ??= APP.host;
  process.env.EXO_TURN_CONTEXT_FILE ??= TURN_CONTEXT_FILE;
  const config = loadConfig();
  const index = readCapabilityIndex(config.indexFile, { allowUnindexed: config.allowUnindexed });
  const pageBridge = await startBridge(config.port, config.timeoutMs, {
    index,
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
    await pageBridge.close();
    throw error;
  }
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
  process.stderr.write(
    `[map-chat-server] mcp=${MCP_HOST}:${port} ws=${bridge.port} mcp_tools=${aggregator ? aggregator.toolNames().length : 0}\n`,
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

  const config: Config = {
    model: `${MODEL.providerID}/${MODEL.modelID}`,
    small_model: `${MODEL.providerID}/${MODEL.modelID}`,
    enabled_providers: [MODEL.providerID],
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
        if (mcpHost) void mcpHost.close();
      },
    };
  } catch (error) {
    // opencode 起不来时，已建好的 bridge + MCP host 必须回收（否则占着 loopback 端口与索引）
    if (mcpHost) await mcpHost.close();
    throw error;
  }
}
