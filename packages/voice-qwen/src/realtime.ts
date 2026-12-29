/**
 * 千问实时语音识别（Qwen-ASR-Realtime）：WebSocket 流式转写。
 *
 * 协议要点（DashScope）：
 * - 连接：`wss://{host}/api-ws/v1/realtime?model=qwen3-asr-flash-realtime`，
 *   Header 带 `Authorization: Bearer <key>` 与 `OpenAI-Beta: realtime=v1`；
 * - 建连后先发 `session.update`（PCM16、16k、server_vad），
 * - 说话期间持续发 `input_audio_buffer.append`（base64 PCM）；
 * - 客户端 VAD 断定说完后发 `session.finish`，服务端补发 `completed` 与 `session.finished`；
 * - 中间文本在 `conversation.item.input_audio_transcription.text` 的 `text + stash`。
 *
 * 任何异常都由上层（网关）回退到整段转写，不把错误暴露给用户。
 */
import {
  bytesToBase64,
  type VoiceStreamTranscribeHandlers,
  type VoiceStreamTranscribeInput,
  type VoiceStreamTranscriber,
} from "@exoskeleton/voice-core";
import WebSocket from "ws";
import { VoiceError } from "./qwen.js";

export const DEFAULT_REALTIME_ASR_MODEL = "qwen3-asr-flash-realtime";
const DEFAULT_BASE_URL = "https://dashscope.aliyuncs.com";
const DEFAULT_FINISH_TIMEOUT_MS = 8_000;
const DEFAULT_SILENCE_DURATION_MS = 450;
const MAX_PENDING_CHUNKS = 4_000;

/** 归一化后的真实 WebSocket 连接（测试可注入假实现）。 */
export interface RealtimeSocket {
  readyState: number;
  send(data: string): void;
  close(): void;
  on(event: "open", listener: () => void): unknown;
  on(event: "message", listener: (data: unknown) => void): unknown;
  on(event: "error", listener: (error: unknown) => void): unknown;
  on(event: "close", listener: () => void): unknown;
}

export interface QwenRealtimeConfig {
  apiKey: string;
  /** DashScope HTTP 根地址；用于推导 WebSocket 主机。 */
  baseUrl?: string;
  /** 完整覆盖实时识别 WebSocket 地址。 */
  realtimeUrl?: string;
  model?: string;
  language?: string;
  sampleRate?: number;
  silenceDurationMs?: number;
  timeoutMs?: number;
  socketFactory?: (url: string, headers: Record<string, string>) => RealtimeSocket;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return String(error);
}

function eventText(data: unknown): string {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString("utf8");
  if (Array.isArray(data)) {
    return Buffer.concat(data.filter((item): item is Buffer => Buffer.isBuffer(item))).toString(
      "utf8",
    );
  }
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  return String(data);
}

function realtimeUrlOf(config: QwenRealtimeConfig): string {
  const override = config.realtimeUrl?.trim();
  if (override) return override;
  const base = new URL(config.baseUrl ?? DEFAULT_BASE_URL);
  const protocol = base.protocol === "http:" || base.protocol === "ws:" ? "ws:" : "wss:";
  const model = config.model ?? DEFAULT_REALTIME_ASR_MODEL;
  return `${protocol}//${base.host}/api-ws/v1/realtime?model=${encodeURIComponent(model)}`;
}

