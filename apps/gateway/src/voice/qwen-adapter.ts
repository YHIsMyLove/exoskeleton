/**
 * 千问语音 adapter：把 EXO Voice Protocol 的批量转写 / 合成调用翻译到 @exoskeleton/voice-qwen。
 * URL / 模型 / 音色全部由环境变量配置，自建 8101/8102 与 DashScope 共用同一条路径。
 */
import {
  bytesToBase64,
  pcm16ToWav,
  type VoiceAdapter,
  type VoiceAdapterInfo,
  type VoiceSynthesizeInput,
  type VoiceSynthesizeResult,
  type VoiceTranscribeInput,
} from "@exoskeleton/voice-core";
import {
  configFromEnv,
  createQwenVoice,
  type QwenVoice,
  type QwenVoiceConfig,
} from "@exoskeleton/voice-qwen";

export interface QwenVoiceAdapterOptions {
  env?: NodeJS.ProcessEnv;
  /** 测试注入用；缺省按 env 创建真实 QwenVoice。 */
  voice?: QwenVoice;
  /** ASR 识别语种；缺省 zh（与旧 voice-loop 行为一致）。 */
  language?: string;
}

export function createQwenVoiceAdapter(options: QwenVoiceAdapterOptions = {}): VoiceAdapter {
  const env = options.env ?? process.env;
  const config: QwenVoiceConfig = configFromEnv(env);
  const voice = options.voice ?? createQwenVoice(config);
  const language = options.language ?? "zh";

  return {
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
}
