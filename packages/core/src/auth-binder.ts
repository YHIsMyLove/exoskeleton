export type AuthType = "none" | "bearer" | "api-key" | "oauth2";

export interface AuthConfig {
  type: AuthType;
  secretRef: string;
  token?: string;
  /** 额外将 token 注入到这些查询参数名中（仅 bearer/oauth2 生效） */
  tokenQueryParams?: string[];
}

export interface HttpRequestConfig {
  url: string;
  method: string;
  headers: Record<string, string>;
  queryParams?: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
}

export function applyAuth(
  request: HttpRequestConfig,
  auth: AuthConfig,
  tokenResolver: (secretRef: string) => string | undefined,
): HttpRequestConfig {
  const token = tokenResolver(auth.secretRef);
  if (!token) {
    // secretRef 拼错时会变成静默裸调用（下游只看到 401）；只报警，仍保持不抛
    if (auth.type !== "none") console.error(`[auth] secretRef not found: ${auth.secretRef}`);
    return request;
  }

  const headers = { ...request.headers };

  switch (auth.type) {
    case "bearer":
      headers.Authorization = `Bearer ${token}`;
      break;
    case "api-key": {
      // Try common API key header names
      headers["X-API-Key"] = token;
      break;
    }
    case "oauth2":
      headers.Authorization = `Bearer ${token}`;
      break;
    case "none":
      break;
  }

  // Inject token into configured query parameters (bearer/oauth2 only)
  const queryParams: Record<string, string> = auth.tokenQueryParams?.length
    ? { ...request.queryParams }
    : (request.queryParams ?? {});

  if (auth.tokenQueryParams && (auth.type === "bearer" || auth.type === "oauth2")) {
    for (const paramName of auth.tokenQueryParams) {
      queryParams[paramName] = token;
    }
  }

  return { ...request, headers, queryParams };
}

export function resolveSecret(
  env: Record<string, string | undefined>,
  secretRef: string,
  options: { allowLiteral?: boolean } = {},
): string | undefined {
  // 1. Try explicit env dict first
  if (env[secretRef]) return env[secretRef];

  // 2. Try process environment
  if (process.env[secretRef]) return process.env[secretRef];

  // 3. secretRef 长成凭据字面量（JWT / sk- 等）时默认拒绝直用，
  //    避免把明文密钥散落在配置里；确实需要时显式传 allowLiteral。
  if (looksLikeCredential(secretRef)) {
    if (options.allowLiteral) return secretRef;
    throw new InlineSecretError(secretRef);
  }

  return undefined;
}

/** secretRef 本身就是凭据（而不是环境变量名）。 */
export function looksLikeCredential(secretRef: string): boolean {
  return (
    secretRef.startsWith("eyJ") || // JWT
    /^(sk-|srv-|gsk_|pip_|fsk-)/.test(secretRef) // API key patterns
  );
}

export class InlineSecretError extends Error {
  constructor(secretRef: string) {
    super(
      `secretRef 看起来是凭据字面量（${secretRef.slice(0, 6)}…），默认拒绝直用：请改成环境变量名，或显式传 { allowLiteral: true }`,
    );
    this.name = "InlineSecretError";
  }
}
