/**
 * @exoskeleton/voice-core：EXO Voice Protocol、停止意图、PCM 工具与任务线状态机。
 * 不依赖 DOM 与具体语音厂商，浏览器与网关共用。
 */
export type {
  VoiceAdapter,
  VoiceAdapterInfo,
  VoiceSynthesizeInput,
  VoiceSynthesizeResult,
  VoiceTranscribeInput,
} from "./adapter.js";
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
export type { StopIntent } from "./stop-intent.js";
export { hasStopIntent, parseStopIntent } from "./stop-intent.js";
export type { TaskLane, TaskLaneOptions, TaskLaneSnapshot } from "./task-lane.js";
export { createTaskLane } from "./task-lane.js";
