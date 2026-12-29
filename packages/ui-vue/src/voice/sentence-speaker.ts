/**
 * 按句流水线播报：
 * - 一条助手回复先切句，逐句请求 `tts.speak`；
 * - 当前句音频回来即预取下一句，让合成与播放重叠（首句先出声）；
 * - 某句无音频/被取消/报错/超时未返回就跳过该句，不卡住整段；
 * - `stop()` 取消在播句并结束本次播报（打断/开口停播报）。
 */
import { splitSpeechSentences } from "@exoskeleton/voice-core";

export interface SpeechAudio {
  data: Uint8Array;
  mimeType: string;
}

export interface SentenceSpeakerOptions {
  /** 发送一句合成请求；返回 false 表示当前无法发送（会结束本次播报）。 */
  request: (id: string, text: string) => boolean;
  cancel: (id: string) => void;
  play: (audio: SpeechAudio) => Promise<void>;
  onStart?: (sessionId: string) => void;
  onFinish?: (sessionId: string) => void;
  split?: (text: string) => string[];
  makeSessionId?: () => string;
  /** 单句合成/音频回传的最长等待；超时按无音频跳过该句。默认 15s，<=0 关闭。 */
  timeoutMs?: number;
}

export interface SentenceSpeaker {
  /** 开始播报一段文本（会先停掉进行中的播报）；整段播完/被停止时 resolve。 */
  speak(text: string): Promise<void>;
  handleAudio(id: string, audio: SpeechAudio): void;
  /** 该句没有音频（tts.done 无 audio / tts.cancelled / 服务端错误）。 */
  handleUnavailable(id: string): void;
  stop(): void;
  isSpeaking(): boolean;
  currentId(): string | null;
}

const SEPARATOR = "#";
const DEFAULT_SENTENCE_TIMEOUT_MS = 15_000;

export function createSentenceSpeaker(options: SentenceSpeakerOptions): SentenceSpeaker {
  const split = options.split ?? ((text: string) => splitSpeechSentences(text));
  const timeoutMs = options.timeoutMs ?? DEFAULT_SENTENCE_TIMEOUT_MS;
  let seq = 0;
  /** 播报代次：每次开始/结束都会递增，用来丢弃上一段播报迟到的 play 回调。 */
  let generation = 0;
  let active = false;
  let sessionId: string | null = null;
  let sentences: string[] = [];
  let requestedUpTo = -1;
  let nextPlay = 0;
  let playing = false;
  let inFlightId: string | null = null;
  const buffer = new Map<number, SpeechAudio | null>();
  const timers = new Map<number, ReturnType<typeof setTimeout>>();
  let resolveDone: (() => void) | null = null;

  const idFor = (sid: string, index: number): string => `${sid}${SEPARATOR}${index}`;

  const parseId = (id: string): { sid: string; index: number } | null => {
    const at = id.lastIndexOf(SEPARATOR);
    if (at <= 0) return null;
    const index = Number(id.slice(at + 1));
    if (!Number.isInteger(index) || index < 0) return null;
    return { sid: id.slice(0, at), index };
  };

  const clearTimer = (index: number): void => {
    const timer = timers.get(index);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.delete(index);
    }
  };

  const clearTimers = (): void => {
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  };

  const finishSession = (): void => {
    if (!active) return;
    active = false;
    generation += 1;
    const sid = sessionId;
    sessionId = null;
    sentences = [];
    requestedUpTo = -1;
    nextPlay = 0;
    playing = false;
    inFlightId = null;
    buffer.clear();
    clearTimers();
    const resolve = resolveDone;
    resolveDone = null;
    if (sid) options.onFinish?.(sid);
    resolve?.();
  };

  const requestIndex = (index: number): boolean => {
    if (!active || sessionId === null || index >= sentences.length) return true;
    if (index <= requestedUpTo) return true;
    const text = sentences[index] ?? "";
    const id = idFor(sessionId, index);
    requestedUpTo = index;
    if (!options.request(id, text)) {
      finishSession();
      return false;
    }
    if (timeoutMs > 0) {
      const timer = setTimeout(() => {
        timers.delete(index);
        markUnavailable(index);
      }, timeoutMs);
      timers.set(index, timer);
    }
    return true;
  };

  const markUnavailable = (index: number): void => {
    clearTimer(index);
    if (!active || index < 0 || index >= sentences.length) return;
    if (!buffer.has(index)) buffer.set(index, null);
    if (index + 1 < sentences.length && index + 1 > requestedUpTo) requestIndex(index + 1);
    pump();
  };

  const pump = (): void => {
    if (!active || playing) return;
    while (nextPlay < sentences.length) {
      if (!buffer.has(nextPlay)) return;
      const audio = buffer.get(nextPlay) ?? null;
      buffer.delete(nextPlay);
      const index = nextPlay;
      nextPlay += 1;
      if (audio === null) {
        if (nextPlay < sentences.length && nextPlay > requestedUpTo) requestIndex(nextPlay);
        if (!active) return;
        continue;
      }
      playing = true;
      inFlightId = idFor(sessionId ?? "", index);
      const playGeneration = generation;
      void options.play(audio).then(
        () => {
          if (!active || playGeneration !== generation) return;
          playing = false;
          inFlightId = null;
          if (nextPlay < sentences.length && nextPlay > requestedUpTo) requestIndex(nextPlay);
          pump();
        },
        () => {
          if (!active || playGeneration !== generation) return;
          playing = false;
          inFlightId = null;
          pump();
        },
      );
      return;
    }
    if (nextPlay >= sentences.length) finishSession();
  };

  const acceptId = (id: string): number | null => {
    if (!active || sessionId === null) return null;
    const parsed = parseId(id);
    if (!parsed || parsed.sid !== sessionId) return null;
    if (parsed.index < 0 || parsed.index >= sentences.length) return null;
    return parsed.index;
  };

  const stopSession = (): void => {
    if (!active) return;
    if (inFlightId !== null) options.cancel(inFlightId);
    finishSession();
  };

  return {
    speak(text: string): Promise<void> {
      if (active) stopSession();
      const pieces = split(text)
        .map((piece) => piece.trim())
        .filter((piece) => piece !== "");
      if (pieces.length === 0) return Promise.resolve();
      seq += 1;
      generation += 1;
      sessionId = options.makeSessionId?.() ?? `tts-${seq}`;
      sentences = pieces;
      requestedUpTo = -1;
      nextPlay = 0;
      playing = false;
      inFlightId = null;
      buffer.clear();
      clearTimers();
      active = true;
      const promise = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
      options.onStart?.(sessionId);
      requestIndex(0);
      return promise;
    },

    handleAudio(id: string, audio: SpeechAudio): void {
      const index = acceptId(id);
      if (index === null) return;
      clearTimer(index);
      buffer.set(index, audio);
      // 当前句音频已回来：立刻预取下一句，播放与下一句合成重叠
      if (index + 1 < sentences.length && index + 1 > requestedUpTo) requestIndex(index + 1);
      pump();
    },

    handleUnavailable(id: string): void {
      const index = acceptId(id);
      if (index === null) return;
      markUnavailable(index);
    },

    stop(): void {
      stopSession();
    },

    isSpeaking: () => active,
    currentId: () => sessionId,
  };
}
