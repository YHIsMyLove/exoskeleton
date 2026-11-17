import type { AuthConfig } from "./auth-binder.js";
import { applyAuth } from "./auth-binder.js";

export interface HttpRequestConfig {
  url: string;
  method: string;
  headers: Record<string, string>;
  queryParams?: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
}

export interface HttpResponse {
  status: number;
  body: unknown;
  headers: Record<string, string>;
}

export class HttpExecutorError extends Error {
  constructor(
    message: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = "HttpExecutorError";
  }
}

export class HttpTimeoutError extends HttpExecutorError {
  constructor(public readonly url: string) {
    super(`Request timed out: ${url}`);
    this.name = "HttpTimeoutError";
  }
}

/** query 里的凭据参数，出现在错误消息里前必须打码。 */
const SENSITIVE_QUERY_PARAM =
  /([?&](?:access_token|token|api_key|apikey|key|secret|password|signature|sig|auth)=)[^&#\s]*/gi;

/** 错误消息用：把 URL 上的凭据型查询参数换成 ***。 */
export function redactUrl(url: string): string {
  return url.replace(SENSITIVE_QUERY_PARAM, "$1***");
}

function buildUrl(baseUrl: string, path: string, queryParams?: Record<string, string>): string {
  const url = new URL(path, baseUrl);

  if (queryParams) {
    for (const [key, value] of Object.entries(queryParams)) {
      url.searchParams.set(key, value);
    }
  }

  return url.toString();
}

function serializeBody(body: unknown): string | undefined {
  if (body === undefined || body === null) return undefined;
  return JSON.stringify(body);
}

function hasHeader(headers: Record<string, string>, name: string): boolean {
  return Object.keys(headers).some((key) => key.toLowerCase() === name);
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

export async function executeHttpRequest(
  config: HttpRequestConfig,
  auth: AuthConfig,
  tokenResolver: (secretRef: string) => string | undefined,
): Promise<HttpResponse> {
  const requestWithAuth = applyAuth(
    {
      url: config.url,
      method: config.method,
      headers: { ...config.headers },
      queryParams: config.queryParams,
      body: config.body,
      timeoutMs: config.timeoutMs,
    },
    auth,
    tokenResolver,
  );

  const url = buildUrl(config.url, "", requestWithAuth.queryParams);
  const body = serializeBody(requestWithAuth.body);
  const headers = { ...requestWithAuth.headers };
  // 只在真有 body 且调用方没指定时才补 JSON 类型，避免覆盖 multipart 等自定义值
  if (body !== undefined && !hasHeader(headers, "content-type")) {
    headers["Content-Type"] = "application/json";
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), requestWithAuth.timeoutMs);

  try {
    const response = await fetch(url, {
      method: requestWithAuth.method,
      headers,
      body,
      signal: controller.signal,
    });

    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });

    // 读 body 也在超时窗口内：慢速响应体同样会被 abort 打断
    let parsedBody: unknown;
    const contentType = response.headers.get("content-type") ?? "";

    if (contentType.includes("application/json")) {
      parsedBody = await response.json();
    } else {
      const text = await response.text();
      parsedBody = text || undefined;
    }

    return {
      status: response.status,
      body: parsedBody,
      headers: responseHeaders,
    };
  } catch (error: unknown) {
    if (isAbortError(error)) {
      throw new HttpTimeoutError(redactUrl(config.url));
    }

    throw new HttpExecutorError(
      `HTTP request failed: ${config.method} ${redactUrl(config.url)}`,
      error,
    );
  } finally {
    clearTimeout(timeoutId);
  }
}
