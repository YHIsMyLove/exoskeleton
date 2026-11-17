import {
  type AuthConfig,
  executeHttpRequest,
  type HttpResponse,
  handleResponse,
  redactUrl,
} from "@exoskeleton/core";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { ApiIndex } from "./api-index.js";
import type { McpConfig } from "./config.js";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
type Method = (typeof METHODS)[number];

/** 响应体预算：给 4B 小模型读的，太大只会挤爆上下文。 */
const MAX_OUTPUT_BYTES = 8192;
/** 错误响应里常见的凭据字段，统一打码后再交给模型。 */
const REDACT_PATHS = [
  "token",
  "access_token",
  "refresh_token",
  "password",
  "secret",
  "api_key",
  "apikey",
  "apiKey",
];
const TOKEN_ENV = "EXO_AUTH_TOKEN";

export const CALL_API_TOOL: Tool = {
  name: "call_api",
  description:
    "调用后端 REST 接口。优先传 api-index 里的 id；没有 id 时用 path + method 直接调（path 以 / 开头，来自导航文档）。path 里的 {xxx} 用 pathParams 填；query 是查询参数；body 是 JSON 文本。",
  // llama.cpp 的 schema→grammar 编译器只认保守子集：不要 anyOf、不要 type 数组、required 整字段不写
  // （required: [] 会让模型只产出 {}；全可选时的缺参由 runCallApi 运行时兜底）
  inputSchema: {
    type: "object",
    properties: {
      id: {
        type: "string",
        description:
          "api-index.md 里列出的接口 id。提供时 method / path 会被忽略；索引里没有这个 id 会直接报错",
      },
      method: {
        type: "string",
        enum: [...METHODS],
        description: "HTTP 方法，未提供 id 时必填",
      },
      path: {
        type: "string",
        description: "接口相对路径，以 / 开头，例如 /api/user/list；未提供 id 时必填",
      },
      pathParams: {
        type: "object",
        description: '路径参数，可选；键名与 path 里的 {xxx} 同名，例如 {"task_id": "abc123"}',
      },
      query: {
        type: "object",
        description: "查询参数，可选；值只能是字符串 / 数字 / 布尔",
      },
      body: {
        type: "string",
        description: '请求体，可选；JSON 文本，例如 {"name": "张三"}',
      },
      headers: {
        type: "object",
        description: "额外请求头，可选",
      },
    },
  },
};

/** path 只允许站内相对路径；绝对 URL、// 开头、反斜杠、.. 一律拒绝。 */
export function assertSafePath(path: string, baseUrl: string): void {
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
    throw new Error("path 必须是以单个 / 开头的相对路径，不接受绝对 URL（http://、//）或反斜杠");
  }
  if (path.split("/").includes("..")) {
    throw new Error("path 不允许包含 ..（路径穿越）");
  }
  if (new URL(path, baseUrl).origin !== new URL(baseUrl).origin) {
    throw new Error("path 解析后指向了别的站点，已拒绝");
  }
}

function readMethod(value: unknown): Method {
  const upper = typeof value === "string" ? value.toUpperCase() : undefined;
  if (!upper || !METHODS.includes(upper as Method)) {
    throw new Error(`method 只能是 ${METHODS.join(" / ")}`);
  }
  return upper as Method;
}

/** 无 id 直调的白名单键，与 api-index 加载时的格式一致；path 里的 query 不参与比对。 */
function callKey(method: Method, path: string): string {
  return `${method} ${path.split("?")[0]}`;
}

/** 拦截文案里的候选 id：关键词按小写子串匹配，最多 3 个；命中不足用索引前几个补足。 */
function suggestIds(apiIndex: ApiIndex, keywords: string[]): string[] {
  const words = keywords
    .flatMap((word) => word.toLowerCase().split(/[^a-z0-9]+/))
    .filter((word) => word.length > 1);
  const keys = [...apiIndex.byId.keys()];
  const hits = keys.filter((key) => words.some((word) => key.toLowerCase().includes(word)));
  return [...new Set([...hits, ...keys])].slice(0, 3);
}

