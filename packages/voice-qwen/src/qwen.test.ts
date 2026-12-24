import { describe, expect, it } from "vitest";
import { configFromEnv, createQwenVoice, VoiceError, type VoiceFetch } from "./qwen.js";

const jsonResponse = (value: unknown, status = 200): Response =>
  new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });

function fakeFetch(handler: (url: string, init?: RequestInit) => Response) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl: VoiceFetch = async (url, init) => {
    calls.push({ url, init });
    return handler(url, init);
  };
  return { calls, fetchImpl };
}

describe("createQwenVoice / transcribe", () => {
  it("调用 OpenAI 兼容 chat/completions，带 Bearer Key 与 input_audio data URI", async () => {
    const fake = fakeFetch(() =>
      jsonResponse({
        request_id: "req-asr-1",
        choices: [{ message: { role: "assistant", content: "显示综合-POI图层" } }],
      }),
    );
    const voice = createQwenVoice({
      apiKey: "sk-test",
      baseUrl: "https://dashscope.example.com/",
      fetchImpl: fake.fetchImpl,
    });
    const result = await voice.transcribe({
      audio: "data:audio/webm;base64,AAAA",
      language: "zh",
      enableItn: true,
    });

    expect(result).toEqual({ text: "显示综合-POI图层", requestId: "req-asr-1" });
    expect(fake.calls[0]?.url).toBe(
      "https://dashscope.example.com/compatible-mode/v1/chat/completions",
    );
    const headers = fake.calls[0]?.init?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer sk-test");
    const body = JSON.parse(String(fake.calls[0]?.init?.body));
    expect(body.model).toBe("qwen3-asr-flash");
    expect(body.messages[0].content[0]).toEqual({
      type: "input_audio",
      input_audio: { data: "data:audio/webm;base64,AAAA" },
    });
    expect(body.asr_options).toEqual({ language: "zh", enable_itn: true });
  });

  it("未配置 Key 直接抛 VOICE_NOT_CONFIGURED，不发请求", async () => {
    const fake = fakeFetch(() => jsonResponse({}));
    const voice = createQwenVoice({ apiKey: "", fetchImpl: fake.fetchImpl });
    await expect(voice.transcribe({ audio: "data:audio/wav;base64,AA" })).rejects.toMatchObject({
      name: "VoiceError",
      code: "VOICE_NOT_CONFIGURED",
    });
    expect(fake.calls).toHaveLength(0);
  });

  it("上游 HTTP 错误保留状态码与可读信息", async () => {
    const fake = fakeFetch(() =>
      jsonResponse({ error: { message: "Invalid API-key provided." } }, 401),
    );
    const voice = createQwenVoice({ apiKey: "sk-bad", fetchImpl: fake.fetchImpl });
    await expect(voice.transcribe({ audio: "data:audio/wav;base64,AA" })).rejects.toMatchObject({
      code: "QWEN_VOICE_HTTP_ERROR",
      status: 401,
      message: expect.stringContaining("Invalid API-key"),
    });
  });

  it("返回空文本时明确报错，不伪装成功", async () => {
    const fake = fakeFetch(() => jsonResponse({ choices: [{ message: { content: "  " } }] }));
    const voice = createQwenVoice({ apiKey: "sk-test", fetchImpl: fake.fetchImpl });
    await expect(voice.transcribe({ audio: "data:audio/wav;base64,AA" })).rejects.toMatchObject({
      code: "QWEN_VOICE_EMPTY",
    });
  });
});

