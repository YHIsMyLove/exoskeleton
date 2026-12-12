/**
 * /api/registry/*：文件投放是默认路径，HTTP 注册只做显式重载（默认关闭）。
 * 开启条件：EXO_REGISTRY_RELOAD=1 且请求来自本机回环。
 */
import type http from "node:http";
import { type LoadedRegistry, registrySummary } from "../registry/load.js";

export interface RegistryRouteContext {
  enabled: boolean;
  current: () => LoadedRegistry | null;
  reload: () => Promise<LoadedRegistry>;
}

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" } as const;
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export function isLoopbackRequest(req: http.IncomingMessage): boolean {
  const address = req.socket.remoteAddress ?? "";
  return LOOPBACK.has(address);
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, JSON_HEADERS).end(JSON.stringify(body));
}

function pathnameOf(req: http.IncomingMessage): string {
  return new URL(req.url ?? "/", "http://127.0.0.1").pathname;
}

/** 命中 /api/registry* 返回 true（含拒绝响应）；其它路径返回 false 交回 gateway。 */
export async function handleRegistryRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: RegistryRouteContext,
): Promise<boolean> {
  const pathname = pathnameOf(req);
  if (pathname !== "/api/registry" && pathname !== "/api/registry/reload") return false;

  if (!ctx.enabled) {
    json(res, 404, { error: "注册表 HTTP 接口未开启（EXO_REGISTRY_RELOAD=1 才启用）" });
    return true;
  }
  if (!isLoopbackRequest(req)) {
    json(res, 403, { error: "注册表接口只允许本机访问" });
    return true;
  }

  if (pathname === "/api/registry" && req.method === "GET") {
    const loaded = ctx.current();
    if (!loaded) {
      json(res, 503, { ok: false, error: "注册表尚未加载" });
      return true;
    }
    json(res, 200, registrySummary(loaded));
    return true;
  }

  if (pathname === "/api/registry/reload" && req.method === "POST") {
    try {
      const loaded = await ctx.reload();
      json(res, loaded.ok ? 200 : 422, registrySummary(loaded));
    } catch (error: unknown) {
      json(res, 500, { error: error instanceof Error ? error.message : String(error) });
    }
    return true;
  }

  json(res, 405, { error: "方法不允许" });
  return true;
}
