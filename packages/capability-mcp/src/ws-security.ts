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

/**
 * 握手令牌沿用既有安全配置：EXO_SERVER_API_KEY 优先，回落 EXO_API_KEY。
 * `EXO_API_KEY=none` 是本地模型占位值，对外监听时不算有效密钥。
 */
export function resolveWsToken(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const candidate = env.EXO_SERVER_API_KEY?.trim() || env.EXO_API_KEY?.trim() || "";
  return candidate.toLowerCase() === "none" ? undefined : candidate || undefined;
}

/** EXO_WS_ORIGINS 逗号分隔；空/缺省返回 undefined，交给「只允许本机回环来源」的默认策略。 */
export function parseAllowedOrigins(raw: string | undefined): string[] | undefined {
  const origins = (raw ?? "")
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin !== "");
  return origins.length === 0 ? undefined : origins;
}

const normalizeOrigin = (origin: string): string => origin.trim().replace(/\/+$/, "").toLowerCase();

function isLoopbackOrigin(origin: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return isLoopbackHost(url.hostname.replace(/^\[|\]$/g, ""));
}

/**
 * 浏览器 WebSocket 握手必带 Origin：显式白名单按精确匹配；未配置时只放行本机回环来源。
 * 没有 Origin 的是非浏览器客户端，Origin 管不到它，靠令牌兜底（非本机监听必填）。
 */
export function isOriginAllowed(
  origin: string | undefined,
  allowed: readonly string[] | undefined,
): boolean {
  if (origin === undefined || origin.trim() === "") return true;
  if (allowed === undefined) return isLoopbackOrigin(origin);
  const target = normalizeOrigin(origin);
  return allowed.some((item) => normalizeOrigin(item) === target);
}

/** 常量时间比较；任一为空即拒绝，错误消息不含密钥。 */
export function isTokenValid(expected: string | undefined, provided: string | undefined): boolean {
  if (!expected || !provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** 浏览器 WebSocket 不能带自定义头，令牌只能走握手 query；解析失败按缺令牌处理。 */
export function readTokenFromUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const token = new URL(rawUrl, "ws://127.0.0.1").searchParams.get("token");
    return token?.trim() || undefined;
  } catch {
    return undefined;
  }
}
