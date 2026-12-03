import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** 仓库根（源码运行时）或离线包根（dist 运行时，层级相同）。 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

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

/* 提示词在 opencode.ts 里由 SYSTEM_PROMPT 动态生成（含能力目录），此处不再保留死配置。 */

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
  };
};

function num(value: unknown, fallback: number): number {
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : fallback;
}

function str(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

/** 读配置文件（env > exo.config.json > 内置默认）；文件不存在不报错，全用默认值。 */
export function loadAppConfig(): AppConfig {
  loadLocalEnv();
  const configFile = process.env.EXO_CONFIG_FILE?.trim() || path.join(ROOT, "exo.config.json");
  let raw: RawConfig = {};
  if (fs.existsSync(configFile)) {
    raw = JSON.parse(fs.readFileSync(configFile, "utf8")) as RawConfig;
  }

  const corsOrigins = Array.isArray(raw.server?.corsOrigins)
    ? raw.server.corsOrigins.filter((item): item is string => typeof item === "string")
    : DEFAULTS.corsOrigins;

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
    },
    configFile,
  };
}

/** 绝对路径工具：相对路径按包根解析，空串原样返回（表示「用默认」）。 */
export function resolveFromRoot(target: string): string {
  if (!target.trim()) return "";
  return path.isAbsolute(target) ? target : path.join(ROOT, target);
}
