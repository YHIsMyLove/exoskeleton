/**
 * 独立的语音 HTTP 路由（/api/voice/health|asr|tts）：
 * 只依赖注入的 VoiceAdapter，不依赖 opencode 是否就绪。
 * 网关和旧对话壳共用同一份实现，避免路由与鉴权各写一套。
 */
import type http from "node:http";
import { base64ToBytes } from "@exoskeleton/voice-core";
import type { VoiceAdapter } from "@exoskeleton/voice-runtime";
import { isAuthorized, readApiKeyHeader, resolveAuthPolicy } from "./security.js";

const VOICE_ASR_BODY_LIMIT = 20 * 1024 * 1024;

export interface VoiceRouteOptions {
  voice: VoiceAdapter;
  corsOrigins: readonly string[];
  /** 监听地址：非本机回环时按安全策略强制 X-API-Key（fail-closed）。 */
  host: string;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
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

function voiceError(res: http.ServerResponse, error: unknown): void {
  const record = error as { code?: unknown; status?: unknown; message?: unknown } | null;
  if (record && typeof record.code === "string" && typeof record.status === "number") {
    json(res, record.status, { error: String(record.message ?? error), code: record.code });
    return;
  }
  json(res, 500, { error: error instanceof Error ? error.message : String(error) });
}

/** 返回 (req, res, url) => Promise<boolean>：true 表示请求已被语音路由消费。 */
export function createVoiceRouteHandler(options: VoiceRouteOptions) {
  const { voice } = options;
  const corsSet = new Set(options.corsOrigins);
  // 构造期解析一次鉴权策略：非本机且无密钥时直接抛错（fail-closed），不带着裸奔配置起服务
  const auth = resolveAuthPolicy(options.host);

  return async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
  ): Promise<boolean> => {
    const p = url.pathname;
    if (p !== "/api/voice/health" && p !== "/api/voice/asr" && p !== "/api/voice/tts") {
      return false;
    }

    const origin = req.headers.origin;
    if (origin && corsSet.has(origin)) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("access-control-allow-headers", "content-type,x-confirm-session,x-api-key");
      res.setHeader("access-control-allow-methods", "GET,POST,OPTIONS");
      res.setHeader("vary", "origin");
    }
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return true;
    }
    if (!isAuthorized(auth, readApiKeyHeader(req.headers["x-api-key"]))) {
      json(res, 401, { error: "未授权：缺少或错误的 X-API-Key" });
      return true;
    }

    if (p === "/api/voice/health" && req.method === "GET") {
      json(res, 200, voice.info());
      return true;
    }

    if (p === "/api/voice/asr" && req.method === "POST") {
      let body: { audio?: unknown; sampleRate?: unknown };
      try {
        body = JSON.parse((await readBody(req, VOICE_ASR_BODY_LIMIT)) || "{}") as typeof body;
      } catch (error) {
        json(res, 400, {
          error:
            error instanceof Error && error.message === "请求体过大"
              ? "音频过大（上限 20MB）"
              : "请求体不是合法 JSON",
          code: "INVALID_BODY",
        });
        return true;
      }
      const audio = typeof body.audio === "string" ? body.audio.trim() : "";
      const payload = audio.includes(",") ? audio.slice(audio.indexOf(",") + 1) : audio;
      if (!payload) {
        json(res, 400, { error: "缺少 audio", code: "INVALID_PARAMS" });
        return true;
      }
      let pcm = base64ToBytes(payload);
      // 兼容旧调用方传 WAV：去掉 44 字节 RIFF 头，留下 PCM16 数据
      if (
        pcm.byteLength > 44 &&
        Buffer.from(pcm.subarray(0, 4)).toString("latin1") === "RIFF" &&
        Buffer.from(pcm.subarray(8, 12)).toString("latin1") === "WAVE"
      ) {
        pcm = pcm.subarray(44);
      }
      const sampleRate = Number(body.sampleRate) || 16_000;
      try {
        const text = await voice.transcribe({ audio: pcm, sampleRate });
        json(res, 200, { ok: true, text });
      } catch (error) {
        voiceError(res, error);
      }
      return true;
    }

    if (p === "/api/voice/tts" && req.method === "POST") {
      let body: { text?: unknown; voice?: unknown };
      try {
        body = JSON.parse((await readBody(req)) || "{}") as typeof body;
      } catch {
        json(res, 400, { error: "请求体不是合法 JSON", code: "INVALID_BODY" });
        return true;
      }
      const text = typeof body.text === "string" ? body.text.trim() : "";
      if (!text) {
        json(res, 400, { error: "缺少 text", code: "INVALID_PARAMS" });
        return true;
      }
      try {
        const result = await voice.synthesize({
          text,
          voice:
            typeof body.voice === "string" && body.voice.trim() ? body.voice.trim() : undefined,
        });
        res.writeHead(200, {
          "content-type": result.mimeType,
          "content-length": result.audio.byteLength,
          "cache-control": "no-store",
        });
        res.end(Buffer.from(result.audio));
      } catch (error) {
        voiceError(res, error);
      }
      return true;
    }

    return false;
  };
}
