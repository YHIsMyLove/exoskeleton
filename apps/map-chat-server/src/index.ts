import http from "node:http";
import fs from "node:fs";
import type { ToolRuntime } from "@exoskeleton/capability-mcp";
import { VoiceError, configFromEnv, createQwenVoice } from "@exoskeleton/voice-qwen";
import { createHub } from "./events.js";
import { MODEL, TURN_CONTEXT_FILE, loadSystemPrompt, startOpencode } from "./opencode.js";

const PORT = Number(process.env.EXO_SERVER_PORT ?? process.env.MAP_CHAT_PORT ?? 4098);
/** 监听地址：默认只听本机；演示要局域网访问设 EXO_HOST=0.0.0.0（无鉴权，风险自负）。 */
const HOST = process.env.EXO_HOST ?? "127.0.0.1";
const ALLOWED_ORIGINS = new Set(
  (
    process.env.EXO_CORS_ORIGINS ??
    "http://localhost:5176,http://127.0.0.1:5176,http://localhost:5177,http://127.0.0.1:5177"
  ).split(","),
);

function json(res: http.ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(text);
}

function cors(res: http.ServerResponse, origin: string | undefined): void {
  if (origin && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader("access-control-allow-origin", origin);
    res.setHeader("access-control-allow-headers", "content-type,x-confirm-session");
    res.setHeader("access-control-allow-methods", "GET,POST,OPTIONS");
    res.setHeader("vary", "origin");
  }
}

function readBody(req: http.IncomingMessage, limit = 64 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    let tooLarge = false;
    req.on("data", (chunk) => {
      if (tooLarge) return;
      data += chunk;
      if (data.length > limit) {
        tooLarge = true;
        reject(new Error("请求体过大"));
      }
    });
    req.on("end", () => {
      if (!tooLarge) resolve(data);
    });
    req.on("error", reject);
  });
}

/** 语音能力：通义千问 ASR / TTS，Key 只从环境变量读，不打印。 */
const voice = createQwenVoice(configFromEnv(process.env));
const VOICE_ASR_BODY_LIMIT = 20 * 1024 * 1024;

function voiceError(res: http.ServerResponse, error: unknown): void {
  if (error instanceof VoiceError) {
    json(res, error.status ?? 500, { error: error.message, code: error.code });
    return;
  }
  json(res, 500, { error: error instanceof Error ? error.message : String(error) });
}

/**
 * 确认结果：runtime 返回 MCP 的 CallToolResult（{content:[{type:"text"}], isError}），
 * 这里折成前端好用的 {ok, code, message}，原文放 message，不吞信息。
 */
async function confirm(
  rt: ToolRuntime | undefined,
  token: string,
  params?: Record<string, unknown>,
): Promise<{ ok: boolean; code?: string; message: string }> {
  if (!rt) {
    return { ok: false, code: "UNAVAILABLE", message: "确认通道未启用（当前为子进程 MCP 模式）" };
  }
  const result = await rt.runConfirmed(token, params);
  const message = result.content
    .map((part) => (part.type === "text" ? part.text : ""))
    .join("\n")
    .trim();
  return { ok: result.isError !== true, code: /^([A-Z_]+):/.exec(message)?.[1], message };
}

const opencode = await startOpencode();
/** 进程内托管的工具运行时；子进程模式（EXO_MCP_INPROC=0）下为 undefined。 */
const runtime: ToolRuntime | undefined = opencode.runtime;
const hub = createHub(opencode.client);
// 事件流是常驻任务，只在这里启动一次；断开就只记一条日志，演示用途不做退避重连。
void hub.pump().catch((error: unknown) => {
  console.error("[events] 事件流中断：", error instanceof Error ? error.message : error);
});

/**
 * token → 触发它的会话。token 由工具层签发，这里只做归属登记，
 * 用于 /api/confirm 拒绝「拿 A 会话的头去确认 B 会话的 token」。
 */
const confirmOwners = new Map<string, string>();
const CONFIRM_TOKEN_RE = /"confirmToken"\s*:\s*"([^"]+)"/;
const MAX_TOKENS = 200;

function rememberConfirm(sessionID: string, output: string): void {
  if (!output.includes("NEEDS_CONFIRM")) return;
  const token = CONFIRM_TOKEN_RE.exec(output)?.[1];
  if (!token) return;
  confirmOwners.set(token, sessionID);
  const oldest = confirmOwners.keys().next().value;
  if (confirmOwners.size > MAX_TOKENS && oldest !== undefined) confirmOwners.delete(oldest);
}

type WireToolPart = { type?: string; sessionID?: string; state?: { output?: string; error?: string } };

/** 旁路订阅事件流，只为登记 token；不转发、不改 SSE 的既有输出。 */
async function tapConfirms(): Promise<void> {
  const sub = await opencode.client.event.subscribe({});
  if (!sub.stream) return;
  for await (const raw of sub.stream) {
    const event = ((raw as { payload?: unknown }).payload ?? raw) as {
      properties?: { part?: WireToolPart };
    };
    const part = event.properties?.part;
    if (part?.type !== "tool" || !part.sessionID) continue;
    // MCP 的 isError 在 state.error 里；只读 output 会让 NEEDS_CONFIRM 的 token 登记不上，
    // 前端拿真 token 去 /api/confirm 必然 404（2026-11-26 真机）。
    const output = part.state?.output ?? part.state?.error;
    if (typeof output === "string") rememberConfirm(part.sessionID, output);
  }
}

