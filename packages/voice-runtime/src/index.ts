/**
 * @exoskeleton/voice-runtime：语音 provider 组合根。
 *
 * 网关与后端只依赖本包的 `resolveVoiceAdapter(env)`，不直接装配任何具体厂商。
 * 与大模型配置方式一致： provider / URL / 模型 / 密钥全部由外部环境变量决定；
 * 还可通过 `EXO_VOICE_ADAPTER_MODULE` 或 `registerVoiceAdapter()` 注入全新语音实现。
 */
import type { VoiceAdapter } from "@exoskeleton/voice-core";
import {
  createVoiceAdapterFromEnv,
  registerVoiceAdapter,
  VOICE_ADAPTER_MODULE_ENV,
  VoiceFactoryError,
} from "@exoskeleton/voice-core/factory";
import { createQwenVoiceAdapter } from "@exoskeleton/voice-qwen";

let builtInRegistered = false;

/** 注册内置 provider（当前仅 qwen / dashscope 别名）；可被外部同名注册覆盖。 */
export function registerBuiltInVoiceProviders(): void {
  if (builtInRegistered) return;
  builtInRegistered = true;
  registerVoiceAdapter("qwen", (env) => createQwenVoiceAdapter({ env }));
  registerVoiceAdapter("dashscope", (env) => createQwenVoiceAdapter({ env }));
}

/** 按外部 env 解析语音 adapter；外部模块优先且完全绕过内置 provider。 */
export async function resolveVoiceAdapter(
  env: NodeJS.ProcessEnv = process.env,
): Promise<VoiceAdapter> {
  if (env[VOICE_ADAPTER_MODULE_ENV]?.trim()) {
    return createVoiceAdapterFromEnv(env);
  }
  registerBuiltInVoiceProviders();
  return createVoiceAdapterFromEnv(env);
}

/**
 * 语音 provider 解析失败时的降级 adapter：不阻塞网关/对话服务启动。
 * 握手仍可完成，但 info() 报 configured=false，ASR/TTS 调用给出明确原因。
 */
export function createUnavailableVoiceAdapter(provider: string, reason: string): VoiceAdapter {
  const fail = async (): Promise<never> => {
    throw new Error(`语音服务不可用：${reason}`);
  };
  return {
    info: () => ({
      provider,
      configured: false,
      asrModel: "",
      ttsModel: "",
      voice: "",
    }),
    transcribe: fail,
    synthesize: fail,
  };
}

/**
 * 永不抛错的解析入口：provider 配置错误（未知名称 / 外部模块加载失败）只降级，
 * 不影响其余功能；`onError` 用于记录一条告警。
 */
export async function resolveVoiceAdapterSafe(
  env: NodeJS.ProcessEnv = process.env,
  onError?: (error: VoiceFactoryError) => void,
): Promise<VoiceAdapter> {
  try {
    return await resolveVoiceAdapter(env);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (error instanceof VoiceFactoryError) onError?.(error);
    const provider = env.EXO_VOICE_PROVIDER?.trim() || "unavailable";
    return createUnavailableVoiceAdapter(provider, reason);
  }
}

export type {
  VoiceAdapter,
  VoiceAdapterInfo,
  VoiceStreamTranscribeHandlers,
  VoiceStreamTranscribeInput,
  VoiceStreamTranscriber,
  VoiceSynthesizeInput,
  VoiceSynthesizeResult,
  VoiceTranscribeInput,
} from "@exoskeleton/voice-core";
export type { VoiceAdapterFactory } from "@exoskeleton/voice-core/factory";
export {
  createVoiceAdapterFromEnv,
  listVoiceAdapters,
  registerVoiceAdapter,
  unregisterVoiceAdapter,
  VOICE_ADAPTER_MODULE_ENV,
  VOICE_PROVIDER_ENV,
  VoiceFactoryError,
  voiceProviderOf,
} from "@exoskeleton/voice-core/factory";
