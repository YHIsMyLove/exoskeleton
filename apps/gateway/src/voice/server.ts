/**
 * `/voice` WebSocket gateway：EXO Voice Protocol 的服务端入口。
 *
 * 只做协议编排（utterance 音频收集、并发 TTS 取消、错误映射），具体转写/合成交给
 * VoiceAdapter；未来接豆包/OpenAI Realtime 只替换 adapter，不改本文件与前端。
 */
import type http from "node:http";
import type { Duplex } from "node:stream";
import {
  bytesToBase64,
  isVoiceClientMessage,
  type VoiceAdapter,
  type VoiceClientMessage,
  type VoiceServerMessage,
  type VoiceStreamTranscriber,
} from "@exoskeleton/voice-core";
import { type RawData, WebSocket, WebSocketServer } from "ws";

export interface VoiceServer {
  handleUpgrade(req: http.IncomingMessage, socket: Duplex, head: Buffer): void;
  close(): void;
}

export interface VoiceServerOptions {
  adapter: VoiceAdapter;
  /** 允许的 Origin：缺省允许同源与 localhost 回环。 */
  isOriginAllowed?: (origin: string | undefined, host: string | undefined) => boolean;
}

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
/** 流式识别收尾等待上限：超时自动回退整段转写，不让一句卡死。 */
const STREAM_FINISH_TIMEOUT_MS = 10_000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function defaultOriginAllowed(
  origin: string | undefined,
  host: string | undefined,
): boolean {
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    if (LOCAL_HOSTNAMES.has(parsed.hostname)) return true;
    return host !== undefined && parsed.host === host;
  } catch {
    return false;
  }
}

function rawToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function errorPayload(error: unknown, extra: Record<string, unknown> = {}): VoiceServerMessage {
  const record = error as { code?: unknown; message?: unknown } | null;
  const code = typeof record?.code === "string" && record.code ? record.code : "VOICE_ERROR";
  const message =
    typeof record?.message === "string" && record.message
      ? record.message
      : error instanceof Error
        ? error.message
        : String(error);
  return { type: "error", code, message, ...extra } as VoiceServerMessage;
}