/** query / pathParams 共用：值只允许标量，统一转字符串。 */
function readScalarRecord(value: unknown, label: string, example: string): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} 必须是对象，例如 ${example}`);
  }

  const record: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string" && typeof item !== "number" && typeof item !== "boolean") {
      throw new Error(`${label}.${key} 只能是字符串 / 数字 / 布尔`);
    }
    record[key] = String(item);
  }
  return record;
}

function readQuery(value: unknown): Record<string, string> | undefined {
  if (value === undefined || value === null) return undefined;
  return readScalarRecord(value, "query", '{"page": 1}');
}

const PATH_PARAM = /\{(\w+)\}/g;

/** 用 pathParams 填 path 里的 {xxx}：缺键或空值直接报错，绝不把带花括号的 path 发出去。 */
function fillPathParams(path: string, pathParams: Record<string, string>): string {
  const missing = [...new Set([...path.matchAll(PATH_PARAM)].map((match) => match[1]))].filter(
    (key) => pathParams[key] === undefined || pathParams[key] === "",
  );
  if (missing.length > 0) {
    throw new Error(`缺少路径参数：${missing.join("、")}。请在 pathParams 中提供。`);
  }
  return path.replace(PATH_PARAM, (_match, key: string) => encodeURIComponent(pathParams[key]));
}

function readHeaders(value: unknown): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new Error("headers 必须是对象");
  }

  const headers: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item !== "string") throw new Error(`headers.${key} 必须是字符串`);
    if (/[\r\n]/.test(item)) throw new Error(`headers.${key} 不能包含换行符`);
    headers[key] = item;
  }
  return headers;
}

function readBody(value: unknown): unknown {
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    throw new Error("body 是字符串时必须是合法 JSON 文本");
  }
}

/** api-key 的头名可由 EXO_API_KEY_HEADER 覆盖，auth-binder 固定写 X-API-Key，因此这一档在这里注入。 */
function authFor(config: McpConfig): AuthConfig {
  return { type: config.authType === "bearer" ? "bearer" : "none", secretRef: TOKEN_ENV };
}

function buildHeaders(config: McpConfig, extra: Record<string, string>): Record<string, string> {
  return config.authType === "api-key" && config.token
    ? { ...extra, [config.apiKeyHeader]: config.token }
    : extra;
}

/** 成功分支补一行 status，错误分支的 "HTTP 4xx:" 已含状态码。 */
function toToolResult(response: HttpResponse): CallToolResult {
  const formatted = handleResponse(response, {
    maxOutputBytes: MAX_OUTPUT_BYTES,
    redactPaths: REDACT_PATHS,
  });

  if ("isError" in formatted) return errorResult(formatted.text);
  return { content: [{ type: "text", text: `status: ${response.status}\n${formatted.text}` }] };
}

function errorResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }], isError: true };
}

/** 唯一工具入口：任何异常都转成 isError 结果，绝不往外抛。 */
export async function runCallApi(
  args: Record<string, unknown>,
  config: McpConfig,
  apiIndex?: ApiIndex,
): Promise<CallToolResult> {
  const id = typeof args.id === "string" ? args.id : undefined;
  if (id !== undefined && !apiIndex) {
    return errorResult("未配置 EXO_WIKI_DIR，无法按 id 调用");
  }
  const indexed = id === undefined ? undefined : apiIndex?.byId.get(id);
  if (id !== undefined && !indexed && apiIndex) {
    // 大小写写错是最常见的一种「假不存在」，顺手给出最多 3 个候选
    return errorResult(
      `id 不存在：${id}。只能使用 api-index 中列出的 id（注意大小写，冲突时后者带 -2 后缀）。如果没有合适的，输出 NO_MATCH。候选 id：${suggestIds(apiIndex, [id]).join("、")}。`,
    );
  }

  // 路径模板先填参数：参数错误直接回给模型，不套「call_api 失败」前缀，便于它照着提示补 pathParams
  const template = indexed?.path ?? args.path;
  if (typeof template !== "string" || template === "") {
    return errorResult(
      apiIndex
        ? "缺少调用目标：请提供 id，或 method + path（path 以 / 开头，来自导航文档）"
        : "缺少 method 和 path：未配置 EXO_WIKI_DIR 时无法按 id 调用，必须直接提供 method + path（path 以 / 开头）",
    );
  }
  if (
    indexed === undefined &&
    (args.method === undefined || args.method === null || args.method === "")
  ) {
    return errorResult("缺少 method：未提供 id 时必须同时提供 method 和 path");
  }

  let path: string;
  try {
    path = fillPathParams(
      template,
      readScalarRecord(args.pathParams, "pathParams", '{"task_id": "abc123"}'),
    );
  } catch (error: unknown) {
    return errorResult(error instanceof Error ? error.message : String(error));
  }

  try {
    // 有 id 时 method/path 一律以索引为准，调用方传的忽略
    const method = readMethod(indexed?.method ?? args.method);
    // 索引已加载却没给 id：只放行索引登记过的 {method, path}，挡住模型臆造的站内路径
    if (id === undefined && apiIndex && !apiIndex.callKeys.has(callKey(method, template))) {
      // path 末两段是最具体的线索，用它挑候选，模型一次就能改对
      const keywords = template.split("/").filter(Boolean).slice(-2);
      return errorResult(
        `path 不在 api-index 白名单内：${method} ${template}。请改用 id 参数调用。候选 id：${suggestIds(apiIndex, keywords).join("、")}。`,
      );
    }
    assertSafePath(path, config.baseUrl);

    const response = await executeHttpRequest(
      {
        url: new URL(path, config.baseUrl).toString(),
        method,
        headers: buildHeaders(config, readHeaders(args.headers)),
        queryParams: readQuery(args.query),
        body: readBody(args.body),
        timeoutMs: config.timeoutMs,
      },
      authFor(config),
      () => config.token,
    );

    return toToolResult(response);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return errorResult(`call_api 失败：${redactUrl(message)}`);
  }
}
