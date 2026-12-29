/**
 * 常驻语音 loop 编排（语音线 ↔ 任务线）：
 * - 语音线：麦克风常开 → 本地 VAD 断句 → 网关流式 ASR（partial 实时字幕）→ 得到最终文本；
 * - 播报线：按句流水线 TTS（首句先出声，合成与播放重叠），随时可被开口/打断取消；
 * - 任务线：通过 TaskLane 交给共享 VoiceChatPort，执行中普通新话 latest-wins（中止旧 run 立即起新话）；
 * - 审批：等待确认时说“确认/取消”直接批准/拒绝当前待审批；其他新指令自动取消旧审批后执行；
 * - 打断：手动按钮或“停下”明确意图，或任务执行中用户开口 → 停播报 + abort 当前 run + 抑制旧消息；
 * - 代际隔离：打断/抢占后旧消息与旧 TTS 不再播报。
 */

import {
  base64ToBytes,
  createTaskLane,
  parseApprovalIntent,
  parseStopIntent,
  VOICE_PCM_FORMAT,
  VOICE_TARGET_SAMPLE_RATE,
  type VoiceClientMessage,
  type VoiceServerMessage,
} from "@exoskeleton/voice-core";
import { getCurrentScope, onScopeDispose, type Ref, ref, watch } from "vue";
import { createVoiceCapture, type VoiceCapture } from "./capture.js";
import { createVoicePlayer } from "./player.js";
import type { VoiceApproval, VoiceChatPort } from "./port.js";
import { createSentenceSpeaker } from "./sentence-speaker.js";

export type VoiceLoopStatus =
  | "idle"
  | "listening"
  | "recognizing"
  | "thinking"
  | "awaiting-approval"
  | "speaking"
  | "error";

export interface UseVoiceLoopOptions {
  chat: VoiceChatPort;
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
/** 静音断句阈值：450ms 静音即收句，配合网关流式 ASR 缩短端到端等待。 */
const DEFAULT_SILENCE_MS = 450;
const DEFAULT_MAX_UTTERANCE_MS = 15_000;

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
  /** 打断代际：打断前已开始说话、晚到的 ASR partial/final 直接丢弃。 */
  let speechEpoch = 0;
  const utteranceEpochs = new Map<string, number>();
  /** 已收到 tts.audio 的句子 id：紧随其后的 tts.done 不应把该句标成无音频。 */
  const audioSeen = new Set<string>();
  let speakingId: string | null = null;
  let lastSpokenMessageId: string | null = null;
  /** 不自动播报的助手消息（审批提示句、被打断/抢占的旧回复）。 */
  const suppressedAssistantIds = new Set<string>();
  /** 打断/抢占后到下一次新指令发出前，旧 run 迟到的 assistant 消息一律不播报。 */
  let suppressAssistantUntilSend = false;
  /** 本轮已通过语音处理过的审批 id，避免状态尚未刷新时重复确认同一项。 */
  const handledApprovals = new Set<string>();
  let idleTask: Promise<void> | null = null;
  let disposed = false;

  const log = (line: string): void => {
    options.onLog?.(line);
  };

  const isChatBusy = (): boolean => {
    const current = chat.state.value.status;
    return (
      chat.isRunning.value ||
      current === "streaming" ||
      current === "reconnecting" ||
      current === "awaiting-approval"
    );
  };

  /** 任务真正在执行（不含等待审批：审批时开口要先听清“确认/取消”）。 */
  const isTaskRunning = (): boolean => {
    const current = chat.state.value.status;
    return chat.isRunning.value || current === "streaming" || current === "reconnecting";
  };

  const markExistingAssistantMessages = (): void => {
    for (const message of chat.state.value.messages) {
      if (message.role === "assistant") suppressedAssistantIds.add(message.id);
    }
  };

