import http from "node:http";
import { createHub } from "./events.js";
import { MODEL, SYSTEM_PROMPT, startOpencode } from "./opencode.js";

const PORT = Number(process.env.MAP_CHAT_PORT ?? 4098);
const ALLOWED_ORIGINS = new Set(["http://localhost:5176", "http://127.0.0.1:5176"]);

function json(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(text);
}

function cors(res: http.ServerResponse, origin: string | undefined): void {
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-headers", "content-type");
    res.setHeader("access-control-allow-methods", "GET,POST,OPTIONS");
    res.setHeader("vary", "origin");
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
      if (data.length > 64 * 1024) reject(new Error("请求体过大"));
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

const opencode = await startOpencode();
const hub = createHub(opencode.client);
// 事件流是常驻任务，只在这里启动一次；断开就只记一条日志，演示用途不做退避重连。
void hub.pump().catch((error: unknown) => {
  console.error("[events] 事件流中断：", error instanceof Error ? error.message : error);
});

async function health() {
  let mcp: Record<string, string> = {};
  let mcpError: string | null = null;
  try {
    const status = await opencode.client.mcp.status({});
    const data = (status.data ?? status) as Record<string, { status?: string }>;
    mcp = Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v?.status)]));
  } catch (error) {
    mcpError = error instanceof Error ? error.message : String(error);
  }
  return {
    ready: mcp["exo-cap"] === "connected",
    opencode: { url: opencode.url, model: `${MODEL.providerID}/${MODEL.modelID}` },
    mcp,
    mcpError,
    sseClients: hub.clientCount(),
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);
  cors(res, req.headers.origin);

  if (req.method === "OPTIONS") {
    res.writeHead(204).end();
    return;
  }

  try {
    if (url.pathname === "/api/health" && req.method === "GET") {
      const body = await health();
      json(res, body.ready ? 200 : 503, body);
      return;
    }

    if (url.pathname === "/api/events" && req.method === "GET") {
      const sessionID = url.searchParams.get("sessionId");
      if (!sessionID) return json(res, 400, { error: "缺少 sessionId" });
      hub.handle(req, res, sessionID);
      return;
    }

    if (url.pathname === "/api/chat" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}") as {
        sessionId?: string;
        message?: string;
      };
      const message = body.message?.trim();
      if (!message) return json(res, 400, { error: "message 不能为空" });

      const sessionId =
        body.sessionId ??
        (await opencode.client.session.create({ body: { title: "map-chat" } })).data?.id;
      if (!sessionId) return json(res, 500, { error: "session.create 未返回 id" });

      // promptAsync：立刻返回 sessionId，正文与工具轨迹全部走 SSE，前端不干等。
      const sent = await opencode.client.session.promptAsync({
        path: { id: sessionId },
        body: {
          parts: [{ type: "text", text: message }],
          model: { ...MODEL },
          system: SYSTEM_PROMPT,
        },
      });
      if (sent.error) return json(res, 502, { sessionId, error: String(sent.error) });

      json(res, 200, { sessionId });
      return;
    }

    json(res, 404, { error: "未知路由" });
  } catch (error) {
    json(res, 500, { error: error instanceof Error ? error.message : String(error) });
  }
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[map-chat-server] http://127.0.0.1:${PORT}`);
  console.log(`[map-chat-server] opencode ${opencode.url} · ${MODEL.providerID}/${MODEL.modelID}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.log(`[map-chat-server] ${signal} 收到，关闭中`);
    // opencode 子进程不关就会变成孤儿继续占端口，必须和 HTTP server 一起收。
    server.close(() => process.exit(0));
    opencode.close();
  });
}