function rejectUpgrade(socket: Duplex, status: string): void {
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

export function createVoiceServer(options: VoiceServerOptions): VoiceServer {
  const originAllowed = options.isOriginAllowed ?? defaultOriginAllowed;
  const wss = new WebSocketServer({ noServer: true });
  const sockets = new Set<WebSocket>();

  const handleConnection = (ws: WebSocket): void => {
    sockets.add(ws);
    let closed = false;
    let started = false;
    let sampleRate = 16_000;
    let collecting = false;
    let currentUtteranceId: string | null = null;
    let frames: Buffer[] = [];
    /** 当前话轮的流式识别器；失败/为空时回退到整段 transcribe。 */
    let stream: { utteranceId: string; transcriber: VoiceStreamTranscriber } | null = null;
    const activeTts = new Map<string, AbortController>();

    const send = (message: VoiceServerMessage): void => {
      if (closed || ws.readyState !== WebSocket.OPEN) return;
      ws.send(JSON.stringify(message));
    };

    const dropStream = (): void => {
      const current = stream;
      stream = null;
      if (!current) return;
      try {
        current.transcriber.abort();
      } catch {
        // 忽略清理错误
      }
    };

    const sendFinalFromBatch = (utteranceId: string, audio: Buffer): void => {
      void options.adapter
        .transcribe({ audio: new Uint8Array(audio), sampleRate })
        .then((text) => {
          send({ type: "asr.final", utteranceId, text });
        })
        .catch((error: unknown) => {
          send(errorPayload(error, { utteranceId }));
        });
    };

    /** 先等流式收尾；结果为空或失败时回退整段转写（此时仍保留完整帧）。 */
    const finishStream = (
      utteranceId: string,
      audio: Buffer,
      transcriber: VoiceStreamTranscriber,
    ): void => {
      let settled = false;
      const fallback = (): void => {
        if (settled) return;
        settled = true;
        sendFinalFromBatch(utteranceId, audio);
      };
      void withTimeout(transcriber.finish(), STREAM_FINISH_TIMEOUT_MS, "流式识别超时")
        .then((text) => {
          const trimmed = typeof text === "string" ? text.trim() : "";
          if (trimmed === "") {
            try {
              transcriber.abort();
            } catch {
              // 忽略清理错误
            }
            fallback();
            return;
          }
          if (settled) return;
          settled = true;
          send({ type: "asr.final", utteranceId, text: trimmed });
        })
        .catch(() => {
          try {
            transcriber.abort();
          } catch {
            // 忽略清理错误
          }
          fallback();
        });
    };

    const cancelTts = (id: string): void => {
      const controller = activeTts.get(id);
      if (!controller) return;
      controller.abort();
      activeTts.delete(id);
      send({ type: "tts.cancelled", id });
    };

    const handleMessage = (message: VoiceClientMessage): void => {
      if (message.type === "session.stop") {
        ws.close();
        return;
      }
      if (message.type === "session.start") {
        started = true;
        sampleRate = Number.isFinite(message.audio.sampleRate) ? message.audio.sampleRate : 16_000;
        const info = options.adapter.info();
        send({ type: "session.ready", ...info });
        return;
      }
      if (!started) {
        send({
          type: "error",
          code: "SESSION_NOT_STARTED",
          message: "请先发送 session.start",
        });
        return;
      }

      switch (message.type) {
        case "input.speech_started": {
          dropStream();
          collecting = true;
          currentUtteranceId = message.utteranceId;
          frames = [];
          const utteranceId = message.utteranceId;
          if (options.adapter.streamTranscribe) {
            try {
              const transcriber = options.adapter.streamTranscribe(
                { sampleRate },
                {
                  onPartial: (text) => {
                    const trimmed = text.trim();
                    if (trimmed === "" || currentUtteranceId !== utteranceId) return;
                    send({ type: "asr.partial", utteranceId, text: trimmed });
                  },
                },
              );
              stream = { utteranceId, transcriber };
            } catch {
              // 流式初始化失败：保留整段收集，结束后走批量转写
              stream = null;
            }
          }
          return;
        }
        case "input.speech_ended": {
          if (!collecting || currentUtteranceId !== message.utteranceId) return;
          collecting = false;
          const utteranceId = currentUtteranceId;
          const audio = Buffer.concat(frames);
          frames = [];
          currentUtteranceId = null;
          const activeStream = stream;
          stream = null;
          if (audio.byteLength === 0) {
            if (activeStream) {
              try {
                activeStream.transcriber.abort();
              } catch {
                // 忽略清理错误
              }
            }
            return;
          }
          if (activeStream) finishStream(utteranceId, audio, activeStream.transcriber);
          else sendFinalFromBatch(utteranceId, audio);
          return;
        }
        case "tts.speak": {
          const text = message.text.trim();
          if (text === "") return;
          cancelTts(message.id);
          const controller = new AbortController();
          activeTts.set(message.id, controller);
          void options.adapter
            .synthesize({
              text,
              ...(message.voice === undefined ? {} : { voice: message.voice }),
              signal: controller.signal,
            })
            .then((result) => {
              if (controller.signal.aborted || closed) return;
              activeTts.delete(message.id);
              send({
                type: "tts.audio",
                id: message.id,
                mimeType: result.mimeType,
                data: bytesToBase64(result.audio),
              });
              send({ type: "tts.done", id: message.id });
            })
            .catch((error: unknown) => {
              if (controller.signal.aborted || closed) return;
              activeTts.delete(message.id);
              send(errorPayload(error, { requestId: message.id }));
            });
          return;
        }
        case "tts.cancel": {
          if (message.id !== undefined) {
            cancelTts(message.id);
          } else {
            for (const id of [...activeTts.keys()]) cancelTts(id);
          }
          return;
        }
        default:
          return;
      }
    };

    ws.on("message", (data: RawData, isBinary: boolean) => {
      if (isBinary) {
        if (collecting && currentUtteranceId !== null) {
          const chunk = rawToBuffer(data);
          frames.push(chunk);
          const activeStream = stream;
          if (activeStream && activeStream.utteranceId === currentUtteranceId) {
            try {
              activeStream.transcriber.push(new Uint8Array(chunk));
            } catch {
              // 流式推送失败不丢整段音频，结束时回退批量转写
            }
          }
        }
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawToBuffer(data).toString("utf8"));
      } catch {
        send({ type: "error", code: "INVALID_JSON", message: "消息不是合法 JSON" });
        return;
      }
      if (!isVoiceClientMessage(parsed)) {
        send({ type: "error", code: "INVALID_MESSAGE", message: "未知的语音消息类型" });
        return;
      }
      handleMessage(parsed);
    });

    ws.on("close", () => {
      closed = true;
      sockets.delete(ws);
      for (const controller of activeTts.values()) controller.abort();
      activeTts.clear();
      frames = [];
      dropStream();
    });

    ws.on("error", () => {
      // 连接级错误交给 close 清理
    });
  };

  return {
    handleUpgrade(req, socket, head) {
      if (!originAllowed(req.headers.origin, req.headers.host)) {
        rejectUpgrade(socket, "403 Forbidden");
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        handleConnection(ws);
      });
    },

    close() {
      for (const ws of sockets) ws.terminate();
      sockets.clear();
      wss.close();
    },
  };
}
