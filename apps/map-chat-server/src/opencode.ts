import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/**
 * opencode v1.19.3 本体目录（旧 V2 CLI 在 PATH 前面，必须前置）。
 * 跨平台：默认不前置，靠 PATH 里的 opencode；Windows 演示机设
 * `EXO_OPENCODE_BIN_DIR=C:\Program Files\nodejs\node_modules\opencode-ai\bin`。
 */
const OPENCODE_BIN_DIR = process.env.EXO_OPENCODE_BIN_DIR ?? "";
/** 全局 opencode.json 的 V2 permissions 会让 v1.19.3 校验失败，用空 XDG 目录隔离。 */
const XDG_DIR = path.join(ROOT, "apps/map-chat-server/.xdg");
/** 兜底：进程内托管不可用时，仍按老路子起 MCP 子进程，行为与改造前一致。 */
const MCP_ENTRY = process.env.EXO_MCP_ENTRY ?? path.join(ROOT, "packages/capability-mcp/dist/index.js");
/**
 * 进程内托管 MCP：能力执行（bridge）与工具状态（runtime）都搬进本进程，
 * 这样 setTurnContext / runConfirmed 才是同一份状态，不会跨会话串号。
 * 设 `EXO_MCP_INPROC=0` 可退回子进程老路（调试用）。
 */
const INPROC_MCP = process.env.EXO_MCP_INPROC !== "0";
/** S2 产物：capability-core 生成的 wiki。predev/prestart 会先跑 gen 补齐。 */
export const WIKI_DIR = process.env.EXO_WIKI_DIR ?? path.join(ROOT, "apps/map-chat-server/.cap-wiki");
const CAPABILITY_INDEX = path.join(WIKI_DIR, "_capability-index.json");
/** 本轮用户原话的跨进程侧信道：子进程 MCP 读它算白名单（进程内模式用 runtime 内存值）。 */
export const TURN_CONTEXT_FILE = path.join(WIKI_DIR, ".turn-context.txt");
/** 必须与被服务的前端（apps/map 或 apps/cesium-map）里的 WS_URL 一致。 */
const WS_PORT = process.env.EXO_WS_PORT ?? "8099";

/**
 * 模型配置：一律从环境变量读，代码里只留默认值（旧的 local-qwen 本机模型）。
 * 换模型 = 改 systemd 的 EnvironmentFile，不改代码、不重新打包。
 */
const PROVIDER_ID = process.env.EXO_PROVIDER_ID ?? "local-qwen";
const MODEL_ID = process.env.EXO_MODEL ?? "qwen3.5-4b";
const PROVIDER_NAME = process.env.EXO_PROVIDER_NAME ?? PROVIDER_ID;
const BASE_URL = process.env.EXO_BASE_URL ?? "http://127.0.0.1:8090/v1";
const API_KEY = process.env.EXO_API_KEY ?? "none";
const CONTEXT_LIMIT = Number(process.env.EXO_CONTEXT ?? 32768);
const OUTPUT_LIMIT = Number(process.env.EXO_MAX_OUTPUT ?? 2048);
/** qwen/llama.cpp 专属开关；非 reasoning 模型（如 deepseek）设 EXO_DISABLE_THINKING=0 去掉该字段 */
const DISABLE_THINKING = process.env.EXO_DISABLE_THINKING !== "0";
/**
 * deepseek 等模型默认开思考，reasoning_content 会被 opencode 当成正文流进气泡
 * （真机表现为英文计划泄漏）。reasoning_effort="none" 实测可关，且不影响工具调用。
 */
const REASONING_EFFORT = process.env.EXO_REASONING_EFFORT ?? "none";

/** provider / model 两级共用的请求选项：qwen 的 enable_thinking 与 deepseek 的 reasoning_effort 互不冲突 */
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
 */
function buildCatalog(): string {
  const file = process.env.EXO_CAPABILITY_INDEX ?? path.join(WIKI_DIR, "_capability-index.json");
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8")) as {
      capabilities?: Array<{
        id: string;
        name: string;
        kind?: string;
        whenToUse?: string;
        description?: string;
        params?: Array<{ name: string; type: string; required?: boolean }>;
      }>;
    };
    const caps = Array.isArray(raw.capabilities) ? raw.capabilities : [];
    return caps
      .map((cap) => {
        const params = (cap.params ?? [])
          .map((param) => `${param.name}:${param.type}${param.required ? "(必填)" : ""}`)
          .join(", ");
        return `- ${cap.id}｜${cap.name}｜${params || "无参数"}｜${cap.whenToUse ?? cap.description ?? ""}`;
      })
      .join("\n");
  } catch {
    return "";
  }
}

/**
 * 系统提示词外置文件：不参与打包/编译，每次 /api/chat 现读，改完文件即时生效（不用重启/重构建）。
 * 默认 `apps/map-chat-server/system-prompt.md`，可用 `EXO_SYSTEM_PROMPT_FILE` 指到外部路径
 * （例如服务器上的 `/opt/exoskeleton-chat/system-prompt.md`）。文件内 `{{CATALOG}}` 会被当前能力目录替换。
 */