void tapConfirms().catch((error: unknown) => {
  console.error("[confirm] token 登记流中断：", error instanceof Error ? error.message : error);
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
    voice: voice.info(),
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

    if (url.pathname === "/api/voice/health" && req.method === "GET") {
      json(res, 200, voice.info());
      return;
    }

    if (url.pathname === "/api/voice/asr" && req.method === "POST") {
      let body: { audio?: unknown; language?: unknown; enableItn?: unknown };
      try {
        body = JSON.parse((await readBody(req, VOICE_ASR_BODY_LIMIT)) || "{}") as typeof body;
      } catch (error) {
        return json(res, 400, {
          error: error instanceof Error && error.message === "请求体过大" ? "音频过大（上限 20MB）" : "请求体不是合法 JSON",
          code: "INVALID_BODY",
        });
      }
      const audio = typeof body.audio === "string" ? body.audio.trim() : "";
      if (!audio) return json(res, 400, { error: "缺少 audio", code: "INVALID_PARAMS" });
      try {
        const result = await voice.transcribe({
          audio,
          language: typeof body.language === "string" && body.language.trim() ? body.language.trim() : undefined,
          enableItn: typeof body.enableItn === "boolean" ? body.enableItn : undefined,
        });
        json(res, 200, { ok: true, ...result });
      } catch (error) {
        voiceError(res, error);
      }
      return;
    }

    if (url.pathname === "/api/voice/tts" && req.method === "POST") {
      let body: { text?: unknown; voice?: unknown; languageType?: unknown };
      try {
        body = JSON.parse((await readBody(req)) || "{}") as typeof body;
      } catch {
        return json(res, 400, { error: "请求体不是合法 JSON", code: "INVALID_BODY" });
      }
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) return json(res, 400, { error: "缺少 text", code: "INVALID_PARAMS" });
      try {
        const result = await voice.synthesize({
          text,
          voice: typeof body.voice === "string" && body.voice.trim() ? body.voice.trim() : undefined,
          languageType:
            typeof body.languageType === "string" && body.languageType.trim()
              ? body.languageType.trim()
              : undefined,
        });
        res.writeHead(200, {
          "content-type": result.contentType,
          "content-length": result.audio.byteLength,
          "cache-control": "no-store",
        });
        res.end(Buffer.from(result.audio));
      } catch (error) {
        voiceError(res, error);
      }
      return;
    }

    if (url.pathname === "/api/events" && req.method === "GET") {
      const sessionID = url.searchParams.get("sessionId");
      if (!sessionID) return json(res, 400, { error: "缺少 sessionId" });
      hub.handle(req, res, sessionID);
      return;
    }

    if (url.pathname === "/api/confirm" && req.method === "POST") {
      let body: { token?: unknown; params?: unknown };
      try {
        body = JSON.parse((await readBody(req)) || "{}") as typeof body;
      } catch {
        return json(res, 400, { error: "请求体不是合法 JSON" });
      }
      const token = typeof body.token === "string" ? body.token.trim() : "";
      if (!token) return json(res, 400, { error: "缺少 token" });

      const claimed = req.headers["x-confirm-session"];
      const sessionID = typeof claimed === "string" ? claimed.trim() : "";
      if (!sessionID) return json(res, 400, { error: "缺少 X-Confirm-Session" });

      const owner = confirmOwners.get(token);
      if (owner === undefined) return json(res, 404, { error: "token 无效、已过期或非本服务签发" });
      if (owner !== sessionID) return json(res, 403, { error: "token 不属于该会话" });

      const raw = body.params;
      if (raw !== undefined && (typeof raw !== "object" || raw === null || Array.isArray(raw))) {
        return json(res, 400, { error: "params 必须是对象" });
      }
      // 参数必须与确认时一致：runtime 用 paramsHash 校验，不一致会返回 INVALID_TOKEN
      const reply = await confirm(runtime, token, raw as Record<string, unknown> | undefined);
      // 一次性：执行完不论成败都作废，重放必须重新触发
      confirmOwners.delete(token);
      json(res, reply.ok ? 200 : 400, reply);
      return;
    }

    if (url.pathname === "/api/chat" && req.method === "POST") {
      const body = JSON.parse((await readBody(req)) || "{}") as {
        sessionId?: string;
        message?: string;
      };
      const message = body.message?.trim();
      if (!message) return json(res, 400, { error: "message 不能为空" });
      // 每次请求现读外置提示词与当前能力目录：改文件即可生效，不写进代码/构建产物
      let systemPrompt: string;
      try {
        systemPrompt = loadSystemPrompt();
      } catch (error) {
        return json(res, 500, { error: error instanceof Error ? error.message : String(error) });
      }

      const sessionId =
        body.sessionId ??
        (await opencode.client.session.create({ body: { title: "map-chat" } })).data?.id;
      if (!sessionId) return json(res, 500, { error: "session.create 未返回 id" });

      // promptAsync：立刻返回 sessionId，正文与工具轨迹全部走 SSE，前端不干等。
      // 本轮原话先塞进**同一个 runtime** 的白名单上下文，必须在把消息交给模型之前。
      // 同时落盘一份：子进程 MCP 模式（EXO_MCP_INPROC=0）靠它拿到同一份原话。
      runtime?.setTurnContext(message);
      fs.writeFileSync(TURN_CONTEXT_FILE, message, "utf8");
      const sent = await opencode.client.session.promptAsync({
        path: { id: sessionId },
        body: {
          parts: [{ type: "text", text: message }],
          model: { ...MODEL },
          system: systemPrompt,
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

server.listen(PORT, HOST, () => {
  console.log(`[map-chat-server] http://${HOST}:${PORT}`);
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
