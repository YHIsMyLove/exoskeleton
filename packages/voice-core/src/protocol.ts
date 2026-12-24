/**
 * EXO Voice Protocol：浏览器 ↔ 网关 `/voice` WebSocket 的唯一标准。
 *
 * 设计原则：
 * - 浏览器只认这套事件；底层是千问、豆包还是自建实时模型由服务端 adapter 翻译。
 * - 控制事件走 JSON 文本帧，音频走二进制帧（PCM16 little-endian 单声道）。
 * - utteranceId 由浏览器本地 VAD 跨 `input.speech_started` / `input.speech_ended` 对齐。
 */

export const VOICE_PCM_FORMAT = "pcm16" as const;
/** 上行音频固定 16k 单声道 PCM16；与常见流式语音服务一致。 */
export const VOICE_TARGET_SAMPLE_RATE = 16_000;

export interface VoiceAudioConfig {
  format: typeof VOICE_PCM_FORMAT;
  sampleRate: number;
}

export type VoiceClientMessage =
  | {
      type: "session.start";
      audio: VoiceAudioConfig;
      tts: boolean;
      locale?: string;
    }
  | { type: "input.speech_started"; utteranceId: string }
  | { type: "input.speech_ended"; utteranceId: string }
  | { type: "tts.speak"; id: string; text: string; voice?: string }
  | { type: "tts.cancel"; id?: string }
  | { type: "session.stop" };

export interface VoiceReadyInfo {
  provider: string;
  configured: boolean;
  asrModel: string;
  ttsModel: string;
  voice: string;
}

export type VoiceServerMessage =
  | ({ type: "session.ready" } & VoiceReadyInfo)
  | { type: "asr.partial"; utteranceId: string; text: string }
  | { type: "asr.final"; utteranceId: string; text: string }
  | { type: "tts.audio"; id: string; mimeType: string; data: string }
  | { type: "tts.done"; id: string }
  | { type: "tts.cancelled"; id: string }
  | {
      type: "error";
      code: string;
      message: string;
      utteranceId?: string;
      requestId?: string;
    };

export function isVoiceClientMessage(value: unknown): value is VoiceClientMessage {
  if (typeof value !== "object" || value === null) return false;
  const type = (value as { type?: unknown }).type;
  return (
    type === "session.start" ||
    type === "input.speech_started" ||
    type === "input.speech_ended" ||
    type === "tts.speak" ||
    type === "tts.cancel" ||
    type === "session.stop"
  );
}
