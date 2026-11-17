export type AuthMode = "none" | "bearer" | "api-key";

export interface McpConfig {
  baseUrl: string;
  timeoutMs: number;
  authType: AuthMode;
  /** 只在内存里交给 auth-binder 使用，永不打印、永不落盘 */
  token: string | undefined;
  apiKeyHeader: string;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const AUTH_MODES: readonly AuthMode[] = ["none", "bearer", "api-key"];
const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_API_KEY_HEADER = "X-API-Key";

/** 读环境变量并校验；缺必填项直接抛 ConfigError，由启动脚本退出。不回显任何密钥。 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): McpConfig {
  const baseUrl = env.EXO_BASE_URL?.trim();
  if (!baseUrl) {
    throw new ConfigError("缺少必填环境变量 EXO_BASE_URL（示例：http://127.0.0.1:8080）");
  }

  let parsed: URL;
  try {
    parsed = new URL(baseUrl);
  } catch {
    throw new ConfigError("EXO_BASE_URL 不是合法 URL");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ConfigError("EXO_BASE_URL 只支持 http/https");
  }

  const rawTimeout = env.EXO_TIMEOUT_MS?.trim();
  const timeoutMs = rawTimeout ? Number(rawTimeout) : DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new ConfigError(`EXO_TIMEOUT_MS 必须是正整数（毫秒），当前值：${rawTimeout}`);
  }

  const authType = (env.EXO_AUTH_TYPE?.trim() || "none") as AuthMode;
  if (!AUTH_MODES.includes(authType)) {
    throw new ConfigError(`EXO_AUTH_TYPE 只能是 none | bearer | api-key，当前值：${authType}`);
  }

  const token = env.EXO_AUTH_TOKEN?.trim() || undefined;
  if (authType !== "none" && !token) {
    throw new ConfigError(`EXO_AUTH_TYPE=${authType} 时必须提供 EXO_AUTH_TOKEN`);
  }

  return {
    baseUrl: parsed.toString(),
    timeoutMs,
    authType,
    token,
    apiKeyHeader: env.EXO_API_KEY_HEADER?.trim() || DEFAULT_API_KEY_HEADER,
  };
}