export function createQwenRealtimeTranscriber(
  config: QwenRealtimeConfig,
  input: VoiceStreamTranscribeInput,
  handlers: VoiceStreamTranscribeHandlers = {},
): VoiceStreamTranscriber {
  const apiKey = config.apiKey.trim();
  if (apiKey === "") {
    throw new VoiceError(
      "VOICE_NOT_CONFIGURED",
      "语音服务未配置：请设置环境变量 EXO_VOICE_API_KEY（或 DASHSCOPE_API_KEY）",
      503,
    );
  }
  const timeoutMs = config.timeoutMs ?? DEFAULT_FINISH_TIMEOUT_MS;
  const sampleRate = Number.isFinite(input.sampleRate) ? input.sampleRate : 16_000;
  const language = (input.language ?? config.language ?? "zh").trim() || "zh";
  const silenceDurationMs = config.silenceDurationMs ?? DEFAULT_SILENCE_DURATION_MS;
  const factory =
    config.socketFactory ??
    ((url: string, headers: Record<string, string>) =>
      new WebSocket(url, { headers }) as unknown as RealtimeSocket);

  let socket: RealtimeSocket;
  try {
    socket = factory(realtimeUrlOf(config), {
      Authorization: `Bearer ${apiKey}`,
      "OpenAI-Beta": "realtime=v1",
    });
  } catch (error) {
    throw new VoiceError(
      "QWEN_REALTIME_CONNECT",
      `实时语音识别连接失败：${errorMessage(error)}`,
      502,
    );
  }

  let closed = false;
  let opened = false;
  let finishing = false;
  let settled = false;
  let finishWhenOpen = false;
  let failure: VoiceError | null = null;
  let finishPromise: Promise<string> | null = null;
  let pendingAudio: string[] = [];
  let segments: string[] = [];
  let eventSeq = 0;
  let timer: NodeJS.Timeout | undefined;
  let resolveFinish: ((text: string) => void) | null = null;
  let rejectFinish: ((error: Error) => void) | null = null;

  const clearTimer = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const closeSocket = (): void => {
    try {
      socket.close();
    } catch {
      // 忽略关闭异常
    }
  };

  const settleResolve = (text: string): void => {
    if (settled) return;
    settled = true;
    closed = true;
    clearTimer();
    closeSocket();
    const resolve = resolveFinish;
    resolveFinish = null;
    rejectFinish = null;
    resolve?.(text);
  };

  const settleReject = (error: Error): void => {
    if (settled) return;
    settled = true;
    closed = true;
    clearTimer();
    closeSocket();
    const reject = rejectFinish;
    resolveFinish = null;
    rejectFinish = null;
    reject?.(error);
  };

  const sendJson = (payload: Record<string, unknown>): boolean => {
    try {
      socket.send(JSON.stringify(payload));
      return true;
    } catch (error) {
      fail(
        new VoiceError("QWEN_REALTIME_SEND", `实时语音识别发送失败：${errorMessage(error)}`, 502),
      );
      return false;
    }
  };

  const sendAppend = (audio: string): boolean =>
    sendJson({
      event_id: `event_${++eventSeq}`,
      type: "input_audio_buffer.append",
      audio,
    });

  function fail(error: VoiceError): void {
    if (closed) return;
    failure = error;
    if (finishing) {
      settleReject(error);
      return;
    }
    closed = true;
    clearTimer();
    closeSocket();
  }

  const emitPartial = (text: string): void => {
    const trimmed = text.trim();
    if (trimmed === "") return;
    try {
      handlers.onPartial?.(trimmed);
    } catch {
      // 上层回调异常不影响识别
    }
  };

  const handleMessage = (raw: unknown): void => {
    if (closed) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(eventText(raw));
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) return;
    const event = parsed as Record<string, unknown>;
    const type = event.type;
    if (type === "conversation.item.input_audio_transcription.text") {
      const prefix = segments.join("");
      const confirmed = typeof event.text === "string" ? event.text : "";
      const stash = typeof event.stash === "string" ? event.stash : "";
      emitPartial(`${prefix}${confirmed}${stash}`);
      return;
    }
    if (type === "conversation.item.input_audio_transcription.completed") {
      const transcript = typeof event.transcript === "string" ? event.transcript.trim() : "";
      if (transcript !== "") {
        segments = [...segments, transcript];
        emitPartial(segments.join(""));
      }
      return;
    }
    if (type === "conversation.item.input_audio_transcription.failed" || type === "error") {
      const detail =
        typeof event.error === "object" && event.error !== null
          ? errorMessage(event.error)
          : typeof event.message === "string"
            ? event.message
            : "实时语音识别返回错误";
      fail(new VoiceError("QWEN_REALTIME_ERROR", detail, 502));
      return;
    }
    if (type === "session.finished") {
      if (finishing) settleResolve(segments.join("").trim());
      return;
    }
  };

  socket.on("open", () => {
    if (closed) return;
    opened = true;
    sendJson({
      event_id: `event_${++eventSeq}`,
      type: "session.update",
      session: {
        input_audio_format: "pcm",
        sample_rate: sampleRate,
        input_audio_transcription: { language },
        turn_detection: {
          type: "server_vad",
          threshold: 0.0,
          silence_duration_ms: silenceDurationMs,
        },
      },
    });
    for (const audio of pendingAudio) {
      if (closed) return;
      sendAppend(audio);
    }
    pendingAudio = [];
    if (finishWhenOpen && !closed) {
      finishWhenOpen = false;
      sendJson({ event_id: `event_${++eventSeq}`, type: "session.finish" });
    }
  });

  socket.on("message", (data: unknown) => {
    handleMessage(data);
  });

  socket.on("error", (error: unknown) => {
    fail(new VoiceError("QWEN_REALTIME_ERROR", errorMessage(error), 502));
  });

  socket.on("close", () => {
    if (settled) return;
    if (finishing) {
      const text = segments.join("").trim();
      if (text !== "") settleResolve(text);
      else
        settleReject(
          failure ??
            new VoiceError("QWEN_REALTIME_CLOSED", "实时语音识别连接在返回结果前关闭", 502),
        );
      return;
    }
    failure = failure ?? new VoiceError("QWEN_REALTIME_CLOSED", "实时语音识别连接已关闭", 502);
    closed = true;
  });

  return {
    push(chunk: Uint8Array): void {
      if (closed || failure || chunk.byteLength === 0) return;
      const audio = bytesToBase64(chunk);
      if (!opened) {
        if (pendingAudio.length >= MAX_PENDING_CHUNKS) return;
        pendingAudio.push(audio);
        return;
      }
      sendAppend(audio);
    },

    finish(): Promise<string> {
      if (finishPromise) return finishPromise;
      if (failure) {
        finishPromise = Promise.reject(failure);
        return finishPromise;
      }
      if (settled) {
        finishPromise = Promise.resolve(segments.join("").trim());
        return finishPromise;
      }
      finishing = true;
      finishPromise = new Promise<string>((resolve, reject) => {
        resolveFinish = resolve;
        rejectFinish = reject;
        timer = setTimeout(() => {
          settleReject(
            failure ?? new VoiceError("QWEN_REALTIME_TIMEOUT", "实时语音识别收尾超时", 504),
          );
        }, timeoutMs);
        timer.unref?.();
        if (opened) {
          sendJson({ event_id: `event_${++eventSeq}`, type: "session.finish" });
        } else {
          finishWhenOpen = true;
        }
      });
      return finishPromise;
    },

    abort(): void {
      if (settled) return;
      if (finishing) {
        settleReject(new VoiceError("QWEN_REALTIME_ABORTED", "实时语音识别已中止", 502));
        return;
      }
      failure = failure ?? new VoiceError("QWEN_REALTIME_ABORTED", "实时语音识别已中止", 502);
      closed = true;
      clearTimer();
      closeSocket();
    },
  };
}
