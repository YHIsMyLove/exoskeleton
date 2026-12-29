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

/** 流式转写的会话参数（音频帧通过 push 持续追加）。 */
export interface VoiceStreamTranscribeInput {
  sampleRate: number;
  language?: string;
}

export interface VoiceStreamTranscribeHandlers {
  /** 识别过程中的实时/中间文本（会被后续结果覆盖，只用于字幕与提前打断）。 */
  onPartial?: (text: string) => void;
}

/**
 * 单次话轮的流式转写器：
 * - `push` 在说话过程中持续追加 PCM16 帧（不阻塞调用方）；
 * - `finish` 在客户端 VAD 判定说完后调用，返回整句最终文本；
 * - 返回空串或抛错时，网关回退到整段 `transcribe`。
 */
export interface VoiceStreamTranscriber {
  push(chunk: Uint8Array): void;
  finish(): Promise<string>;
  abort(): void;
}

export interface VoiceAdapter {
  info(): VoiceAdapterInfo;
  transcribe(input: VoiceTranscribeInput): Promise<string>;
  synthesize(input: VoiceSynthesizeInput): Promise<VoiceSynthesizeResult>;
  /** 可选：说话期间边传边识别；未实现时网关走整段转写。 */
  streamTranscribe?(
    input: VoiceStreamTranscribeInput,
    handlers?: VoiceStreamTranscribeHandlers,
  ): VoiceStreamTranscriber;
}
