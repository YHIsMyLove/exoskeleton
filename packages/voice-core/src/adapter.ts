/**
 * 服务端语音 adapter 契约。
 *
 * 网关 `/voice` 只依赖本接口；千问 / 豆包 / 自建 / 第三方实时语音都通过 adapter 接入，
 * 对外统一翻译成 EXO Voice Protocol。
 */

export interface VoiceAdapterInfo {
  provider: string;
  configured: boolean;
  asrModel: string;
  ttsModel: string;
  voice: string;
}

export interface VoiceTranscribeInput {
  /** PCM16 little-endian 单声道音频帧。 */
  audio: Uint8Array;
  sampleRate: number;
}

export interface VoiceSynthesizeInput {
  text: string;
  voice?: string;
  signal?: AbortSignal;
}

export interface VoiceSynthesizeResult {
  audio: Uint8Array;
  mimeType: string;
}

export interface VoiceAdapter {
  info(): VoiceAdapterInfo;
  transcribe(input: VoiceTranscribeInput): Promise<string>;
  synthesize(input: VoiceSynthesizeInput): Promise<VoiceSynthesizeResult>;
}
