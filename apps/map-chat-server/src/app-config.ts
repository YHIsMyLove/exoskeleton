import fs from "node:fs";
import path from "node:path";
import { resolvePackageRoot } from "./root.js";

/** 仓库根（源码运行时）或离线包根（含 exo.config.json 的目录）。 */
const ROOT = resolvePackageRoot(import.meta.url);

/** 读仓库根 / 离线包根的 .env.local 与 .env（可选）；已存在的环境变量优先。 */
function loadLocalEnv(): void {
  for (const name of [".env.local", ".env"]) {
    try {
      process.loadEnvFile(path.join(ROOT, name));
    } catch {
      // 没有这个文件是常态：部署环境用 EnvironmentFile 直接注入。
    }
  }
}

export type AppConfig = {
  /** 后端监听端口（默认 4098）。 */
  serverPort: number;
  /** gateway 单端口（默认 4097）：EXO_PORT > gateway.port > server.port 别名 > 4097。 */
  gatewayPort: number;
  /** EXO_LEGACY_LAUNCH=1：不启 gateway，走旧多端口启动方式。 */
  legacyLaunch: boolean;
  /** 旧对话接口 /api/chat|events|confirm 开关（EXO_LEGACY_API=1 开启；默认关闭，前端走 /agui）。 */
  legacyApi: boolean;
  /** 单端口模式下两个静态页的根目录。 */
  webMapDir: string;
  webChatDir: string;
  /** M2 注册表：descriptor=多来源合并；legacy=只读旧单 spec（回滚开关）。 */
  registryMode: "descriptor" | "legacy";
  registryFiles: string[];
  registryDirs: string[];
  /** 是否开放 POST /api/registry/reload（默认关闭，且只允许本机）。 */
  registryReload: boolean;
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
  };
  /** 实际生效的配置文件路径，健康检查与日志里可见。 */
  configFile: string;
};

/* 提示词在 opencode.ts 里由 loadSystemPrompt/buildSystemPrompt 动态生成（含能力目录），此处不再保留死配置。 */

const DEFAULTS = {
  serverPort: 4098,
  gatewayPort: 4097,
  legacyLaunch: false,
  legacyApi: false,
  webMapDir: "apps/demo/dist",
  webChatDir: "apps/demo/dist",
  registryMode: "descriptor",
  registryFiles: ["apps/demo/capabilities/cesium/capabilities.json"],
  registryDirs: [],
  registryReload: false,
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
  specFile: "apps/demo/capabilities/cesium/capabilities.json",
  wikiDir: "apps/map-chat-server/.cap-wiki",
  opencode: {
    binDir: "",
    dataDir: "",
    configDir: "",
  },
};

type RawConfig = {
  server?: { port?: unknown; host?: unknown; corsOrigins?: unknown; legacyApi?: unknown };
  gateway?: {
    port?: unknown;
    host?: unknown;
    webMapDir?: unknown;
    webChatDir?: unknown;
  };
  registry?: {
    mode?: unknown;
    files?: unknown;
    dirs?: unknown;
    reload?: unknown;
  };
  frontend?: { mapPort?: unknown; chatPort?: unknown };
  ws?: { port?: unknown };
  capabilities?: { specFile?: unknown; wikiDir?: unknown };
  opencode?: {
    binDir?: unknown;
    dataDir?: unknown;
    configDir?: unknown;
  };
};

function num(value: unknown, fallback: number): number {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : fallback;
}

function str(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

/** 文件列表：env 用逗号分隔；配置里可以是字符串数组。 */
function listFrom(value: unknown, fallback: string[]): string[] {
  if (typeof value === "string") {
    return value
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== "");
  }
  if (Array.isArray(value)) {
    const items = value.filter((item): item is string => typeof item === "string" && item !== "");
    if (items.length > 0) return items;
  }
  return fallback;
}

let cachedConfig: AppConfig | undefined;

/** 读配置文件（env > exo.config.json > 内置默认）；文件不存在不报错，全用默认值。结果缓存，只解析一次。 */
export function loadAppConfig(): AppConfig {
  if (cachedConfig) return cachedConfig;
  loadLocalEnv();
  const configFile = process.env.EXO_CONFIG_FILE?.trim() || path.join(ROOT, "exo.config.json");
  let raw: RawConfig = {};
  if (fs.existsSync(configFile)) {
    raw = JSON.parse(fs.readFileSync(configFile, "utf8")) as RawConfig;
  }

  const corsOrigins = Array.isArray(raw.server?.corsOrigins)
    ? raw.server.corsOrigins.filter((item): item is string => typeof item === "string")
    : DEFAULTS.corsOrigins;

  cachedConfig = {
    serverPort: num(process.env.EXO_SERVER_PORT ?? raw.server?.port, DEFAULTS.serverPort),
    gatewayPort: num(
      process.env.EXO_PORT ?? raw.gateway?.port ?? raw.server?.port,
      DEFAULTS.gatewayPort,
    ),
    legacyLaunch: process.env.EXO_LEGACY_LAUNCH === "1",
    legacyApi:
      process.env.EXO_LEGACY_API === "1" ||
      process.env.EXO_LEGACY_API === "true" ||
      (process.env.EXO_LEGACY_API === undefined && raw.server?.legacyApi === true),
    webMapDir: resolveFromRoot(
      (str(process.env.EXO_WEB_MAP_DIR ?? raw.gateway?.webMapDir, "") || DEFAULTS.webMapDir).trim(),
    ),
    webChatDir: resolveFromRoot(
      (
        str(process.env.EXO_WEB_CHAT_DIR ?? raw.gateway?.webChatDir, "") || DEFAULTS.webChatDir
      ).trim(),
    ),
    host: str(process.env.EXO_HOST ?? raw.gateway?.host ?? raw.server?.host, DEFAULTS.host),
    registryMode:
      (process.env.EXO_REGISTRY_MODE ?? str(raw.registry?.mode, "")).trim() === "legacy"
        ? "legacy"
        : "descriptor",
    registryFiles: listFrom(
      process.env.EXO_REGISTRY_FILES ?? raw.registry?.files,
      DEFAULTS.registryFiles,
    ).map(resolveFromRoot),
    registryDirs: listFrom(
      process.env.EXO_REGISTRY_DIRS ?? raw.registry?.dirs,
      DEFAULTS.registryDirs,
    ).map(resolveFromRoot),
    registryReload:
      process.env.EXO_REGISTRY_RELOAD === "1" ||
      (process.env.EXO_REGISTRY_RELOAD === undefined && raw.registry?.reload === true),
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
    },
    configFile,
  };
  return cachedConfig;
}

/** 测试用：清掉缓存后按当前 env/配置文件重新解析。 */
export function resetAppConfigCacheForTests(): void {
  cachedConfig = undefined;
}

/** 绝对路径工具：相对路径按包根解析，空串原样返回（表示「用默认」）。 */
export function resolveFromRoot(target: string): string {
  if (!target.trim()) return "";
  return path.isAbsolute(target) ? target : path.join(ROOT, target);
}
