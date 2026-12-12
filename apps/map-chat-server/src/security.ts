import { timingSafeEqual } from "node:crypto";

/** 只认本机回环地址；其余（0.0.0.0、局域网 IP、主机名）一律视为对外监听。 */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

export function isLoopbackHost(host: string): boolean {
  const normalized = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return LOOPBACK_HOSTS.has(normalized) || normalized.startsWith("127.");
}

export class AuthConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AuthConfigError";
  }
}

export interface AuthPolicy {
  /** 是否强制鉴权：只有非本机监听才为 true，本机演示行为保持不变。 */
  required: boolean;
  /** 期望的共享密钥；本机监听时可以为空。 */
  key: string | undefined;
}

/**
 * 非本机监听必须带密钥启动，否则直接拒绝（fail-closed）。
 * 优先 EXO_SERVER_API_KEY：EXO_API_KEY 同时是模型服务密钥，能用独立密钥就别复用。
 * `EXO_API_KEY=none` 是本地模型占位值，对外监听时不算有效密钥。
 */
export function resolveAuthPolicy(host: string, env: NodeJS.ProcessEnv = process.env): AuthPolicy {
  const required = !isLoopbackHost(host);
  const candidate = env.EXO_SERVER_API_KEY?.trim() || env.EXO_API_KEY?.trim() || "";
  const key = candidate.toLowerCase() === "none" ? undefined : candidate || undefined;
  if (required && !key) {
    throw new AuthConfigError(
      `监听地址 ${host} 不是本机回环地址，必须配置 EXO_SERVER_API_KEY（或 EXO_API_KEY）才能启动`,
    );
  }
  return { required, key };
}

/** 本机监听永远放行；对外监听必须提供等值密钥（常量时间比较，错误消息不含密钥）。 */
export function isAuthorized(policy: AuthPolicy, provided: string | undefined): boolean {
  if (!policy.required) return true;
  if (!policy.key || !provided) return false;
  const expected = Buffer.from(policy.key);
  const actual = Buffer.from(provided);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** Node 的 header 可能是数组；只取第一个值并去空白。 */
export function readApiKeyHeader(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  const key = raw?.trim();
  return key === undefined || key === "" ? undefined : key;
}
