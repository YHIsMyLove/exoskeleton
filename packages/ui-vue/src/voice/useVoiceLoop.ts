/**
 * 常驻语音 loop 编排（语音线 ↔ 任务线）：
 * - 语音线：麦克风常开 → 本地 VAD 断句 → 网关 ASR → 得到最终文本；同时负责 TTS 播报；
 * - 任务线：通过 TaskLane 交给共享 ExoChat controller，执行中普通新话排队；
 * - 打断：手动按钮或“停下”明确意图 → abort 当前 run + 清队列 + 停播报/清缓冲；
 * - 播报时用户开口：本地 VAD 立即停止播报（不取消任务），继续收音识别。
 */
import {
  base64ToBytes,
  createTaskLane,
  parseStopIntent,
  VOICE_PCM_FORMAT,
  VOICE_TARGET_SAMPLE_RATE,
  type VoiceClientMessage,
  type VoiceServerMessage,
} from "@exoskeleton/voice-core";
import { getCurrentScope, onScopeDispose, type Ref, ref, watch } from "vue";
import type { UseExoChatReturn } from "../useExoChat.js";
import { createVoiceCapture, type VoiceCapture } from "./capture.js";
import { createVoicePlayer } from "./player.js";

export type VoiceLoopStatus =
  | "idle"
  | "listening"
  | "recognizing"
  | "thinking"
  | "awaiting-approval"
  | "speaking"
  | "error";

export interface UseVoiceLoopOptions {
  chat: UseExoChatReturn;
  /** 缺省让浏览器按当前 host 推断 ws(s)://host/voice。 */
  wsUrl?: string;
  locale?: string;
  tts?: boolean;
  threshold?: number;
  /** 播报期间提高 VAD 阈值，降低 TTS 回声误触发。 */
  bargeThreshold?: number;
  silenceMs?: number;
  maxUtteranceMs?: number;
  onLog?: (line: string) => void;
}

export interface UseVoiceLoopReturn {
  active: Ref<boolean>;
  status: Ref<VoiceLoopStatus>;
  level: Ref<number>;
  transcript: Ref<string>;
  error: Ref<string | null>;
  ready: Ref<boolean>;
  configured: Ref<boolean | null>;
  provider: Ref<string | null>;
  queue: Ref<string[]>;
  connect: () => void;
  start: () => Promise<void>;
  stop: () => void;
  toggle: () => void;
  interrupt: () => void;
}

const DEFAULT_THRESHOLD = 0.02;
const DEFAULT_BARGE_THRESHOLD = 0.06;
const DEFAULT_SILENCE_MS = 900;
const DEFAULT_MAX_UTTERANCE_MS = 15_000;
const SPEAK_TIMEOUT_MS = 120_000;

function defaultWsUrl(): string {
  const runtime = (globalThis as { __EXO_CONFIG__?: { voiceWsUrl?: string } }).__EXO_CONFIG__;
  if (runtime?.voiceWsUrl) return runtime.voiceWsUrl;
  if (typeof location === "undefined") return "ws://127.0.0.1:4097/voice";
  const protocol = location.protocol === "https:" ? "wss" : "ws";
  return `${protocol}://${location.host}/voice`;
}