export const SYSTEM_PROMPT_FILE =
  process.env.EXO_SYSTEM_PROMPT_FILE?.trim() || path.join(ROOT, "apps/map-chat-server/system-prompt.md");

export function loadSystemPrompt(): string {
  let template: string;
  try {
    template = fs.readFileSync(SYSTEM_PROMPT_FILE, "utf8");
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`读取系统提示词失败：${SYSTEM_PROMPT_FILE}（${reason}）`);
  }
  if (!template.includes("{{CATALOG}}")) return template;
  return template.replaceAll("{{CATALOG}}", buildCatalog());
}

export type Opencode = {
  client: OpencodeClient;
  url: string;
  close: () => void;
  /** 进程内托管时的工具运行时；子进程模式下为 undefined（确认通道不可用）。 */
  runtime?: ToolRuntime;
};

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

/**
 * 本进程托管 MCP：bridge + runtime + MCP server 三件套同进程，
 * runtime 显式传给 createMcpServer，HTTP 层与工具层共用同一个实例（不串号）。
 */
export async function startMcpHost(): Promise<{
  url: string;
  runtime: ToolRuntime;
  close: () => Promise<void>;
} | null> {
  if (!INPROC_MCP) return null;
  // bridge 以前在子进程里由它自己起，现在搬到这里；env 契约与子进程完全一致
  process.env.EXO_CAPABILITY_INDEX ??= CAPABILITY_INDEX;
  process.env.EXO_WS_PORT ??= WS_PORT;
  process.env.EXO_TURN_CONTEXT_FILE ??= TURN_CONTEXT_FILE;
  const config = loadConfig();
  const index = readCapabilityIndex(config.indexFile, { allowUnindexed: config.allowUnindexed });
  const pageBridge = await startBridge(config.port, config.timeoutMs, {
    index,
    kindTimeouts: config.kindTimeouts,
    maxCallTimeoutMs: config.maxCallTimeoutMs,
  });
  let aggregator: McpAggregator | undefined;
  try {
    aggregator = await createMcpAggregatorFromEnv();
  } catch (error: unknown) {
    await pageBridge.close();
    throw error;
  }
  const bridge = composeBridge(pageBridge, aggregator);
  const runtime = createToolRuntime(bridge, index);
  const { StreamableHTTPServerTransport } = await import(
    "@modelcontextprotocol/sdk/server/streamableHttp.js"
  );
  // 无状态模式：SDK 1.29 的单个 transport 不能复用（initialize/notification 会 500），
  // 官方做法是每个 HTTP 请求一套 server+transport；runtime 仍共享同一个，确认状态不丢。
  const host = http.createServer((req, res) => {
    const server = createMcpServer({ runtime });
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
    close: async () => {
      await new Promise<void>((resolve) => host.close(() => resolve()));
      await bridge.close();
    },
  };
}

/** 起一个进程级共享的 opencode server；配置经 OPENCODE_CONFIG_CONTENT 注入，不改全局文件。 */
export async function startOpencode(): Promise<Opencode> {
  // 顺序要求：MCP 先就绪，opencode 启动时才连得上
  const mcpHost = await startMcpHost();
  if (!mcpHost) {
    // 回落也必须可观测：日志里能看到走的是子进程，而不是静默降级
    process.stderr.write(`[map-chat-server] mcp=subprocess entry=${MCP_ENTRY}\n`);
  }
  fs.mkdirSync(path.join(XDG_DIR, "opencode"), { recursive: true });

  fs.writeFileSync(path.join(XDG_DIR, "opencode", "opencode.json"), "{}");
  if (OPENCODE_BIN_DIR) {
    process.env.PATH = [OPENCODE_BIN_DIR, process.env.PATH ?? ""].join(path.delimiter);
  }
  process.env.XDG_CONFIG_HOME = XDG_DIR;

  const config: Config = {
    model: `${MODEL.providerID}/${MODEL.modelID}`,    small_model: `${MODEL.providerID}/${MODEL.modelID}`,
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
              EXO_TURN_CONTEXT_FILE: TURN_CONTEXT_FILE,
              ...(process.env.EXO_MCP_AGGREGATE_CONFIG
                ? { EXO_MCP_AGGREGATE_CONFIG: process.env.EXO_MCP_AGGREGATE_CONFIG }
                : {}),
              ...(process.env.TIANDITU_API_KEY
                ? { TIANDITU_API_KEY: process.env.TIANDITU_API_KEY }
                : {}),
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

  const { client, server } = await createOpencode({
    port: await freePort(),
    timeout: 30000,
    config,
  });
  return {
    client,
    url: server.url,
    runtime: mcpHost?.runtime,
    close: () => {
      server.close();
      if (mcpHost) void mcpHost.close();
    },
  };
}
