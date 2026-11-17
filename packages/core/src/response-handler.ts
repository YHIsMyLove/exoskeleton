export interface ResponseHandlerOptions {
  maxOutputBytes: number;
  redactPaths?: string[];
  responseSelector?: string;
}

/** 响应头里可能承载凭据的键，输出前统一打码（大小写不敏感）。 */
const SENSITIVE_HEADERS = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-auth-token",
  "x-access-token",
  "x-token",
  "x-api-key",
  "api-key",
  "x-csrf-token",
  "x-xsrf-token",
  "x-amz-security-token",
]);

function getValueByPath(obj: unknown, path: string): unknown {
  const segments = path.split(".").filter(Boolean);
  let current: unknown = obj;

  for (const segment of segments) {
    if (current === null || current === undefined || typeof current !== "object") {
      return undefined;
    }

    if (Array.isArray(current)) {
      const index = Number.parseInt(segment, 10);
      if (Number.isNaN(index)) return undefined;
      current = current[index];
    } else {
      current = (current as Record<string, unknown>)[segment];
    }
  }

  return current;
}

function redactValue(obj: unknown, paths: string[]): unknown {
  if (obj === null || obj === undefined || typeof obj !== "object") {
    return obj;
  }

  if (Array.isArray(obj)) {
    return obj.map((item) => redactValue(item, paths));
  }

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
    if (paths.includes(key)) {
      result[key] = "[REDACTED]";
    } else if (typeof value === "object" && value !== null) {
      result[key] = redactValue(value, paths);
    } else {
      result[key] = value;
    }
  }
  return result;
}

function truncateToBytes(obj: unknown, maxBytes: number): unknown {
  const serialized = JSON.stringify(obj);
  const bytes = new TextEncoder().encode(serialized).length;

  if (bytes <= maxBytes) {
    return obj;
  }

  // Walk by Unicode code points so a multi-byte character is never split.
  let truncated = "";
  for (const ch of serialized) {
    if (new TextEncoder().encode(truncated + ch).length > maxBytes) break;
    truncated += ch;
  }

  return {
    _truncated: true,
    _originalSize: bytes,
    _content: truncated,
  };
}

/** 先脱敏再按字节截断，成功与失败分支共用同一条链路。 */
function formatBody(body: unknown, options: ResponseHandlerOptions): string {
  const redacted =
    options.redactPaths && options.redactPaths.length > 0
      ? redactValue(body, options.redactPaths)
      : body;
  const processed = truncateToBytes(redacted, options.maxOutputBytes);
  return typeof processed === "object" ? JSON.stringify(processed, null, 2) : String(processed);
}

function formatHeaders(headers: Record<string, string>): string {
  const lines = Object.entries(headers).map(([key, value]) => {
    const safe = SENSITIVE_HEADERS.has(key.toLowerCase()) ? "[REDACTED]" : value;
    return `${key}: ${safe}`;
  });
  return `headers:\n${lines.join("\n")}`;
}

export function handleResponse(
  response: { status: number; body: unknown; headers?: Record<string, string> },
  options: ResponseHandlerOptions,
): { type: "text"; text: string } | { type: "text"; text: string; isError: true } {
  const { status, body, headers } = response;
  const { responseSelector } = options;

  const suffix = headers && Object.keys(headers).length > 0 ? `\n\n${formatHeaders(headers)}` : "";

  if (status < 200 || status >= 300) {
    // 非 2xx 与成功分支走同一套脱敏 + 截断，错误体里常带 token
    return {
      type: "text",
      text: `HTTP ${status}: ${formatBody(body, options)}${suffix}`,
      isError: true,
    };
  }

  const selected =
    responseSelector && typeof body === "object" && body !== null
      ? getValueByPath(body, responseSelector)
      : body;

  return { type: "text", text: `${formatBody(selected, options)}${suffix}` };
}
