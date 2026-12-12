import { isLoopbackHost, parseAllowedOrigins, resolveWsToken } from "./ws-security.js";

export type KindTimeouts = Record<string, number>;

export interface CapabilityConfig {
  /** _capability-index.json 路径；未配置时必须显式 allowUnindexed 才能启动。 */
  indexFile: string | undefined;
  /** EXO_ALLOW_UNINDEXED=1：允许无索引启动，但工具层拒绝一切能力调用（闸门不放开）。 */
  allowUnindexed: boolean;
  /**
   * EXO_EXPOSE_CALL_CAPABILITY=1 才把 call_capability 挂到 MCP 工具面。
   * 默认 false：外部 MCP 面不暴露任何能力工具，只有宿主内部调用链显式开启。
   */
  exposeCallCapability: boolean;
  /** 0 = 由系统分配（仅测试用）。 */
  port: number;
  /** WS 监听地址（EXO_WS_HOST，回落 EXO_HOST）；默认只听本机回环。 */
  host: string;
  /** 握手令牌（EXO_SERVER_API_KEY / EXO_API_KEY）；绝不落日志、不进回包。 */
  token: string | undefined;
  /** 非本机监听即强制令牌；缺令牌时启动失败（fail-closed）。 */
  requireToken: boolean;
  /** Origin 白名单（EXO_WS_ORIGINS）；undefined = 只允许本机回环来源。 */
  allowedOrigins: string[] | undefined;
  /** 旧全局超时（EXO_WS_TIMEOUT_MS）：未声明 kind 的能力仍按它兜底，老配置照旧生效。 */
  timeoutMs: number;
  /** kind → 毫秒；readonly / mutation / destructive / long_running 四档。 */
  kindTimeouts: KindTimeouts;
  /**
   * 单次调用硬顶；默认 110s（chat-proxy 整轮 120s，超了必被掐）。
   * long_running 的 300s 只是上限声明，实际生效 110s——这是有意的：
   * 整轮被 chat-proxy 120s 掐断，调到 300s 只会让调用方等到断流；
   * 真要跑 300s 必须同时调大 EXO_MAX_CALL_TIMEOUT_MS 并放宽 chat-proxy。
   */
  maxCallTimeoutMs: number;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

const DEFAULT_PORT = 8099;
/** 默认只听本机：离线包/开发树的主链路都是本机页面，对外监听必须显式改 EXO_WS_HOST。 */
const DEFAULT_HOST = "127.0.0.1";
const DEFAULT_TIMEOUT_MS = 10000;
export const DEFAULT_MAX_CALL_TIMEOUT_MS = 110000;

/** kind → { 环境变量名, 默认毫秒 }；未声明 kind 的调用走 timeoutMs。 */
const KIND_TIMEOUTS: Record<string, { env: string; defaultMs: number }> = {
  readonly: { env: "EXO_WS_TIMEOUT_READONLY_MS", defaultMs: 10000 },
  mutation: { env: "EXO_WS_TIMEOUT_MUTATION_MS", defaultMs: 30000 },
  // 与 mutation 同级：destructive 仍要先确认，给页面留同样 30s，别落到 10s 兜底
  destructive: { env: "EXO_WS_TIMEOUT_DESTRUCTIVE_MS", defaultMs: 30000 },
  long_running: { env: "EXO_WS_TIMEOUT_LONG_RUNNING_MS", defaultMs: 300000 },
};
export const DEFAULT_KIND_TIMEOUTS: Record<string, number> = Object.fromEntries(
  Object.entries(KIND_TIMEOUTS).map(([kind, { defaultMs }]) => [kind, defaultMs]),
);

function readPort(raw: string | undefined): number {
  if (raw === undefined || raw === "") return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ConfigError(`EXO_WS_PORT 必须是 0~65535 的整数，当前值：${raw}`);
  }
  return port;
}

function readMs(raw: string | undefined, name: string, fallback: number): number {
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new ConfigError(`${name} 必须是正整数（毫秒），当前值：${raw}`);
  }
  return value;
}

/** 读环境变量并校验；非法值直接抛 ConfigError，由启动脚本退出。 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): CapabilityConfig {
  const host = (env.EXO_WS_HOST ?? env.EXO_HOST)?.trim() || DEFAULT_HOST;
  const token = resolveWsToken(env);
  const requireToken = !isLoopbackHost(host);
  // 对外监听却没有令牌：直接拒绝启动，绝不半开
  if (requireToken && !token) {
    throw new ConfigError(
      `能力桥监听地址 ${host} 不是本机回环地址，必须配置 EXO_SERVER_API_KEY（或 EXO_API_KEY）才能启动`,
    );
  }
  return {
    indexFile: env.EXO_CAPABILITY_INDEX?.trim() || undefined,
    allowUnindexed: env.EXO_ALLOW_UNINDEXED === "1",
    exposeCallCapability: env.EXO_EXPOSE_CALL_CAPABILITY === "1",
    port: readPort(env.EXO_WS_PORT?.trim()),
    host,
    token,
    requireToken,
    allowedOrigins: parseAllowedOrigins(env.EXO_WS_ORIGINS),
    timeoutMs: readMs(env.EXO_WS_TIMEOUT_MS?.trim(), "EXO_WS_TIMEOUT_MS", DEFAULT_TIMEOUT_MS),
    kindTimeouts: Object.fromEntries(
      Object.entries(KIND_TIMEOUTS).map(([kind, { env: name, defaultMs }]) => [
        kind,
        readMs(env[name]?.trim(), name, defaultMs),
      ]),
    ),
    maxCallTimeoutMs: readMs(
      env.EXO_MAX_CALL_TIMEOUT_MS?.trim(),
      "EXO_MAX_CALL_TIMEOUT_MS",
      DEFAULT_MAX_CALL_TIMEOUT_MS,
    ),
  };
}
