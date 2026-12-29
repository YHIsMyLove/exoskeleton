import http from "node:http";
import type { AddressInfo } from "node:net";
import type { VoiceAdapter } from "@exoskeleton/voice-core";
import { describe, expect, it } from "vitest";
import { createChatApp } from "./app.js";
import type { Opencode } from "./opencode.js";

const voice: VoiceAdapter = {
  info: () => ({
    provider: "fake",
    configured: true,
    asrModel: "asr-x",
    ttsModel: "tts-x",
    voice: "v1",
  }),
  transcribe: async () => "",
  synthesize: async () => ({ audio: new Uint8Array(), mimeType: "audio/mpeg" }),
};

function fakeOpencode(): { opencode: Opencode; subscribeCalls: () => number } {
  let subscribeCalls = 0;
  const client = {
    event: {
      subscribe: async () => {
        subscribeCalls += 1;
        return { stream: (async function* () {})() };
      },
    },
    mcp: { status: async () => ({ data: {} }) },
    session: {
      create: async () => ({ data: { id: "ses-1" } }),
      promptAsync: async () => ({}),
    },
  };
  return {
    opencode: {
      client: client as unknown as Opencode["client"],
      url: "http://127.0.0.1:1",
      close: () => {},
    },
    subscribeCalls: () => subscribeCalls,
  };
}

async function listen(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    base: `http://127.0.0.1:${port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("createChatApp legacyApi 开关", () => {
  it("默认关闭旧对话接口：不建常驻事件流，隐藏路由返回 404，健康/语音仍可用", async () => {
    const { opencode, subscribeCalls } = fakeOpencode();
    const app = await createChatApp(opencode, { voice });
    const { base, close } = await listen(app.handler);
    try {
      // 给 fire-and-forget 的 pump/tapConfirms 一点时间暴露问题
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(subscribeCalls()).toBe(0);

      const chat = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "hi" }),
      });
      expect(chat.status).toBe(404);
      expect(await chat.json()).toMatchObject({ error: expect.stringContaining("EXO_LEGACY_API") });

      const confirm = await fetch(`${base}/api/confirm`, { method: "POST", body: "{}" });
      expect(confirm.status).toBe(404);

      const health = await fetch(`${base}/api/health`);
      expect(health.status).toBe(503);
      expect(await health.json()).toMatchObject({ ready: false, sseClients: 0 });

      const voiceHealth = await fetch(`${base}/api/voice/health`);
      expect(voiceHealth.status).toBe(200);
      expect(await voiceHealth.json()).toMatchObject({ provider: "fake", configured: true });
    } finally {
      await close();
    }
  });

  it("legacyApi=true 时保留旧对话链路并订阅事件流", async () => {
    const { opencode, subscribeCalls } = fakeOpencode();
    const app = await createChatApp(opencode, { voice, legacyApi: true });
    const { base, close } = await listen(app.handler);
    try {
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(subscribeCalls()).toBeGreaterThanOrEqual(2);

      const chat = await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message: "hi" }),
      });
      expect(chat.status).toBe(200);
      expect(await chat.json()).toEqual({ sessionId: "ses-1" });
    } finally {
      await close();
    }
  });
});
