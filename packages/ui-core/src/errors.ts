/**
 * 错误映射：把 fetch/HttpAgent/AG-UI 的原始错误折成稳定的 UI 错误码。
 * 只做分类与本地化，不吞原始文本（detail 保留给调试面板）。
 */
import { t } from "./i18n.js";
import type { ChatError, ErrorCode, Locale } from "./types.js";

export type { ChatError, ErrorCode } from "./types.js";

function statusOf(error: unknown): number | undefined {
  const candidate = error as { status?: unknown; response?: { status?: unknown } } | null;
  for (const value of [candidate?.status, candidate?.response?.status]) {
    if (typeof value === "number" && value >= 400 && value <= 599) return value;
  }
  const text = error instanceof Error ? error.message : String(error ?? "");
  const matched = /(?:HTTP|status)\s*[:=]?\s*(\d{3})/i.exec(text);
  return matched ? Number(matched[1]) : undefined;
}

function codeOfStatus(status: number): ErrorCode {
  if (status === 404) return "AGUI_DISABLED";
  if (status === 401 || status === 403) return "AUTH";
  if (status === 429) return "RATE_LIMITED";
  if (status === 503) return "SERVER_NOT_READY";
  if (status >= 500) return "SERVER_ERROR";
  return "UNKNOWN";
}

/** 408/超时、AbortError、TypeError("fetch failed") 分别归类。 */
export function mapError(error: unknown, locale: Locale): ChatError {
  const detail = error instanceof Error ? error.message : String(error ?? "");
  const name = (error as { name?: string } | null)?.name;

  if (name === "AbortError" || /timed?\s*out|timeout/i.test(detail)) {
    return { code: "TIMEOUT", message: t(locale, "error.TIMEOUT"), detail };
  }

  const status = statusOf(error);
  if (status !== undefined) {
    const code = codeOfStatus(status);
    return { code, message: t(locale, `error.${code}`), detail };
  }

  if (/fetch failed|network|ECONNREFUSED|ENOTFOUND|Failed to fetch/i.test(detail)) {
    return { code: "NETWORK", message: t(locale, "error.NETWORK"), detail };
  }

  return { code: "UNKNOWN", message: t(locale, "error.UNKNOWN"), detail };
}

/** 服务端 RUN_ERROR 事件自带 code/message：保留 code，文案仍本地化。 */
export function mapRunError(code: string | undefined, message: string, locale: Locale): ChatError {
  const normalized = code === "AGUI_TIMEOUT" ? "TIMEOUT" : "RUN_ERROR";
  return {
    code: normalized,
    message: t(locale, `error.${normalized}`),
    detail: message,
  };
}
