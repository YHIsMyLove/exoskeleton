import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** 仓库根（源码运行时）或离线包根（dist 运行时，层级相同）。 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

export type ModelConfig = {
  providerId: string;
  modelId: string;
  /** opencode 里显示的名字，随便写，不影响请求。 */
  displayName: string;
  baseURL: string;
  apiKey: string;
  enableThinking: boolean;
  contextLimit: number;
  outputLimit: number;
};

export type AppConfig = {
  /** 后端监听端口（默认 4098）。 */
  serverPort: number;
  /** 后端监听地址；局域网访问改 0.0.0.0（无鉴权）。 */
  host: string;
  corsOrigins: string[];
  /** 能力桥 WS 端口，必须与前端 config.js 的 mapWsUrl 一致。 */
  wsPort: number;
  mapPort: number;
  chatPort: number;
  /** 能力清单（真源）：capabilities.json → 生成 wiki 供模型读。 */
  specFile: string;
  /** 生成的 wiki 目录（运行时写入，已 gitignore）。 */
  wikiDir: string;
  opencode: {
    /** v1.19.3 本体目录（含 opencode.exe）；空 = 靠 PATH。 */
    binDir: string;
    /** XDG_DATA_HOME；空 = 用包内 .xdg/data（必须隔离，v2 会改坏共享库）。 */
    dataDir: string;
    /** XDG_CONFIG_HOME；空 = 用包内 .xdg。 */
    configDir: string;
    model: ModelConfig;
    /** 提示词正文；空 = 用内置模板。支持 {{WIKI_DIR}} 占位。 */
    systemPrompt: string;
    /** 提示词文件（相对路径按包根解析）；非空时优先于 systemPrompt。 */
    systemPromptFile: string;
  };
  /** 实际生效的配置文件路径，健康检查与日志里可见。 */
  configFile: string;
};

export const DEFAULT_SYSTEM_PROMPT = [
  "你是地图操作助手。回答必须极短（两句话内），禁止长篇推理。",
  "能力 wiki 在 {{WIKI_DIR}}。读序固定：先 read {{WIKI_DIR}}/SKILL.md，",
  "再 read {{WIKI_DIR}}/index.md 找域，然后 read {{WIKI_DIR}}/domains/<domain>.md 找能力，",
  "最后 read {{WIKI_DIR}}/apis/<id>.md 拿参数。拿到参数后立刻调用 call_capability(id, params)。",
  '工具名就叫 call_capability，参数是 {"id":"<能力 id>","params":{...}}，',
  "id 只能取自 apis/ 目录里的文件名，不要凭记忆猜。",
  "地图在另一个页面，你看不到画面；调用返回 ok 就照回执用一句话说明做了什么。",
  "没有任何能力匹配时只输出 NO_MATCH，不要编造 id，不要调用工具。",
].join("");

const DEFAULTS = {
  serverPort: 4098,
  host: "127.0.0.1",
  corsOrigins: [
    "http://localhost:5176",
    "http://127.0.0.1:5176",
    "http://localhost:5177",
    "http://127.0.0.1:5177",
  ],
  wsPort: 8099,
  mapPort: 5175,
  chatPort: 5176,
  specFile: "apps/map/capabilities.json",
  wikiDir: "apps/map-chat-server/.cap-wiki",
  opencode: {
    binDir: "",
    dataDir: "",
    configDir: "",
    model: {
      providerId: "local-qwen",
      modelId: "qwen3.5-4b",
      displayName: "local-qwen",
      baseURL: "http://127.0.0.1:8090/v1",
      apiKey: "none",
      enableThinking: false,
      contextLimit: 32768,
      outputLimit: 2048,
    },
    systemPrompt: "",
    systemPromptFile: "",
  },
};

type RawConfig = {
  server?: { port?: unknown; host?: unknown; corsOrigins?: unknown };
  frontend?: { mapPort?: unknown; chatPort?: unknown };
  ws?: { port?: unknown };
  capabilities?: { specFile?: unknown; wikiDir?: unknown };
  opencode?: {
    binDir?: unknown;
    dataDir?: unknown;
    configDir?: unknown;
    model?: Record<string, unknown>;
    systemPrompt?: unknown;
    systemPromptFile?: unknown;
  };
};

function num(value: unknown, fallback: number): number {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : fallback;
}