describe("createQwenVoice / synthesize", () => {
  it("走 DashScope multimodal-generation，下载 output.audio.url 返回音频字节", async () => {
    const audioBytes = new Uint8Array([1, 2, 3, 4]);
    const fake = fakeFetch((url) => {
      if (url.includes("multimodal-generation")) {
        return jsonResponse({
          request_id: "req-tts-1",
          output: { audio: { url: "https://cdn.example.com/a.wav", expires_at: 123 } },
        });
      }
      return new Response(audioBytes, { headers: { "content-type": "audio/wav" } });
    });
    const voice = createQwenVoice({
      apiKey: "sk-test",
      voice: "Cherry",
      fetchImpl: fake.fetchImpl,
    });
    const result = await voice.synthesize({ text: "你好" });

    expect(result.audio).toEqual(audioBytes);
    expect(result.contentType).toBe("audio/wav");
    expect(result.requestId).toBe("req-tts-1");
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]?.url).toBe(
      "https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation",
    );
    const body = JSON.parse(String(fake.calls[0]?.init?.body));
    expect(body).toEqual({
      model: "qwen3-tts-flash",
      input: { text: "你好", voice: "Cherry", language_type: "Chinese" },
    });
    // 下载音频 URL 不带 Authorization，避免把 Key 发给 CDN
    expect(
      (fake.calls[1]?.init?.headers as Record<string, string> | undefined)?.Authorization,
    ).toBeUndefined();
  });

  it("支持 output.audio.data 为 base64 的返回", async () => {
    const fake = fakeFetch(() =>
      jsonResponse({
        output: { audio: { data: Buffer.from([9, 8, 7]).toString("base64") } },
      }),
    );
    const voice = createQwenVoice({ apiKey: "sk-test", fetchImpl: fake.fetchImpl });
    const result = await voice.synthesize({
      text: "测试",
      voice: "Ethan",
      languageType: "Chinese",
    });
    expect(Array.from(result.audio)).toEqual([9, 8, 7]);
    const body = JSON.parse(String(fake.calls[0]?.init?.body));
    expect(body.input.voice).toBe("Ethan");
  });

  it("上游业务错误（status_code 非 200 且无 audio）报 QWEN_VOICE_BAD_RESPONSE", async () => {
    const fake = fakeFetch(() =>
      jsonResponse({
        status_code: 400,
        code: "InvalidParameter",
        message: "voice 不存在",
        output: {},
      }),
    );
    const voice = createQwenVoice({ apiKey: "sk-test", fetchImpl: fake.fetchImpl });
    await expect(voice.synthesize({ text: "测试" })).rejects.toMatchObject({
      code: "QWEN_VOICE_BAD_RESPONSE",
      message: expect.stringContaining("voice 不存在"),
    });
  });

  it("空文本不请求上游", async () => {
    const fake = fakeFetch(() => jsonResponse({}));
    const voice = createQwenVoice({ apiKey: "sk-test", fetchImpl: fake.fetchImpl });
    await expect(voice.synthesize({ text: "   " })).rejects.toBeInstanceOf(VoiceError);
    expect(fake.calls).toHaveLength(0);
  });
});

describe("configFromEnv", () => {
  it("读取默认模型/音色并允许环境变量覆盖，不暴露 Key 内容", () => {
    const defaults = configFromEnv({ DASHSCOPE_API_KEY: "sk-secret" });
    expect(defaults).toMatchObject({
      apiKey: "sk-secret",
      baseUrl: "https://dashscope.aliyuncs.com",
      asrModel: "qwen3-asr-flash",
      ttsModel: "qwen3-tts-flash",
      voice: "Cherry",
    });
    const custom = configFromEnv({
      DASHSCOPE_API_KEY: "sk-secret",
      DASHSCOPE_BASE_URL: "https://ws.cn-beijing.maas.aliyuncs.com",
      EXO_VOICE_ASR_MODEL: "qwen3-asr-flash-2026",
      EXO_VOICE_TTS_MODEL: "qwen3-tts-flash-2026",
      EXO_VOICE_TTS_VOICE: "Serena",
    });
    expect(custom).toMatchObject({
      baseUrl: "https://ws.cn-beijing.maas.aliyuncs.com",
      asrModel: "qwen3-asr-flash-2026",
      ttsModel: "qwen3-tts-flash-2026",
      voice: "Serena",
    });
  });
});
