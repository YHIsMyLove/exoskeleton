/**
 * @exoskeleton/ui-vue：ExoChat / ExoVoiceBar 视图 + useExoChat 绑定。
 * 同时转出 ui-core 的公共类型/工具，宿主只需依赖这一个包也能写扩展。
 */
import "./theme.css";

export * from "@exoskeleton/ui-core";
export { default as ExoChat } from "./ExoChat.vue";
export { default as ExoVoiceBar } from "./ExoVoiceBar.vue";
export type { UseExoChatOptions, UseExoChatReturn } from "./useExoChat.js";
export { useExoChat } from "./useExoChat.js";
export type {
  UseVoiceLoopOptions,
  UseVoiceLoopReturn,
  VoiceLoopStatus,
} from "./voice/useVoiceLoop.js";
export { useVoiceLoop } from "./voice/useVoiceLoop.js";
