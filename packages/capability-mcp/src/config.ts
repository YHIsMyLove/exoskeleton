export interface CapabilityConfig {
  /** _capability-index.json 路径；未配置时跳过白名单与缺参校验。 */
  indexFile: string | undefined;
  /** 0 = 由系统分配（仅测试用）。 */
  port: number;
  timeoutMs: number;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const DEFAULT_PORT = 8099;
const DEFAULT_TIMEOUT_MS = 10000;

function readPort(raw: string | undefined): number {
  if (raw === undefined || raw === "") return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ConfigError(`EXO_WS_PORT 必须是 0~65535 的整数，当前值：${raw}`);
  }
  return port;
}

function readTimeout(raw: string | undefined): number {
  if (raw === undefined || raw === "") return DEFAULT_TIMEOUT_MS;
  const timeout = Number(raw);
  if (!Number.isInteger(timeout) || timeout <= 0) {
    throw new ConfigError(`EXO_WS_TIMEOUT_MS 必须是正整数（毫秒），当前值：${raw}`);
  }
  return timeout;
}

/** 读环境变量并校验；非法值直接抛 ConfigError，由启动脚本退出。 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): CapabilityConfig {
  return {
    indexFile: env.EXO_CAPABILITY_INDEX?.trim() || undefined,
    port: readPort(env.EXO_WS_PORT?.trim()),
    timeoutMs: readTimeout(env.EXO_WS_TIMEOUT_MS?.trim()),
  };
}
