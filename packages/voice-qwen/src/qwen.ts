/**
 * 通义千问语音能力（Qwen3-ASR-Flash + Qwen3-TTS-Flash），纯函数 + 注入 fetch。
 *
 * - ASR：OpenAI 兼容 `/compatible-mode/v1/chat/completions`，content 传 `input_audio` data URI；
 * - TTS：DashScope 原生 `/api/v1/services/aigc/multimodal-generation/generation`，
 *   返回 `output.audio.url`（或 base64 `output.audio.data`），再下载成音频字节。
 *
 * Key 只由调用方注入（环境变量 DASHSCOPE_API_KEY），本文件不读环境变量、不写日志。
 */

export type VoiceFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface QwenVoiceConfig {
  apiKey: string;
  /** DashScope 根地址，默认 https://dashscope.aliyuncs.com */
  baseUrl?: string;
  /** 可选直接覆盖完整端点（业务空间专属域名时用） */
  asrUrl?: string;
  ttsUrl?: string;
  asrModel?: string;
  ttsModel?: string;
  /** 实时识别模型，默认 qwen3-asr-flash-realtime */
  asrRealtimeModel?: string;
  /** 可选直接覆盖实时识别 WebSocket 地址 */
  asrRealtimeUrl?: string;
  /** TTS 默认音色，如 Cherry / Ethan / Serena */
  voice?: string;
  fetchImpl?: VoiceFetch;
  timeoutMs?: number;
}

export interface QwenVoiceInfo {
  provider: "qwen";
  configured: boolean;
  asrModel: string;
  ttsModel: string;
  voice: string;
  baseUrl: string;
}

export interface TranscribeInput {
  /** 公网 URL 或 data:<mime>;base64,<data> */
  audio: string;
  /** 识别语种，如 zh / en；不传由模型自动判断 */
  language?: string;
  enableItn?: boolean;
}

export interface TranscribeResult {
  text: string;
  requestId?: string;
}

export interface SynthesizeInput {
  text: string;
  voice?: string;
  languageType?: string;
}

export interface SynthesizeResult {
  audio: Uint8Array;
  contentType: string;
  requestId?: string;
  url?: string;
}

export interface QwenVoice {
  info(): QwenVoiceInfo;
  transcribe(input: TranscribeInput, signal?: AbortSignal): Promise<TranscribeResult>;
  synthesize(input: SynthesizeInput, signal?: AbortSignal): Promise<SynthesizeResult>;
}

export class VoiceError extends Error {
  readonly code: string;
  readonly status?: number;

  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = "VoiceError";
    this.code = code;
    this.status = status;
  }
}

const DEFAULT_BASE_URL = "https://dashscope.aliyuncs.com";
const DEFAULT_ASR_MODEL = "qwen3-asr-flash";
const DEFAULT_TTS_MODEL = "qwen3-tts-flash";
const DEFAULT_VOICE = "Cherry";
const DEFAULT_TIMEOUT_MS = 60_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function readMessage(value: unknown): string {
  if (!isRecord(value)) return "";
  const message = value.message ?? value.error;
  if (typeof message === "string") return message;
  if (isRecord(message)) return readMessage(message);
  return "";
}

function withTimeout(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; dispose: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("请求超时")), timeoutMs);
  const onAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    dispose: () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    },
  };
}

function extractAsrText(payload: unknown): string {
  if (!isRecord(payload)) return "";
  const choices = payload.choices;
  if (!Array.isArray(choices) || choices.length === 0) return "";
  const first = choices[0];
  if (!isRecord(first) || !isRecord(first.message)) return "";
  const content = first.message.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => (isRecord(part) && typeof part.text === "string" ? part.text : ""))
      .join("")
      .trim();
  }
  return "";
}

function decodeBase64(data: string): Uint8Array {
  return new Uint8Array(Buffer.from(data, "base64"));
}

