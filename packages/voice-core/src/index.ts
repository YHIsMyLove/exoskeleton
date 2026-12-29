/**
 * @exoskeleton/voice-core：EXO Voice Protocol、停止意图、PCM 工具与任务线状态机。
 * 不依赖 DOM 与具体语音厂商，浏览器与网关共用。
 *
 * 注意：provider 工厂（factory.ts）依赖 Node 内置模块，只从服务端子路径
 * `@exoskeleton/voice-core/factory` 导出，避免污染浏览器 bundle。
 */

export type {
  VoiceAdapter,
  VoiceAdapterInfo,
  VoiceStreamTranscribeHandlers,
  VoiceStreamTranscribeInput,
  VoiceStreamTranscriber,
  VoiceSynthesizeInput,
  VoiceSynthesizeResult,
  VoiceTranscribeInput,
} from "./adapter.js";
export type { ApprovalIntent } from "./approval-intent.js";
export { parseApprovalIntent } from "./approval-intent.js";
export {
  base64ToBytes,
  bytesToBase64,
  downsampleFloat,
  floatToPcm16,
  pcm16ToWav,
} from "./pcm.js";
export type {
  VoiceAudioConfig,
  VoiceClientMessage,
  VoiceReadyInfo,
  VoiceServerMessage,
} from "./protocol.js";
export {
  isVoiceClientMessage,
  VOICE_PCM_FORMAT,
  VOICE_TARGET_SAMPLE_RATE,
} from "./protocol.js";
export { splitSpeechSentences } from "./speech.js";
export type { StopIntent } from "./stop-intent.js";
export { hasStopIntent, parseStopIntent } from "./stop-intent.js";
export type { TaskLane, TaskLaneOptions, TaskLaneSnapshot } from "./task-lane.js";
export { createTaskLane } from "./task-lane.js";
