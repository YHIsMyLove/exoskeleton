/**
 * /api/audit：只读查询当前保留窗口内的审计记录。
 * 审计含调用参数，仅允许本机回环访问；不提供写入/删除接口。
 */
import type http from "node:http";
import { isLoopbackRequest } from "../registry/routes.js";
import { type AuditQuery, readAudit } from "./store.js";

export interface AuditRouteContext {
  dir: string;
  retentionDays: number;
  now?: () => Date;
}

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" } as const;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, JSON_HEADERS).end(JSON.stringify(body));
}

function pathnameOf(req: http.IncomingMessage): string {
  return new URL(req.url ?? "/", "http://127.0.0.1").pathname;
}

function queryOf(req: http.IncomingMessage): AuditQuery {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const limitText = url.searchParams.get("limit");
  const limit = limitText === null ? undefined : Number(limitText);
  return {
    ...(url.searchParams.get("from") === null ? {} : { from: url.searchParams.get("from") ?? "" }),
    ...(url.searchParams.get("to") === null ? {} : { to: url.searchParams.get("to") ?? "" }),
    ...(limit === undefined || Number.isNaN(limit) ? {} : { limit }),
  };
}

/** 命中 /api/audit 返回 true（含拒绝响应）；其它路径返回 false 交回 gateway。 */
export function handleAuditRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: AuditRouteContext,
): boolean {
  if (pathnameOf(req) !== "/api/audit") return false;
  if (req.method !== "GET") {
    json(res, 405, { error: "只支持 GET" });
    return true;
  }
  if (!isLoopbackRequest(req)) {
    json(res, 403, { error: "审计接口只允许本机访问" });
    return true;
  }
  try {
    const result = readAudit(ctx.dir, queryOf(req), {
      retentionDays: ctx.retentionDays,
      ...(ctx.now === undefined ? {} : { now: ctx.now }),
    });
    json(res, 200, { ok: true, count: result.records.length, ...result });
  } catch (error: unknown) {
    json(res, 400, { error: error instanceof Error ? error.message : String(error) });
  }
  return true;
}