  /** 抢占/打断：把当前所有旧 assistant 消息标记为不再播报，并阻断迟到旧消息。 */
  const suppressOldAssistantGeneration = (): void => {
    markExistingAssistantMessages();
    suppressAssistantUntilSend = true;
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

  const speaker = createSentenceSpeaker({
    request: (id, text) => {
      const socket = wsRef.value;
      if (!socket || socket.readyState !== WebSocket.OPEN) return false;
      log(`播报：${text.slice(0, 80)}`);
      send({ type: "tts.speak", id, text });
      return true;
    },
    cancel: (id) => {
      send({ type: "tts.cancel", id });
    },
    play: (audio) => player.play(audio),
    onStart: (sessionId) => {
      speakingId = sessionId;
      audioSeen.clear();
      capture?.setThreshold(options.bargeThreshold ?? DEFAULT_BARGE_THRESHOLD);
      syncStatus();
    },
    onFinish: () => {
      speakingId = null;
      audioSeen.clear();
      capture?.setThreshold(options.threshold ?? DEFAULT_THRESHOLD);
      syncStatus();
    },
  });

  const stopSpeaking = (): void => {
    const wasSpeaking = speaker.isSpeaking() || speakingId !== null || player.isPlaying();
    speaker.stop();
    // 取消在播句之外，也把已预取、仍在合成的后续句子一并取消
    if (wasSpeaking) send({ type: "tts.cancel" });
    player.cancel();
  };

  const speak = (text: string): Promise<void> => {
    if (!(options.tts ?? true) || text.trim() === "") return Promise.resolve();
    const socket = wsRef.value;
    if (!socket || socket.readyState !== WebSocket.OPEN) return Promise.resolve();
    if (speaker.isSpeaking() || speakingId !== null) stopSpeaking();
    return speaker.speak(text);
  };

  /** 等待确认时的语音提示：把审批内容念出来，并告诉用户可以说“确认/取消”。 */
  const approvalPrompt = (approval: VoiceApproval): string => {
    const head = approval.message.trim();
    const base = head !== "" ? head : `需要确认：${approval.operation ?? "该操作"}`;
    const suffix = /[。！？.!?]$/.test(base) ? "" : "。";
    return `${base}${suffix}请说“确认”执行，或说“取消”拒绝。`;
  };

  const pendingApprovals = (): VoiceApproval[] => {
    const current = chat.state.value;
    if (current.status !== "awaiting-approval") return [];
    return current.approvals.filter(
      (approval) => approval.status === "pending" && !handledApprovals.has(approval.id),
    );
  };

  const pendingApproval = (): VoiceApproval | null => pendingApprovals()[0] ?? null;

  const scheduleAfterRun = (): void => {
    if (!active.value || disposed || idleTask !== null) return;
    idleTask = Promise.resolve()
      .then(async () => {
        if (isChatBusy()) return;
        const latest = latestAssistantMessage();
        if (
          !suppressAssistantUntilSend &&
          latest &&
          latest.status === "done" &&
          latest.id !== lastSpokenMessageId &&
          !suppressedAssistantIds.has(latest.id)
        ) {
          lastSpokenMessageId = latest.id;
          await speak(latest.content);
        }
        if (!active.value || disposed) return;
        syncStatus();
        if (!speaker.isSpeaking() && speakingId === null && !isChatBusy()) lane.resume();
        syncStatus();
      })
      .finally(() => {
        idleTask = null;
      });
  };

  const lane = createTaskLane({
    send: (text) => {
      // 新指令启动前：当前已存在的旧 assistant 消息都属旧代际，不再播报
      markExistingAssistantMessages();
      suppressAssistantUntilSend = false;
      return chat.run(text);
    },
    abort: () => {
      suppressOldAssistantGeneration();
      speechEpoch += 1;
      void chat.stopMotion?.();
      chat.stop();
    },
    isBusy: isChatBusy,
    onIdle: () => {
      if (active.value) scheduleAfterRun();
    },
    onChange: (snapshot) => {
      queue.value = [...snapshot.pending];
    },
  });

  const interrupt = (): void => {
    log("已打断当前任务");
    if (!lane.snapshot().running && !isChatBusy()) {
      suppressOldAssistantGeneration();
      speechEpoch += 1;
      void chat.stopMotion?.();
    }
    lane.interrupt();
    stopSpeaking();
    syncStatus();
  };

  /** 线程切换清理：停播报、清 TaskLane/队列、推进 speechEpoch 丢弃旧句迟到识别。 */
  const resetForThreadSwitch = (): void => {
    speechEpoch += 1;
    stopSpeaking();
    lane.interrupt();
    pendingUtterances.clear();
    audioSeen.clear();
    suppressedAssistantIds.clear();
    handledApprovals.clear();
    suppressAssistantUntilSend = false;
    lastSpokenMessageId = null;
    transcript.value = "";
    error.value = null;
    syncStatus();
    log("线程已切换：已停止播报并清空语音队列");
  };

  const stopThreadWatch = watch(chat.threadId, (next, previous) => {
    if (next === previous || previous === "" || next === "") return;
    resetForThreadSwitch();
  });

  const isStaleUtterance = (utteranceId: string): boolean => {
    const epoch = utteranceEpochs.get(utteranceId);
    return epoch !== undefined && epoch < speechEpoch;
  };

  const handleSpeechStart = (utteranceId: string): void => {
    if (!active.value) return;
    // 开口预打断：任务执行中一开口就中止旧 run、清待办、抑制旧消息；随后记新话语代际
    if (isTaskRunning()) {
      suppressOldAssistantGeneration();
      speechEpoch += 1;
      lane.interrupt();
    } else {
      // 旧任务可能已结束但页面仍在持续运动（相机/漫游）：开口同样先停运动
      void chat.stopMotion?.();
    }
    utteranceEpochs.set(utteranceId, speechEpoch);
    send({ type: "input.speech_started", utteranceId });
    // 播报期间用户一开口就停播报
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
        if (isStaleUtterance(message.utteranceId)) return;
        transcript.value = message.text;
        return;
      }
      case "asr.final": {
        const stale = isStaleUtterance(message.utteranceId);
        utteranceEpochs.delete(message.utteranceId);
        pendingUtterances.delete(message.utteranceId);
        if (stale) {
          syncStatus();
          return;
        }
        transcript.value = message.text;
        if (!active.value) {
          syncStatus();
          return;
        }
        // 等待确认时，“确认/取消”等整句指令直接映射为审批决定（先于停止意图，避免“取消”被当成打断任务）
        const pending = pendingApproval();
        if (pending) {
          const decision = parseApprovalIntent(message.text);
          if (decision !== null) {
            error.value = null;
            transcript.value = message.text;
            log(`语音审批：${decision === "approve" ? "确认" : "拒绝"}（${pending.id}）`);
            handledApprovals.add(pending.id);
            if (decision === "approve") {
              void chat.approve(pending.id);
              const rest = pendingApprovals();
              if (rest[0]) {
                log(`还剩 ${rest.length} 项待确认`);
                void speak(`还剩 ${rest.length} 项待确认，${approvalPrompt(rest[0])}`);
              }
            } else {
              lane.clearPending();
              void chat.reject(pending.id);
            }
            syncStatus();
            return;
          }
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
          if (pending) log(`审批冲突：取消旧审批并改执行新指令（${message.text}）`);
          // latest-wins：忙/审批等待时 TaskLane 会先 abort（端口 stop 同时放弃旧审批）再启动新话
          const outcome = lane.submit(message.text);
          log(
            `语音→Agent：${message.text}（${outcome === "queued" ? "已记为最新待办" : "已发送"}）`,
          );
        }
        syncStatus();
        return;
      }
      case "tts.audio": {
        audioSeen.add(message.id);
        speaker.handleAudio(message.id, {
          data: base64ToBytes(message.data),
          mimeType: message.mimeType,
        });
        return;
      }
      case "tts.done": {
        // 正常流程先到 tts.audio 再到 tts.done；只有没收到音频的句子才按无音频跳过
        if (audioSeen.delete(message.id)) return;
        speaker.handleUnavailable(message.id);
        return;
      }
      case "tts.cancelled": {
        audioSeen.delete(message.id);
        speaker.handleUnavailable(message.id);
        return;
      }
      case "error": {
        if (message.utteranceId) pendingUtterances.delete(message.utteranceId);
        if (message.requestId) {
          audioSeen.delete(message.requestId);
          speaker.handleUnavailable(message.requestId);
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
    suppressedAssistantIds.clear();
    handledApprovals.clear();
    suppressAssistantUntilSend = false;
    audioSeen.clear();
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
    speechEpoch += 1;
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
      if (pending) suppressedAssistantIds.add(pending.id);
      if (previous !== "awaiting-approval" && !next.autoApprove) {
        const list = next.approvals.filter(
          (item) => item.status === "pending" && !handledApprovals.has(item.id),
        );
        const approval = list[0];
        if (approval) {
          const prefix = list.length > 1 ? `还有 ${list.length - 1} 项待确认，` : "";
          void speak(`${prefix}${approvalPrompt(approval)}`);
        }
      }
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
      stopThreadWatch();
      active.value = false;
      capture?.stop();
      capture = null;
      lane.dispose();
      speaker.stop();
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