export function useVoiceLoop(options: UseVoiceLoopOptions): UseVoiceLoopReturn {
  const chat = options.chat;
  const wsRef = ref<WebSocket | null>(null);
  const active = ref(false);
  const status = ref<VoiceLoopStatus>("idle");
  const level = ref(0);
  const transcript = ref("");
  const error = ref<string | null>(null);
  const ready = ref(false);
  const configured = ref<boolean | null>(null);
  const provider = ref<string | null>(null);
  const queue = ref<string[]>([]);

  const player = createVoicePlayer();
  let capture: VoiceCapture | null = null;
  const pendingUtterances = new Set<string>();
  let speakingId: string | null = null;
  let speakResolve: (() => void) | null = null;
  let speakTimer: ReturnType<typeof setTimeout> | null = null;
  let ttsHasAudio = false;
  let ttsSeq = 0;
  let lastSpokenMessageId: string | null = null;
  let suppressedAssistantId: string | null = null;
  let idleTask: Promise<void> | null = null;
  let disposed = false;

  const log = (line: string): void => {
    options.onLog?.(line);
  };

  const isChatBusy = (): boolean => {
    const current = chat.state.value.status;
    return current === "streaming" || current === "reconnecting" || current === "awaiting-approval";
  };

  const latestAssistantMessage = () => {
    const messages = chat.state.value.messages;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index];
      if (message && message.role === "assistant" && message.content.trim() !== "") {
        return message;
      }
    }
    return null;
  };

  const syncStatus = (): void => {
    if (!active.value) {
      status.value = "idle";
      return;
    }
    if (speakingId !== null || player.isPlaying()) {
      status.value = "speaking";
      return;
    }
    const runStatus = chat.state.value.status;
    if (runStatus === "streaming" || runStatus === "reconnecting") {
      status.value = "thinking";
      return;
    }
    if (runStatus === "awaiting-approval") {
      status.value = "awaiting-approval";
      return;
    }
    status.value = pendingUtterances.size > 0 ? "recognizing" : "listening";
  };

  const send = (message: VoiceClientMessage): void => {
    const socket = wsRef.value;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify(message));
  };

  const sendBinary = (pcm: Uint8Array): void => {
    const socket = wsRef.value;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    socket.send(pcm);
  };

  const finishSpeaking = (id: string): void => {
    if (speakingId !== id) return;
    speakingId = null;
    if (speakTimer) {
      clearTimeout(speakTimer);
      speakTimer = null;
    }
    const resolve = speakResolve;
    speakResolve = null;
    capture?.setThreshold(options.threshold ?? DEFAULT_THRESHOLD);
    syncStatus();
    resolve?.();
  };

  const stopSpeaking = (): void => {
    player.cancel();
    if (speakingId !== null) {
      const id = speakingId;
      send({ type: "tts.cancel", id });
      finishSpeaking(id);
    }
  };

  const speak = (text: string): Promise<void> => {
    if (!(options.tts ?? true) || text.trim() === "") return Promise.resolve();
    const socket = wsRef.value;
    if (!socket || socket.readyState !== WebSocket.OPEN) return Promise.resolve();
    if (speakingId !== null) stopSpeaking();

    ttsSeq += 1;
    const id = `tts-${ttsSeq}`;
    speakingId = id;
    ttsHasAudio = false;
    capture?.setThreshold(options.bargeThreshold ?? DEFAULT_BARGE_THRESHOLD);
    syncStatus();
    log(`播报：${text.slice(0, 80)}`);
    return new Promise<void>((resolve) => {
      speakResolve = resolve;
      send({ type: "tts.speak", id, text });
      speakTimer = setTimeout(() => {
        if (speakingId === id) finishSpeaking(id);
      }, SPEAK_TIMEOUT_MS);
    });
  };

  const scheduleAfterRun = (): void => {
    if (!active.value || disposed || idleTask !== null) return;
    idleTask = Promise.resolve()
      .then(async () => {
        if (isChatBusy()) return;
        const latest = latestAssistantMessage();
        if (
          latest &&
          latest.status === "done" &&
          latest.id !== lastSpokenMessageId &&
          latest.id !== suppressedAssistantId
        ) {
          lastSpokenMessageId = latest.id;
          await speak(latest.content);
        }
        if (!active.value || disposed) return;
        syncStatus();
        if (speakingId === null && !isChatBusy()) lane.resume();
        syncStatus();
      })
      .finally(() => {
        idleTask = null;
      });
  };

  const lane = createTaskLane({
    send: (text) => chat.send(text),
    abort: () => chat.abort(),
    isBusy: isChatBusy,
    onIdle: () => {
      if (active.value) scheduleAfterRun();
    },
    onChange: (snapshot) => {
      queue.value = [...snapshot.pending];
    },
  });

  const interrupt = (): void => {
    suppressedAssistantId = lastSpokenMessageId ?? latestAssistantMessage()?.id ?? null;
    log("已打断当前任务");
    lane.interrupt();
    stopSpeaking();
    syncStatus();
  };

  const handleSpeechStart = (utteranceId: string): void => {
    if (!active.value) return;
    send({ type: "input.speech_started", utteranceId });
    // 播报期间用户一开口就停播报；任务线不因开口自动取消
    if (speakingId !== null || player.isPlaying()) {
      stopSpeaking();
    }
  };

  const handleSpeechEnd = (utteranceId: string): void => {
    if (!active.value) return;
    pendingUtterances.add(utteranceId);
    send({ type: "input.speech_ended", utteranceId });
    syncStatus();
  };

  const handleServerMessage = (message: VoiceServerMessage): void => {
    switch (message.type) {
      case "session.ready": {
        ready.value = true;
        configured.value = message.configured;
        provider.value = message.provider;
        if (message.configured && error.value?.startsWith("语音服务未配置")) {
          error.value = null;
        }
        return;
      }
      case "asr.partial": {
        transcript.value = message.text;
        return;
      }
      case "asr.final": {
        pendingUtterances.delete(message.utteranceId);
        transcript.value = message.text;
        if (!active.value) {
          syncStatus();
          return;
        }
        const intent = parseStopIntent(message.text);
        if (intent.stop) {
          log(`识别到打断意图：${message.text}`);
          interrupt();
          transcript.value = message.text;
          if (intent.rest !== "") {
            transcript.value = intent.rest;
            error.value = null;
            lane.submit(intent.rest);
          }
          syncStatus();
          return;
        }
        if (message.text.trim() !== "") {
          error.value = null;
          const outcome = lane.submit(message.text);
          log(`语音→Agent：${message.text}（${outcome === "queued" ? "已排队" : "已发送"}）`);
        }
        syncStatus();
        return;
      }
      case "tts.audio": {
        if (message.id !== speakingId) return;
        ttsHasAudio = true;
        const bytes = base64ToBytes(message.data);
        void player.play({ data: bytes, mimeType: message.mimeType }).then(() => {
          if (speakingId === message.id) finishSpeaking(message.id);
        });
        return;
      }
      case "tts.done": {
        if (message.id === speakingId && !ttsHasAudio) finishSpeaking(message.id);
        return;
      }
      case "tts.cancelled": {
        if (message.id === speakingId) finishSpeaking(message.id);
        return;
      }
      case "error": {
        if (message.utteranceId) pendingUtterances.delete(message.utteranceId);
        if (message.requestId && message.requestId === speakingId) {
          finishSpeaking(message.requestId);
        }
        error.value = message.message;
        log(`语音错误：${message.message}`);
        syncStatus();
        return;
      }
    }
  };

  const connect = (): void => {
    if (disposed) return;
    if (typeof WebSocket === "undefined") {
      error.value = "当前环境不支持 WebSocket 语音连接";
      return;
    }
    const existing = wsRef.value;
    if (
      existing &&
      (existing.readyState === WebSocket.OPEN || existing.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    let socket: WebSocket;
    try {
      socket = new WebSocket(options.wsUrl ?? defaultWsUrl());
    } catch (cause) {
      error.value = `语音服务连接失败：${cause instanceof Error ? cause.message : String(cause)}`;
      return;
    }
    socket.binaryType = "arraybuffer";
    wsRef.value = socket;
    socket.onopen = () => {
      if (disposed) return;
      send({
        type: "session.start",
        audio: { format: VOICE_PCM_FORMAT, sampleRate: VOICE_TARGET_SAMPLE_RATE },
        tts: options.tts ?? true,
        ...(options.locale === undefined ? {} : { locale: options.locale }),
      });
    };
    socket.onmessage = (event) => {
      if (typeof event.data !== "string") return;
      try {
        handleServerMessage(JSON.parse(event.data) as VoiceServerMessage);
      } catch {
        // 忽略无法解析的下行帧
      }
    };
    socket.onclose = () => {
      if (wsRef.value === socket) wsRef.value = null;
      ready.value = false;
      configured.value = null;
      provider.value = null;
      if (active.value) {
        stop();
        error.value = "语音连接已断开";
      }
    };
    socket.onerror = () => {
      error.value = "语音服务连接失败，请确认网关已启动";
    };
  };

  const start = async (): Promise<void> => {
    if (active.value || disposed) return;
    if (!ready.value) {
      connect();
      error.value = "语音服务连接中，请稍后再试";
      return;
    }
    if (!configured.value) {
      error.value = "语音服务未配置：请在 .env.local 配置 DASHSCOPE_API_KEY 后重启服务";
      return;
    }
    error.value = null;
    transcript.value = "";
    lane.clearPending();
    lastSpokenMessageId = latestAssistantMessage()?.id ?? null;
    suppressedAssistantId = null;
    pendingUtterances.clear();
    active.value = true;
    capture = createVoiceCapture({
      targetSampleRate: VOICE_TARGET_SAMPLE_RATE,
      threshold: options.threshold ?? DEFAULT_THRESHOLD,
      silenceMs: options.silenceMs ?? DEFAULT_SILENCE_MS,
      maxUtteranceMs: options.maxUtteranceMs ?? DEFAULT_MAX_UTTERANCE_MS,
      onFrame: sendBinary,
      onLevel: (value) => {
        level.value = value;
      },
      onSpeechStart: handleSpeechStart,
      onSpeechEnd: handleSpeechEnd,
      onError: (message) => {
        error.value = message;
        log(`麦克风错误：${message}`);
      },
    });
    try {
      await capture.start();
    } catch {
      capture = null;
      active.value = false;
      status.value = "idle";
      return;
    }
    log("语音对话已开启：直接说话即可");
    syncStatus();
  };

  const stop = (): void => {
    active.value = false;
    capture?.stop();
    capture = null;
    stopSpeaking();
    lane.clearPending();
    pendingUtterances.clear();
    level.value = 0;
    transcript.value = "";
    error.value = null;
    syncStatus();
    log("语音对话已结束");
  };

  const toggle = (): void => {
    if (active.value) stop();
    else void start();
  };

  let lastChatStatus = chat.state.value.status;
  const stopWatch = watch(chat.state, (next) => {
    const previous = lastChatStatus;
    lastChatStatus = next.status;
    if (!active.value) {
      syncStatus();
      return;
    }
    if (next.status === "error") {
      error.value = next.error?.message ?? "对话失败";
      scheduleAfterRun();
      syncStatus();
      return;
    }
    if (next.status === "awaiting-approval") {
      // 「需要你确认」那句不是最终结果，批准后不拿旧文案继续播报
      const pending = latestAssistantMessage();
      if (pending) suppressedAssistantId = pending.id;
    }
    if (next.status === "idle" && previous !== "idle") {
      scheduleAfterRun();
    }
    syncStatus();
  });

  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true;
      stopWatch();
      active.value = false;
      capture?.stop();
      capture = null;
      lane.dispose();
      player.cancel();
      const socket = wsRef.value;
      wsRef.value = null;
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: "session.stop" }));
      }
      socket?.close();
    });
  }

  return {
    active,
    status,
    level,
    transcript,
    error,
    ready,
    configured,
    provider,
    queue,
    connect,
    start,
    stop,
    toggle,
    interrupt,
  };
}
