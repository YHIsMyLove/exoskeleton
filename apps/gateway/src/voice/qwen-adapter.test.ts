import type { QwenVoice, SynthesizeInput, TranscribeInput } from "@exoskeleton/voice-qwen";
import { describe, expect, it } from "vitest";
import { createQwenVoiceAdapter } from "./qwen-adapter.js";

interface Calls {
  transcribe: TranscribeInput[];
  synthesize: Array<{ input: SynthesizeInput; signal?: AbortSignal }>;
}

function fakeVoice(calls: Calls): QwenVoice {
  return {
    info: () => ({
      provider: "qwen",
      configured: true,
      asrModel: "qwen3-asr-flash",
      ttsModel: "qwen3-tts-flash",
      voice: "Cherry",
      baseUrl: "https://example.test",
    }),
    transcribe: async (input) => {
      calls.transcribe.push(input);
      return { text: "  定位到北京  " };
    },
    synthesize: async (input, signal) => {
      calls.synthesize.push({ input, ...(signal === undefined ? {} : { signal }) });
      return { audio: new Uint8Array([9, 8, 7]), contentType: "audio/wav" };
    },
  };
}

describe("QwenVoiceAdapter", () => {
  it("PCM 转 WAV data URL 后调 transcribe，并去除首尾空白", async () => {
    const calls: Calls = { transcribe: [], synthesize: [] };
    const adapter = createQwenVoiceAdapter({ voice: fakeVoice(calls) });
    const text = await adapter.transcribe({
      audio: new Uint8Array([1, 2, 3, 4]),
      sampleRate: 16_000,
    });
    expect(text).toBe("定位到北京");
    const input = calls.transcribe[0] as TranscribeInput;
    expect(input.language).toBe("zh");
    expect(input.enableItn).toBe(true);
    expect(input.audio.startsWith("data:audio/wav;base64,")).toBe(true);
    const wav = Buffer.from(input.audio.split(",")[1] ?? "", "base64");
    expect(wav.subarray(0, 4).toString("latin1")).toBe("RIFF");
    expect(wav.subarray(44).toString("hex")).toBe("01020304");
  });

  it("synthesize 透传 voice 与取消信号，并返回统一结果", async () => {
    const calls: Calls = { transcribe: [], synthesize: [] };
    const adapter = createQwenVoiceAdapter({ voice: fakeVoice(calls) });
    const controller = new AbortController();
    const result = await adapter.synthesize({
      text: "好的",
      voice: "Ethan",
      signal: controller.signal,
    });
    expect(result).toEqual({ audio: new Uint8Array([9, 8, 7]), mimeType: "audio/wav" });
    expect(calls.synthesize[0]?.input).toMatchObject({ text: "好的", voice: "Ethan" });
    expect(calls.synthesize[0]?.signal).toBe(controller.signal);
  });

  it("info 映射统一字段", () => {
    const calls: Calls = { transcribe: [], synthesize: [] };
    const adapter = createQwenVoiceAdapter({ voice: fakeVoice(calls) });
    expect(adapter.info()).toEqual({
      provider: "qwen",
      configured: true,
      asrModel: "qwen3-asr-flash",
      ttsModel: "qwen3-tts-flash",
      voice: "Cherry",
    });
  });
});
