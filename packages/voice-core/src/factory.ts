/**
 * 语音 provider 工厂：与大模型一样由外部配置决定实现，不硬绑定任何厂商。
 *
 * 解析顺序：
 * 1. `EXO_VOICE_ADAPTER_MODULE`：外部 JS/TS 模块路径或包名，导出 `createVoiceAdapter(env)`；
 * 2. `EXO_VOICE_PROVIDER`：从已注册 provider 中选择（默认 qwen）；
 * 3. 运行时也可通过 `registerVoiceAdapter()` 注入自定义 provider（嵌入/测试场景）。
 *
 * 本包只定义契约与装配机制，不包含任何具体语音厂商实现。
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { VoiceAdapter } from "./adapter.js";

export type VoiceAdapterFactory = (env: NodeJS.ProcessEnv) => VoiceAdapter | Promise<VoiceAdapter>;

export const DEFAULT_VOICE_PROVIDER = "qwen";
export const VOICE_ADAPTER_MODULE_ENV = "EXO_VOICE_ADAPTER_MODULE";
export const VOICE_PROVIDER_ENV = "EXO_VOICE_PROVIDER";

export class VoiceFactoryError extends Error {
  constructor(
    message: string,
    readonly code: string = "VOICE_PROVIDER_UNAVAILABLE",
  ) {
    super(message);
    this.name = "VoiceFactoryError";
  }
}

const factories = new Map<string, VoiceAdapterFactory>();

export function registerVoiceAdapter(provider: string, factory: VoiceAdapterFactory): void {
  const key = provider.trim().toLowerCase();
  if (!key) throw new VoiceFactoryError("语音 provider 名称不能为空", "INVALID_VOICE_PROVIDER");
  factories.set(key, factory);
}

export function unregisterVoiceAdapter(provider: string): void {
  factories.delete(provider.trim().toLowerCase());
}

export function listVoiceAdapters(): string[] {
  return [...factories.keys()].sort();
}

export function voiceProviderOf(env: NodeJS.ProcessEnv = process.env): string {
  return (env.EXO_VOICE_PROVIDER?.trim() || DEFAULT_VOICE_PROVIDER).toLowerCase();
}

export function isVoiceAdapter(value: unknown): value is VoiceAdapter {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.info === "function" &&
    typeof candidate.transcribe === "function" &&
    typeof candidate.synthesize === "function"
  );
}

function moduleSpecifier(spec: string): string {
  if (spec.startsWith("file:")) return spec;
  if (spec.startsWith(".") || spec.includes("/") || spec.includes("\\")) {
    return pathToFileURL(resolve(spec)).href;
  }
  return spec;
}

/** 外部模块可导出 createVoiceAdapter（推荐）、createAdapter 或 default 工厂函数。 */
async function loadExternalFactory(spec: string): Promise<VoiceAdapterFactory> {
  let moduleExports: Record<string, unknown>;
  try {
    moduleExports = (await import(moduleSpecifier(spec))) as Record<string, unknown>;
  } catch (error) {
    throw new VoiceFactoryError(
      `加载外部语音 adapter 模块失败（${spec}）：${error instanceof Error ? error.message : String(error)}`,
      "VOICE_ADAPTER_MODULE_LOAD_FAILED",
    );
  }
  const factory =
    moduleExports.createVoiceAdapter ?? moduleExports.createAdapter ?? moduleExports.default;
  if (typeof factory !== "function") {
    throw new VoiceFactoryError(
      `外部语音 adapter 模块 ${spec} 必须导出 createVoiceAdapter(env) 工厂函数`,
      "VOICE_ADAPTER_MODULE_INVALID",
    );
  }
  return factory as VoiceAdapterFactory;
}

export async function createVoiceAdapterFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Promise<VoiceAdapter> {
  const moduleSpec = env[VOICE_ADAPTER_MODULE_ENV]?.trim();
  const factory = moduleSpec
    ? await loadExternalFactory(moduleSpec)
    : factories.get(voiceProviderOf(env));

  if (!factory) {
    throw new VoiceFactoryError(
      `未知的语音 provider "${voiceProviderOf(env)}"；已注册：${listVoiceAdapters().join(", ") || "无"}。` +
        `可设 ${VOICE_ADAPTER_MODULE_ENV} 指向外部模块，或调用 registerVoiceAdapter() 注册。`,
      "VOICE_PROVIDER_UNKNOWN",
    );
  }

  const adapter = await factory(env);
  if (!isVoiceAdapter(adapter)) {
    throw new VoiceFactoryError(
      `语音 provider 工厂返回的实例不符合 VoiceAdapter 契约（需要 info / transcribe / synthesize）`,
      "VOICE_ADAPTER_INVALID",
    );
  }
  return adapter;
}
