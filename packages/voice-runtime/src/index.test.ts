import { describe, expect, it } from "vitest";
import { resolveVoiceAdapter, resolveVoiceAdapterSafe, VoiceFactoryError } from "./index.js";

describe("voice-runtime 外部装配", () => {
  it("默认 provider 是 qwen，配置从 env 读入（无密钥时 configured=false）", async () => {
    const adapter = await resolveVoiceAdapter({
      EXO_VOICE_API_KEY: "",
      EXO_VOICE_ASR_MODEL: "my-asr",
      EXO_VOICE_TTS_MODEL: "my-tts",
    });
    expect(adapter.info()).toMatchObject({
      provider: "qwen",
      configured: false,
      asrModel: "my-asr",
      ttsModel: "my-tts",
    });
  });

  it("EXO_VOICE_PROVIDER 选择已注册 provider，未知值报错", async () => {
    const adapter = await resolveVoiceAdapter({
      EXO_VOICE_PROVIDER: "dashscope",
      EXO_VOICE_API_KEY: "",
    });
    expect(adapter.info().configured).toBe(false);
    await expect(
      resolveVoiceAdapter({ EXO_VOICE_PROVIDER: "unknown-vendor" }),
    ).rejects.toBeInstanceOf(VoiceFactoryError);
  });

  it("配置错误时安全入口降级为 configured=false 而不抛错", async () => {
    const errors: string[] = [];
    const adapter = await resolveVoiceAdapterSafe(
      { EXO_VOICE_PROVIDER: "unknown-vendor" },
      (error) => errors.push(error.code),
    );
    expect(adapter.info()).toMatchObject({ provider: "unknown-vendor", configured: false });
    expect(errors).toEqual(["VOICE_PROVIDER_UNKNOWN"]);
    await expect(
      adapter.transcribe({ audio: new Uint8Array(), sampleRate: 16000 }),
    ).rejects.toThrow(/语音服务不可用/);
  });
});
