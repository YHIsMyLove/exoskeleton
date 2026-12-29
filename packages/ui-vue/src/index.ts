/**
 * @exoskeleton/ui-vue：CopilotKit 内盒 + 自研对话壳（ExoAssistant）/ 语音条（ExoVoiceBar）。
 */
import "./theme.css";

export { default as ExoAssistant } from "./assistant/ExoAssistant.vue";
export { default as ExoVoiceBar } from "./ExoVoiceBar.vue";
export type {
  VoiceApproval,
  VoiceApprovalStatus,
  VoiceChatPort,
  VoiceChatState,
  VoiceMessage,
  VoiceRunStatus,
} from "./voice/port.js";
export { createVoiceChatState } from "./voice/port.js";
export type {
  UseVoiceLoopOptions,
  UseVoiceLoopReturn,
  VoiceLoopStatus,
} from "./voice/useVoiceLoop.js";
export { useVoiceLoop } from "./voice/useVoiceLoop.js";
