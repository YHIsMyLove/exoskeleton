import http from "node:http";
import type { AddressInfo } from "node:net";
import type { VoiceAdapter } from "@exoskeleton/voice-core";
import { describe, expect, it } from "vitest";
import { createVoiceRouteHandler } from "./voice-http.js";

type Call = { pcm: Uint8Array; sampleRate: number };

function fakeVoice(calls: Call[] = []): VoiceAdapter {
  return {
    info: () => ({
      provider: "fake",
      configured: true,
      asrModel: "asr-x",
      ttsModel: "tts-x",
      voice: "v1",
    }),
    transcribe: async (input) => {
      calls.push({ pcm: input.audio, sampleRate: input.sampleRate });
      return "你好";
    },
    synthesize: async () => ({ audio: new Uint8Array([1, 2, 3]), mimeType: "audio/mpeg" }),
  };
}

async function listen(
  handler: ReturnType<typeof createVoiceRouteHandler>,
): Promise<{ base: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    void handler(req, res, url).then((handled) => {
      if (!handled) res.writeHead(404).end("not voice");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("createVoiceRouteHandler", () => {
  it("健康检查与 TTS/ASR 只依赖注入的 adapter，与非语音路径互不干扰", async () => {
    const calls: Call[] = [];
    const handler = createVoiceRouteHandler({
      voice: fakeVoice(calls),
      corsOrigins: ["http://localhost:5176"],
      host: "127.0.0.1",
    });
    const { base, close } = await listen(handler);
    try {
      const health = await fetch(`${base}/api/voice/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({ provider: "fake", configured: true });

      const tts = await fetch(`${base}/api/voice/tts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "放大地图" }),
      });
      expect(tts.status).toBe(200);
      expect(tts.headers.get("content-type")).toBe("audio/mpeg");
      expect(new Uint8Array(await tts.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));

      // WAV 头（44 字节）应被剥掉，只把 PCM16 送给 adapter
      const pcm = new Uint8Array([9, 8, 7]);
      const wav = new Uint8Array(44 + pcm.byteLength);
      wav.set(Buffer.from("RIFF"), 0);
      wav.set(Buffer.from("WAVE"), 8);
      wav.set(pcm, 44);
      const asr = await fetch(`${base}/api/voice/asr`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          audio: Buffer.from(wav).toString("base64"),
          sampleRate: 16000,
        }),
      });
      expect(asr.status).toBe(200);
      expect(await asr.json()).toEqual({ ok: true, text: "你好" });
      expect(calls).toHaveLength(1);
      expect(calls[0]?.sampleRate).toBe(16000);
      expect([...(calls[0]?.pcm ?? [])]).toEqual([9, 8, 7]);

      const other = await fetch(`${base}/api/chat`, { method: "POST", body: "{}" });
      expect(other.status).toBe(404);
    } finally {
      await close();
    }
  });

  it("非法请求体与缺参返回 400", async () => {
    const handler = createVoiceRouteHandler({
      voice: fakeVoice(),
      corsOrigins: [],
      host: "127.0.0.1",
    });
    const { base, close } = await listen(handler);
    try {
      const badJson = await fetch(`${base}/api/voice/asr`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{oops",
      });
      expect(badJson.status).toBe(400);
      expect(await badJson.json()).toMatchObject({ code: "INVALID_BODY" });

      const noText = await fetch(`${base}/api/voice/tts`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "   " }),
      });
      expect(noText.status).toBe(400);
      expect(await noText.json()).toMatchObject({ code: "INVALID_PARAMS" });
    } finally {
      await close();
    }
  });

  it("对外监听无密钥在构造期 fail-closed；配了密钥则强制校验 X-API-Key", async () => {
    expect(() =>
      createVoiceRouteHandler({ voice: fakeVoice(), corsOrigins: [], host: "0.0.0.0" }),
    ).toThrow(/EXO_SERVER_API_KEY/);

    const prev = process.env.EXO_SERVER_API_KEY;
    process.env.EXO_SERVER_API_KEY = "secret-test-key";
    try {
      const handler = createVoiceRouteHandler({
        voice: fakeVoice(),
        corsOrigins: [],
        host: "0.0.0.0",
      });
      const { base, close } = await listen(handler);
      try {
        const denied = await fetch(`${base}/api/voice/health`);
        expect(denied.status).toBe(401);
        const ok = await fetch(`${base}/api/voice/health`, {
          headers: { "x-api-key": "secret-test-key" },
        });
        expect(ok.status).toBe(200);
      } finally {
        await close();
      }
    } finally {
      if (prev === undefined) delete process.env.EXO_SERVER_API_KEY;
      else process.env.EXO_SERVER_API_KEY = prev;
    }
  });
});
