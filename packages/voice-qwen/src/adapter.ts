/**
 * 把千问 ASR/TTS 客户端适配成统一的 VoiceAdapter；URL / 模型 / 音色 / 密钥全部由 env 提供，
 * 与大模型接入方式一致。本包只负责这一种 provider，装配由 @exoskeleton/voice-runtime 决定。
 */
import {
  bytesToBase64,
  pcm16ToWav,
  type VoiceAdapter,
  type VoiceAdapterInfo,
  type VoiceStreamTranscribeHandlers,
  type VoiceStreamTranscribeInput,
  type VoiceStreamTranscriber,
  type VoiceSynthesizeInput,
  type VoiceSynthesizeResult,
  type VoiceTranscribeInput,
} from "@exoskeleton/voice-core";
import { configFromEnv, createQwenVoice, type QwenVoice, type QwenVoiceConfig } from "./qwen.js";
import {
  createQwenRealtimeTranscriber,
  DEFAULT_REALTIME_ASR_MODEL,
  type RealtimeSocket,
} from "./realtime.js";

export interface QwenVoiceAdapterOptions {
  env?: NodeJS.ProcessEnv;
  /** 测试注入用；缺省按 env 创建真实 QwenVoice。 */
  voice?: QwenVoice;
  /** ASR 识别语种；缺省 zh。 */
  language?: string;
  /** 测试注入：自定义实时识别 socket 工厂；缺省用真实 ws。 */
  realtimeSocketFactory?: (url: string, headers: Record<string, string>) => RealtimeSocket;
}

export function createQwenVoiceAdapter(options: QwenVoiceAdapterOptions = {}): VoiceAdapter {
  const env = options.env ?? process.env;
  const config: QwenVoiceConfig = configFromEnv(env);
  const voice = options.voice ?? createQwenVoice(config);
  const language = options.language ?? "zh";

  const adapter: VoiceAdapter = {
    info(): VoiceAdapterInfo {
      const current = voice.info();
      return {
        provider: current.provider,
        configured: current.configured,
        asrModel: current.asrModel,
        ttsModel: current.ttsModel,
        voice: current.voice,
      };
    },

    async transcribe(input: VoiceTranscribeInput): Promise<string> {
      const wav = pcm16ToWav(input.audio, input.sampleRate);
      const audio = `data:audio/wav;base64,${bytesToBase64(wav)}`;
      const result = await voice.transcribe({
        audio,
        language,
        enableItn: true,
      });
      return result.text.trim();
    },

    async synthesize(input: VoiceSynthesizeInput): Promise<VoiceSynthesizeResult> {
      const result = await voice.synthesize(
        {
          text: input.text,
          ...(input.voice === undefined ? {} : { voice: input.voice }),
        },
        input.signal,
      );
      return { audio: result.audio, mimeType: result.contentType };
    },
  };

  // 实时流式识别默认启用（EXO_VOICE_ASR_REALTIME=0 可关闭，回到整段转写）。
  if (env.EXO_VOICE_ASR_REALTIME !== "0" && voice.info().configured) {
    adapter.streamTranscribe = (
      input: VoiceStreamTranscribeInput,
      handlers: VoiceStreamTranscribeHandlers = {},
    ): VoiceStreamTranscriber =>
      createQwenRealtimeTranscriber(
        {
          apiKey: config.apiKey,
          baseUrl: config.baseUrl,
          ...(config.asrRealtimeUrl === undefined ? {} : { realtimeUrl: config.asrRealtimeUrl }),
          model: config.asrRealtimeModel ?? DEFAULT_REALTIME_ASR_MODEL,
          language,
          ...(options.realtimeSocketFactory === undefined
            ? {}
            : { socketFactory: options.realtimeSocketFactory }),
        },
        input,
        handlers,
      );
  }

  return adapter;
}
