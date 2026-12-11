/**
 * 极简 HTTP 外壳：两个 app 的 index.ts 里逐行重复的那部分。
 *
 * 刻意不引框架（不装 express/fastify）：这些 server 只有 3~4 个路由，
 * 引入框架的收益不抵依赖成本。要继续这个取舍就把逻辑写在这里一次。
 */

export type RouteHandler = (req: HttpRequest, res: HttpResponse, url: URL) => void | Promise<void>;

export interface HttpRequest {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  on(event: "data", listener: (chunk: unknown) => void): void;
  on(event: "end", listener: () => void): void;
  on(event: "error", listener: (error: unknown) => void): void;
}

export interface HttpResponse {
  writeHead(status: number, headers?: Record<string, string>): void;
  end(chunk?: string): void;
  setHeader(name: string, value: string): void;
}

/** 写出 JSON 响应。 */
export function json(res: HttpResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

export interface CorsOptions {
  /** 白名单；空数组表示不做 CORS。 */
  origins: readonly string[];
  /** 允许的请求头，默认 content-type。 */
  allowHeaders?: string;
}

/**
 * 写 CORS 头。只有命中白名单才写，且带 `vary: origin` 避免缓存串味。
 * 返回 true 表示这是一次预检请求（调用方应直接回 204）。
 */
export function applyCors(req: HttpRequest, res: HttpResponse, options: CorsOptions): boolean {
  const raw = req.headers.origin;
  const origin = Array.isArray(raw) ? raw[0] : raw;
  if (origin && options.origins.includes(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-headers", options.allowHeaders ?? "content-type");
    res.setHeader("access-control-allow-methods", "GET,POST,OPTIONS");
    res.setHeader("vary", "origin");
  }
  return req.method === "OPTIONS";
}

/** 请求体上限（默认 64KB），超过直接拒绝。 */
const DEFAULT_BODY_LIMIT = 64 * 1024;

/** 读取完整请求体；超限抛错，由调用方转 400。 */
export function readBody(req: HttpRequest, limit: number = DEFAULT_BODY_LIMIT): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += String(chunk);
      if (data.length > limit) reject(new Error("请求体过大"));
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

/** 安全解析 JSON body：空串按 `{}` 处理，非法 JSON 抛错。 */
export async function readJson<T = Record<string, unknown>>(
  req: HttpRequest,
  limit?: number,
): Promise<T> {
  const text = await readBody(req, limit);
  if (!text.trim()) return {} as T;
  return JSON.parse(text) as T;
}

export interface RouteTable {
  /** 精确匹配路径 + 方法。 */
  get(path: string, handler: RouteHandler): RouteTable;
  post(path: string, handler: RouteHandler): RouteTable;
  /** 统一分发；未命中返回 false。 */
  dispatch(req: HttpRequest, res: HttpResponse): Promise<boolean>;
}

/** 路由表：只做精确路径匹配，不支持参数（这些 server 用不到）。 */
export function createRouteTable(): RouteTable {
  const routes = new Map<string, RouteHandler>();

  const key = (method: string, path: string): string => `${method} ${path}`;

  const table: RouteTable = {
    get(path, handler) {
      routes.set(key("GET", path), handler);
      return table;
    },
    post(path, handler) {
      routes.set(key("POST", path), handler);
      return table;
    },
    async dispatch(req, res) {
      const method = (req.method ?? "GET").toUpperCase();
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const handler = routes.get(key(method, url.pathname));
      if (!handler) return false;
      await handler(req, res, url);
      return true;
    },
  };

  return table;
}