export function createQwenVoice(config: QwenVoiceConfig): QwenVoice {
  const baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const asrUrl = config.asrUrl ?? `${baseUrl}/compatible-mode/v1/chat/completions`;
  const ttsUrl =
    config.ttsUrl ?? `${baseUrl}/api/v1/services/aigc/multimodal-generation/generation`;
  const asrModel = config.asrModel ?? DEFAULT_ASR_MODEL;
  const ttsModel = config.ttsModel ?? DEFAULT_TTS_MODEL;
  const voice = config.voice ?? DEFAULT_VOICE;
  const fetchImpl: VoiceFetch = config.fetchImpl ?? ((url, init) => fetch(url, init));
  const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const apiKey = config.apiKey.trim();

  function ensureKey(): void {
    if (!apiKey) {
      throw new VoiceError(
        "VOICE_NOT_CONFIGURED",
        "语音服务未配置：请设置环境变量 EXO_VOICE_API_KEY（或 DASHSCOPE_API_KEY）",
        503,
      );
    }
  }

  async function postJson(
    url: string,
    body: unknown,
    signal: AbortSignal | undefined,
  ): Promise<{ res: Response; payload: unknown; raw: string }> {
    const guard = withTimeout(signal, timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: guard.signal,
      });
      const raw = await res.text();
      let payload: unknown = null;
      try {
        payload = raw ? JSON.parse(raw) : null;
      } catch {
        payload = null;
      }
      if (!res.ok) {
        const message = readMessage(payload) || raw.slice(0, 300) || `HTTP ${res.status}`;
        throw new VoiceError(
          "QWEN_VOICE_HTTP_ERROR",
          `通义千问语音接口返回 ${res.status}：${message}`,
          res.status,
        );
      }
      return { res, payload, raw };
    } finally {
      guard.dispose();
    }
  }

  async function transcribe(
    input: TranscribeInput,
    signal?: AbortSignal,
  ): Promise<TranscribeResult> {
    ensureKey();
    const audio = input.audio.trim();
    if (!audio) throw new VoiceError("INVALID_PARAMS", "缺少 audio（音频 URL 或 data URI）", 400);
    const asrOptions: Record<string, unknown> = {};
    if (input.language) asrOptions.language = input.language;
    if (input.enableItn !== undefined) asrOptions.enable_itn = input.enableItn;
    const body: Record<string, unknown> = {
      model: asrModel,
      messages: [
        {
          role: "user",
          content: [{ type: "input_audio", input_audio: { data: audio } }],
        },
      ],
      stream: false,
    };
    if (Object.keys(asrOptions).length > 0) body.asr_options = asrOptions;

    const { payload } = await postJson(asrUrl, body, signal);
    const text = extractAsrText(payload);
    if (!text) {
      throw new VoiceError("QWEN_VOICE_EMPTY", "语音识别返回为空（可能没有检测到说话）", 502);
    }
    const requestId =
      isRecord(payload) && typeof payload.request_id === "string" ? payload.request_id : undefined;
    return requestId ? { text, requestId } : { text };
  }

  async function downloadAudio(
    url: string,
    signal: AbortSignal | undefined,
  ): Promise<{ audio: Uint8Array; contentType: string }> {
    const guard = withTimeout(signal, timeoutMs);
    try {
      const res = await fetchImpl(url, { signal: guard.signal });
      if (!res.ok) {
        throw new VoiceError(
          "QWEN_VOICE_AUDIO_DOWNLOAD",
          `下载合成音频失败：HTTP ${res.status}`,
          res.status,
        );
      }
      const contentType = res.headers.get("content-type") || "audio/wav";
      const audio = new Uint8Array(await res.arrayBuffer());
      return { audio, contentType };
    } finally {
      guard.dispose();
    }
  }

  async function synthesize(
    input: SynthesizeInput,
    signal?: AbortSignal,
  ): Promise<SynthesizeResult> {
    ensureKey();
    const text = input.text.trim();
    if (!text) throw new VoiceError("INVALID_PARAMS", "缺少 text", 400);
    const body = {
      model: ttsModel,
      input: {
        text,
        voice: input.voice ?? voice,
        language_type: input.languageType ?? "Chinese",
      },
    };
    const { payload } = await postJson(ttsUrl, body, signal);
    if (!isRecord(payload) || !isRecord(payload.output)) {
      throw new VoiceError("QWEN_VOICE_BAD_RESPONSE", "语音合成返回格式异常：缺少 output", 502);
    }
    const output = payload.output;
    const audioField = isRecord(output.audio) ? output.audio : null;
    const url = audioField && typeof audioField.url === "string" ? audioField.url : undefined;
    const data = audioField && typeof audioField.data === "string" ? audioField.data : undefined;
    const requestId = typeof payload.request_id === "string" ? payload.request_id : undefined;

    if (url) {
      const downloaded = await downloadAudio(url, signal);
      return {
        audio: downloaded.audio,
        contentType: downloaded.contentType,
        requestId,
        url,
      };
    }
    if (data) {
      return {
        audio: decodeBase64(data),
        contentType: "audio/wav",
        requestId,
      };
    }
    throw new VoiceError(
      "QWEN_VOICE_BAD_RESPONSE",
      `语音合成返回缺少音频：${readMessage(payload) || "output.audio 为空"}`,
      502,
    );
  }

  return {
    info: () => ({
      provider: "qwen",
      configured: Boolean(apiKey),
      asrModel,
      ttsModel,
      voice,
      baseUrl,
    }),
    transcribe,
    synthesize,
  };
}

/** 从环境变量读配置（只读不打印 Key）。 */
export function configFromEnv(env: NodeJS.ProcessEnv = process.env): QwenVoiceConfig {
  const apiKey =
    env.EXO_VOICE_API_KEY ??
    env.DASHSCOPE_API_KEY ??
    env.QWEN_VOICE_API_KEY ??
    env.QWEN_API_KEY ??
    "";
  return {
    apiKey,
    baseUrl: env.DASHSCOPE_BASE_URL ?? env.EXO_VOICE_BASE_URL ?? DEFAULT_BASE_URL,
    asrUrl: env.EXO_VOICE_ASR_URL || undefined,
    ttsUrl: env.EXO_VOICE_TTS_URL || undefined,
    asrModel: env.EXO_VOICE_ASR_MODEL ?? DEFAULT_ASR_MODEL,
    ttsModel: env.EXO_VOICE_TTS_MODEL ?? DEFAULT_TTS_MODEL,
    ...(env.EXO_VOICE_ASR_REALTIME_MODEL
      ? { asrRealtimeModel: env.EXO_VOICE_ASR_REALTIME_MODEL }
      : {}),
    ...(env.EXO_VOICE_ASR_REALTIME_URL ? { asrRealtimeUrl: env.EXO_VOICE_ASR_REALTIME_URL } : {}),
    voice: env.EXO_VOICE_TTS_VOICE ?? DEFAULT_VOICE,
    timeoutMs: Number(env.EXO_VOICE_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS,
  };
}
