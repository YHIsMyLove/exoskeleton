/**
 * 浏览器端语音采集：
 * - 持续采集麦克风 PCM16 16k 单声道帧（经 WebSocket 上行）；
 * - 本地能量 VAD 负责断句与音量条；
 * - 播报期间调高阈值（bargeThreshold）避免把 TTS 回声当成说话；
 * - 检测到开口立即回调 onSpeechStart，让编排层实现“开口停播报”。
 */
import { downsampleFloat, floatToPcm16, VOICE_TARGET_SAMPLE_RATE } from "@exoskeleton/voice-core";

export interface VoiceCaptureOptions {
  targetSampleRate?: number;
  threshold?: number;
  silenceMs?: number;
  maxUtteranceMs?: number;
  onFrame: (pcm: Uint8Array) => void;
  onLevel: (level: number) => void;
  onSpeechStart: (utteranceId: string) => void;
  onSpeechEnd: (utteranceId: string) => void;
  onError: (message: string) => void;
}

export interface VoiceCapture {
  start(): Promise<void>;
  stop(): void;
  setThreshold(threshold: number): void;
  isActive(): boolean;
}

const DEFAULT_THRESHOLD = 0.02;
const DEFAULT_SILENCE_MS = 900;
const DEFAULT_MAX_UTTERANCE_MS = 15_000;

function micErrorMessage(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "麦克风权限被拒绝：请在浏览器地址栏站点设置里允许麦克风后重试。";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "没有检测到可用的麦克风设备，请检查设备连接。";
  }
  if (name === "NotReadableError") {
    return "麦克风被其他程序占用，无法读取。";
  }
  return `打开麦克风失败：${error instanceof Error ? error.message : String(error)}`;
}

export function createVoiceCapture(options: VoiceCaptureOptions): VoiceCapture {
  const targetSampleRate = options.targetSampleRate ?? VOICE_TARGET_SAMPLE_RATE;
  const silenceMs = options.silenceMs ?? DEFAULT_SILENCE_MS;
  const maxUtteranceMs = options.maxUtteranceMs ?? DEFAULT_MAX_UTTERANCE_MS;
  let threshold = options.threshold ?? DEFAULT_THRESHOLD;

  let active = false;
  let stream: MediaStream | null = null;
  let audioCtx: AudioContext | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let processor: ScriptProcessorNode | null = null;
  let sink: GainNode | null = null;

  let utteranceSeq = 0;
  let speechStarted = false;
  let utteranceId = "";
  let utteranceStart = 0;
  let lastVoiceAt = 0;

  const rmsOf = (samples: Float32Array): number => {
    let sum = 0;
    for (let index = 0; index < samples.length; index += 1) {
      const value = samples[index] ?? 0;
      sum += value * value;
    }
    return Math.sqrt(sum / Math.max(1, samples.length));
  };

  const onAudioProcess = (event: AudioProcessingEvent): void => {
    if (!active) return;
    const input = event.inputBuffer.getChannelData(0);
    const now = performance.now();
    const level = rmsOf(input);
    options.onLevel(level);

    const contextRate = audioCtx?.sampleRate ?? targetSampleRate;
    const downsampled = downsampleFloat(input, contextRate, targetSampleRate);
    const pcm = floatToPcm16(downsampled);

    if (!speechStarted && level >= threshold) {
      speechStarted = true;
      utteranceSeq += 1;
      utteranceId = `u-${Date.now()}-${utteranceSeq}`;
      utteranceStart = now;
      lastVoiceAt = now;
      options.onSpeechStart(utteranceId);
      options.onFrame(pcm);
      return;
    }

    if (speechStarted) {
      if (level >= threshold * 0.75) lastVoiceAt = now;
      const shouldEnd = now - lastVoiceAt >= silenceMs || now - utteranceStart >= maxUtteranceMs;
      // 先发这一帧再发 speech_ended，保证最后一段音频被网关计入本句
      options.onFrame(pcm);
      if (shouldEnd) {
        speechStarted = false;
        const endedId = utteranceId;
        utteranceId = "";
        options.onSpeechEnd(endedId);
      }
      return;
    }

    options.onFrame(pcm);
  };

  async function start(): Promise<void> {
    if (active) return;
    if (!window.isSecureContext) {
      const message =
        "当前页面不是安全上下文，浏览器不允许使用麦克风；请通过 localhost 或 HTTPS 访问。";
      options.onError(message);
      throw new Error(message);
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      const message = "当前浏览器不支持麦克风采集，请使用新版 Chrome / Edge。";
      options.onError(message);
      throw new Error(message);
    }
    if (typeof AudioContext === "undefined") {
      const message = "当前浏览器不支持 Web Audio 采集，请使用新版 Chrome / Edge。";
      options.onError(message);
      throw new Error(message);
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (error) {
      const message = micErrorMessage(error);
      options.onError(message);
      throw new Error(message);
    }

    audioCtx = new AudioContext();
    if (audioCtx.state === "suspended") {
      await audioCtx.resume().catch(() => undefined);
    }
    source = audioCtx.createMediaStreamSource(stream);
    processor = audioCtx.createScriptProcessor(2048, 1, 1);
    sink = audioCtx.createGain();
    sink.gain.value = 0;
    processor.onaudioprocess = onAudioProcess;
    source.connect(processor);
    processor.connect(sink);
    sink.connect(audioCtx.destination);
    active = true;
    speechStarted = false;
    utteranceId = "";
  }

  function stop(): void {
    active = false;
    speechStarted = false;
    if (processor) {
      processor.onaudioprocess = null;
      processor.disconnect();
      processor = null;
    }
    source?.disconnect();
    source = null;
    sink?.disconnect();
    sink = null;
    options.onLevel(0);
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
    const context = audioCtx;
    audioCtx = null;
    if (context) void context.close().catch(() => undefined);
  }

  return {
    start,
    stop,
    setThreshold(value: number): void {
      if (Number.isFinite(value) && value > 0) threshold = value;
    },
    isActive: () => active,
  };
}