function str(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

/** 读配置文件（env > exo.config.json > 内置默认）；文件不存在不报错，全用默认值。 */
export function loadAppConfig(): AppConfig {
  const configFile = process.env.EXO_CONFIG_FILE?.trim() || path.join(ROOT, "exo.config.json");
  let raw: RawConfig = {};
  if (fs.existsSync(configFile)) {
    raw = JSON.parse(fs.readFileSync(configFile, "utf8")) as RawConfig;
  }

  const corsOrigins = Array.isArray(raw.server?.corsOrigins)
    ? raw.server.corsOrigins.filter((item): item is string => typeof item === "string")
    : DEFAULTS.corsOrigins;

  const model = raw.opencode?.model ?? {};

  return {
    serverPort: num(process.env.EXO_SERVER_PORT ?? raw.server?.port, DEFAULTS.serverPort),
    host: str(process.env.EXO_HOST ?? raw.server?.host, DEFAULTS.host),
    corsOrigins: process.env.EXO_CORS_ORIGINS
      ? process.env.EXO_CORS_ORIGINS.split(",")
      : corsOrigins,
    wsPort: num(process.env.EXO_WS_PORT ?? raw.ws?.port, DEFAULTS.wsPort),
    mapPort: num(raw.frontend?.mapPort, DEFAULTS.mapPort),
    chatPort: num(raw.frontend?.chatPort, DEFAULTS.chatPort),
    specFile: resolveFromRoot(
      str(process.env.EXO_SPEC ?? raw.capabilities?.specFile, DEFAULTS.specFile),
    ),
    wikiDir: resolveFromRoot(
      str(process.env.EXO_WIKI_DIR ?? raw.capabilities?.wikiDir, DEFAULTS.wikiDir),
    ),
    opencode: {
      binDir: resolveFromRoot(
        str(process.env.EXO_OPENCODE_BIN_DIR ?? raw.opencode?.binDir, DEFAULTS.opencode.binDir),
      ),
      dataDir: resolveFromRoot(
        str(process.env.EXO_DATA_DIR ?? raw.opencode?.dataDir, DEFAULTS.opencode.dataDir),
      ),
      configDir: resolveFromRoot(
        str(process.env.EXO_CONFIG_DIR ?? raw.opencode?.configDir, DEFAULTS.opencode.configDir),
      ),
      model: {
        providerId: str(model.providerId, DEFAULTS.opencode.model.providerId),
        modelId: str(model.modelId, DEFAULTS.opencode.model.modelId),
        displayName: str(model.displayName, DEFAULTS.opencode.model.displayName),
        baseURL: str(model.baseURL, DEFAULTS.opencode.model.baseURL),
        apiKey: str(process.env.EXO_MODEL_API_KEY ?? model.apiKey, DEFAULTS.opencode.model.apiKey),
        enableThinking: bool(model.enableThinking, DEFAULTS.opencode.model.enableThinking),
        contextLimit: num(model.contextLimit, DEFAULTS.opencode.model.contextLimit),
        outputLimit: num(model.outputLimit, DEFAULTS.opencode.model.outputLimit),
      },
      systemPrompt: str(raw.opencode?.systemPrompt, DEFAULTS.opencode.systemPrompt),
      systemPromptFile: str(raw.opencode?.systemPromptFile, DEFAULTS.opencode.systemPromptFile),
    },
    configFile,
  };
}

/** 提示词：文件 > 配置正文 > 内置模板；统一替换 {{WIKI_DIR}}。 */
export function resolveSystemPrompt(config: AppConfig, wikiDir: string): string {
  let text = config.opencode.systemPrompt;
  const file = config.opencode.systemPromptFile.trim();
  if (file) {
    const resolved = path.isAbsolute(file) ? file : path.join(ROOT, file);
    text = fs.readFileSync(resolved, "utf8");
  }
  if (!text.trim()) text = DEFAULT_SYSTEM_PROMPT;
  return text.replaceAll("{{WIKI_DIR}}", wikiDir);
}

/** 绝对路径工具：相对路径按包根解析，空串原样返回（表示「用默认」）。 */
export function resolveFromRoot(target: string): string {
  if (!target.trim()) return "";
  return path.isAbsolute(target) ? target : path.join(ROOT, target);
}
