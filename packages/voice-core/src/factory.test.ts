import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { VoiceAdapter } from "./adapter.js";
import {
  createVoiceAdapterFromEnv,
  listVoiceAdapters,
  registerVoiceAdapter,
  unregisterVoiceAdapter,
  VoiceFactoryError,
  voiceProviderOf,
} from "./factory.js";

const stub: VoiceAdapter = {
  info: () => ({
    provider: "stub",
    configured: true,
    asrModel: "asr",
    ttsModel: "tts",
    voice: "v",
  }),
  transcribe: async () => "ok",
  synthesize: async () => ({ audio: new Uint8Array([1]), mimeType: "audio/wav" }),
};

describe("voice-core provider 工厂", () => {
  it("provider 由外部 env 决定，未设置时回落默认 qwen", () => {
    expect(voiceProviderOf({})).toBe("qwen");
    expect(voiceProviderOf({ EXO_VOICE_PROVIDER: " DouBao " })).toBe("doubao");
  });

  it("支持运行时注册并按 provider 解析，忽略大小写", async () => {
    registerVoiceAdapter("custom-one", () => stub);
    try {
      expect(listVoiceAdapters()).toContain("custom-one");
      const adapter = await createVoiceAdapterFromEnv({ EXO_VOICE_PROVIDER: "CUSTOM-ONE" });
      expect(adapter.info().provider).toBe("stub");
    } finally {
      unregisterVoiceAdapter("custom-one");
    }
  });

  it("未知 provider 给出可操作错误", async () => {
    await expect(
      createVoiceAdapterFromEnv({ EXO_VOICE_PROVIDER: "missing" }),
    ).rejects.toMatchObject({
      code: "VOICE_PROVIDER_UNKNOWN",
    });
  });

  it("EXO_VOICE_ADAPTER_MODULE 可从外部文件注入任意 adapter", async () => {
    const dir = mkdtempSync(join(tmpdir(), "exo-voice-adapter-"));
    const file = join(dir, "adapter.mjs");
    writeFileSync(
      file,
      `export function createVoiceAdapter(env) {
        return {
          info: () => ({ provider: env.EXO_EXTERNAL_TAG || "external", configured: true, asrModel: "a", ttsModel: "t", voice: "v" }),
          transcribe: async () => "from-external",
          synthesize: async () => ({ audio: new Uint8Array([2]), mimeType: "audio/wav" }),
        };
      }`,
      "utf8",
    );
    try {
      const adapter = await createVoiceAdapterFromEnv({
        EXO_VOICE_ADAPTER_MODULE: file,
        EXO_EXTERNAL_TAG: "my-vendor",
      });
      expect(adapter.info().provider).toBe("my-vendor");
      expect(await adapter.transcribe({ audio: new Uint8Array([1]), sampleRate: 16000 })).toBe(
        "from-external",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("外部模块不符合契约或加载失败时给出明确错误", async () => {
    await expect(
      createVoiceAdapterFromEnv({ EXO_VOICE_ADAPTER_MODULE: "./not-exists-exo-voice.mjs" }),
    ).rejects.toBeInstanceOf(VoiceFactoryError);
  });
});
