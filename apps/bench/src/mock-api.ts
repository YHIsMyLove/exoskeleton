/**
 * 冒烟测试专用的 mock REST 服务（零依赖，只用 node:http）。
 *
 * 端点：
 *   GET  /api/user/list?page=&size=   -> {code:0,data:{total,list,page,size}}
 *   POST /api/user/create             -> {code:0,id:1001,echo:<收到的 body>}
 *   GET  /api/echo-auth               -> {code:0,data:{authorization:<收到的头>}}
 *   GET  /api/leak                    -> 401，body 里带明文 token（验证脱敏）
 *   GET  /api/slow                    -> 永不响应（验证超时）
 *
 * 设计约束：不监听固定端口（优先 18080，占用则退到系统分配端口），
 * 由调用方 close()，绝不长期驻留。
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/** 服务端侧真正收到的请求，用来证明"客户端说发了"和"服务端真收到"一致。 */
export interface MockRecord {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
}

export interface MockApi {
  port: number;
  baseUrl: string;
  /** 收到的全部请求（按时间顺序） */
  records: MockRecord[];
  close: () => Promise<void>;
}

export const LEAK_SECRET = "SECRET-LEAK-TEST";

const USER_LIST = [
  { id: 1, name: "alice", role: "admin" },
  { id: 2, name: "bob", role: "user" },
];

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const text = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}

function readRawBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function queryOf(url: URL): Record<string, string> {
  const query: Record<string, string> = {};
  url.searchParams.forEach((value, key) => {
    query[key] = value;
  });
  return query;
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  records: MockRecord[],
  openConnections: Set<ServerResponse>,
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const rawBody = await readRawBody(req);

  const record: MockRecord = {
    method: req.method ?? "GET",
    path: url.pathname,
    query: queryOf(url),
    headers: { ...req.headers },
    rawBody,
  };
  records.push(record);

  if (req.method === "GET" && url.pathname === "/api/user/list") {
    sendJson(res, 200, {
      code: 0,
      data: {
        total: USER_LIST.length,
        list: USER_LIST,
        // 回显 query，便于在报告里直接看到参数生效
        page: record.query.page ?? null,
        size: record.query.size ?? null,
      },
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/user/create") {
    let parsed: unknown = null;
    try {
      parsed = rawBody.length > 0 ? JSON.parse(rawBody) : null;
    } catch {
      sendJson(res, 400, { code: 400, message: "body 不是合法 JSON" });
      return;
    }
    sendJson(res, 200, { code: 0, id: 1001, echo: parsed });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/echo-auth") {
    sendJson(res, 200, {
      code: 0,
      data: { authorization: req.headers.authorization ?? null },
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/leak") {
    // 故意在多个字段里泄露同一个密钥，验证"按字段名打码"是否真的生效
    sendJson(res, 401, {
      code: 401,
      message: "token expired",
      token: LEAK_SECRET,
      data: { access_token: LEAK_SECRET, api_key: LEAK_SECRET, reason: "expired" },
    });
    return;
  }

  if (req.method === "GET" && url.pathname === "/api/slow") {
    // 故意一个字节都不写：让客户端卡在等响应头，直到自己的超时把它 abort 掉
    openConnections.add(res);
    res.on("close", () => openConnections.delete(res));
    return;
  }

  sendJson(res, 404, { code: 404, message: `mock 未实现：${req.method} ${url.pathname}` });
}

function listen(server: Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = () => {
      server.off("error", onError);
      resolve((server.address() as AddressInfo).port);
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, "127.0.0.1");
  });
}

/** 启动 mock；port 传 0 表示由系统分配。 */
export async function startMockApi(preferredPort = 18080): Promise<MockApi> {
  const records: MockRecord[] = [];
  const openConnections = new Set<ServerResponse>();

  const server = createServer((req, res) => {
    handle(req, res, records, openConnections).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) sendJson(res, 500, { code: 500, message });
      else res.destroy();
    });
  });

  let port: number;
  try {
    port = await listen(server, preferredPort);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EADDRINUSE") throw error;
    port = await listen(server, 0);
  }

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    records,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
