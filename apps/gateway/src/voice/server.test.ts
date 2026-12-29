import http from "node:http";
import type { AddressInfo } from "node:net";
import type {
  VoiceAdapter,
  VoiceServerMessage,
  VoiceStreamTranscribeHandlers,
  VoiceStreamTranscriber,
} from "@exoskeleton/voice-core";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createVoiceServer, defaultOriginAllowed, type VoiceServer } from "./server.js";

interface FakeAdapter extends VoiceAdapter {
  transcriptions: Array<{ audio: Uint8Array; sampleRate: number }>;
  pendingSpeech: Array<() => void>;
}

function createFakeAdapter(): FakeAdapter {
  const transcriptions: FakeAdapter["transcriptions"] = [];
  const pendingSpeech: FakeAdapter["pendingSpeech"] = [];
  return {
    transcriptions,
    pendingSpeech,
    info: () => ({
      provider: "fake",
      configured: true,
      asrModel: "fake-asr",
      ttsModel: "fake-tts",
      voice: "Cherry",
    }),
    transcribe: async (input) => {
      transcriptions.push(input);
      return "定位到北京";
    },
    synthesize: async (input) => {
      if (input.text === "慢") {
        await new Promise<void>((resolve) => {
          input.signal?.addEventListener("abort", () => resolve(), { once: true });
          pendingSpeech.push(resolve);
        });
        if (input.signal?.aborted) throw new Error("aborted");
      }
      return { audio: new Uint8Array([1, 2, 3]), mimeType: "audio/wav" };
    },
  };
}

interface StreamingBehavior {
  finish: "text" | "empty" | "reject";
  partials?: string[];
}

function createStreamingAdapter(behavior: StreamingBehavior): FakeAdapter & {
  streamedChunks: Uint8Array[];
  aborted: number;
  handlers: VoiceStreamTranscribeHandlers[];
} {
  const base = createFakeAdapter();
  const streamedChunks: Uint8Array[] = [];
  const handlers: VoiceStreamTranscribeHandlers[] = [];
  const state = { aborted: 0 };
  return {
    ...base,
    streamedChunks,
    handlers,
    get aborted() {
      return state.aborted;
    },
    streamTranscribe(_input, nextHandlers) {
      if (nextHandlers) handlers.push(nextHandlers);
      const transcriber: VoiceStreamTranscriber = {
        push(chunk) {
          streamedChunks.push(chunk);
          const index = streamedChunks.length - 1;
          const partial = behavior.partials?.[index];
          if (partial !== undefined) nextHandlers?.onPartial?.(partial);
        },
        finish() {
          if (behavior.finish === "reject") return Promise.reject(new Error("stream failed"));
          if (behavior.finish === "empty") return Promise.resolve("");
          return Promise.resolve("定位到北京");
        },
        abort() {
          state.aborted += 1;
        },
      };
      return transcriber;
    },
  };
}

const start = async (
  adapter: VoiceAdapter,
): Promise<{ port: number; voice: VoiceServer; server: http.Server }> => {
  const voice = createVoiceServer({ adapter });
  const server = http.createServer();
  server.on("upgrade", (req, socket, head) => voice.handleUpgrade(req, socket, head));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as AddressInfo).port, voice, server };
};

interface Inbox {
  queue: VoiceServerMessage[];
  waiters: Array<(message: VoiceServerMessage) => void>;
}

const inboxes = new WeakMap<WebSocket, Inbox>();
const inboxOf = (ws: WebSocket): Inbox => {
  const inbox = inboxes.get(ws);
  if (inbox) return inbox;
  const created: Inbox = { queue: [], waiters: [] };
  inboxes.set(ws, created);
  ws.on("message", (data) => {
    const message = JSON.parse(data.toString()) as VoiceServerMessage;
    const waiter = created.waiters.shift();
    if (waiter) waiter(message);
    else created.queue.push(message);
  });
  return created;
};

const connect = async (port: number): Promise<WebSocket> => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/voice`);
  inboxOf(ws);
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  return ws;
};

const nextMessage = (ws: WebSocket): Promise<VoiceServerMessage> => {
  const inbox = inboxOf(ws);
  const queued = inbox.queue.shift();
  if (queued) return Promise.resolve(queued);
  return new Promise((resolve) => {
    inbox.waiters.push(resolve);
  });
};

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

describe("voice WebSocket 协议", () => {
  it("session.start → session.ready；语音片段收集后返回 asr.final", async () => {
    const adapter = createFakeAdapter();
    const { port, voice, server } = await start(adapter);
    cleanups.push(() => {
      voice.close();
      server.close();
    });
    const ws = await connect(port);
    cleanups.push(() => ws.close());

    ws.send(
      JSON.stringify({
        type: "session.start",
        audio: { format: "pcm16", sampleRate: 16_000 },
        tts: true,
      }),
    );
    const ready = await nextMessage(ws);
    expect(ready).toMatchObject({ type: "session.ready", provider: "fake", configured: true });

    ws.send(JSON.stringify({ type: "input.speech_started", utteranceId: "u1" }));
    ws.send(new Uint8Array([1, 2, 3, 4]));
    ws.send(new Uint8Array([5, 6]));
    ws.send(JSON.stringify({ type: "input.speech_ended", utteranceId: "u1" }));

    const final = await nextMessage(ws);
    expect(final).toEqual({ type: "asr.final", utteranceId: "u1", text: "定位到北京" });
    expect(adapter.transcriptions).toHaveLength(1);
    expect(Array.from(adapter.transcriptions[0]?.audio ?? [])).toEqual([1, 2, 3, 4, 5, 6]);
    expect(adapter.transcriptions[0]?.sampleRate).toBe(16_000);
  });

  it("流式 adapter：说话期间转发 asr.partial，结束后用流式 final 不调用批量转写", async () => {
    const adapter = createStreamingAdapter({
      finish: "text",
      partials: ["定位", "定位到北京"],
    });
    const { port, voice, server } = await start(adapter);
    cleanups.push(() => {
      voice.close();
      server.close();
    });
    const ws = await connect(port);
    cleanups.push(() => ws.close());

    ws.send(
      JSON.stringify({
        type: "session.start",
        audio: { format: "pcm16", sampleRate: 16_000 },
        tts: true,
      }),
    );
    await nextMessage(ws);

    ws.send(JSON.stringify({ type: "input.speech_started", utteranceId: "u2" }));
    ws.send(new Uint8Array([1, 2]));
    expect(await nextMessage(ws)).toEqual({
      type: "asr.partial",
      utteranceId: "u2",
      text: "定位",
    });
    ws.send(new Uint8Array([3, 4]));
    expect(await nextMessage(ws)).toEqual({
      type: "asr.partial",
      utteranceId: "u2",
      text: "定位到北京",
    });
    ws.send(JSON.stringify({ type: "input.speech_ended", utteranceId: "u2" }));

    expect(await nextMessage(ws)).toEqual({
      type: "asr.final",
      utteranceId: "u2",
      text: "定位到北京",
    });
    expect(adapter.transcriptions).toHaveLength(0);
    expect(adapter.streamedChunks.map((chunk) => Array.from(chunk))).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect(adapter.handlers).toHaveLength(1);
  });

  it("流式结果为空时回退整段转写，且只发一次 asr.final", async () => {
    const adapter = createStreamingAdapter({ finish: "empty" });
    const { port, voice, server } = await start(adapter);
    cleanups.push(() => {
      voice.close();
      server.close();
    });
    const ws = await connect(port);
    cleanups.push(() => ws.close());
    ws.send(
      JSON.stringify({
        type: "session.start",
        audio: { format: "pcm16", sampleRate: 16_000 },
        tts: true,
      }),
    );
    await nextMessage(ws);

    ws.send(JSON.stringify({ type: "input.speech_started", utteranceId: "u3" }));
    ws.send(new Uint8Array([9, 8]));
    ws.send(JSON.stringify({ type: "input.speech_ended", utteranceId: "u3" }));

    expect(await nextMessage(ws)).toEqual({
      type: "asr.final",
      utteranceId: "u3",
      text: "定位到北京",
    });
    expect(adapter.transcriptions).toHaveLength(1);
    expect(Array.from(adapter.transcriptions[0]?.audio ?? [])).toEqual([9, 8]);
    expect(adapter.aborted).toBe(1);
  });

  it("流式识别抛错时回退整段转写，不把内部错误发给前端", async () => {
    const adapter = createStreamingAdapter({ finish: "reject" });
    const { port, voice, server } = await start(adapter);
    cleanups.push(() => {
      voice.close();
      server.close();
    });
    const ws = await connect(port);
    cleanups.push(() => ws.close());
    ws.send(
      JSON.stringify({
        type: "session.start",
        audio: { format: "pcm16", sampleRate: 16_000 },
        tts: true,
      }),
    );
    await nextMessage(ws);

    ws.send(JSON.stringify({ type: "input.speech_started", utteranceId: "u4" }));
    ws.send(new Uint8Array([5]));
    ws.send(JSON.stringify({ type: "input.speech_ended", utteranceId: "u4" }));

    expect(await nextMessage(ws)).toEqual({
      type: "asr.final",
      utteranceId: "u4",
      text: "定位到北京",
    });
    expect(adapter.transcriptions).toHaveLength(1);
  });

  it("tts.speak 返回 audio + done；tts.cancel 中止进行中的合成", async () => {
    const adapter = createFakeAdapter();
    const { port, voice, server } = await start(adapter);
    cleanups.push(() => {
      voice.close();
      server.close();
    });
    const ws = await connect(port);
    cleanups.push(() => ws.close());
    ws.send(
      JSON.stringify({
        type: "session.start",
        audio: { format: "pcm16", sampleRate: 16_000 },
        tts: true,
      }),
    );
    await nextMessage(ws);

    ws.send(JSON.stringify({ type: "tts.speak", id: "t1", text: "好的" }));
    const audio = await nextMessage(ws);
    expect(audio).toMatchObject({ type: "tts.audio", id: "t1", mimeType: "audio/wav" });
    expect(await nextMessage(ws)).toEqual({ type: "tts.done", id: "t1" });

    ws.send(JSON.stringify({ type: "tts.speak", id: "t2", text: "慢" }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    ws.send(JSON.stringify({ type: "tts.cancel", id: "t2" }));
    expect(await nextMessage(ws)).toEqual({ type: "tts.cancelled", id: "t2" });
  });

  it("未 session.start 发其他消息返回 SESSION_NOT_STARTED", async () => {
    const adapter = createFakeAdapter();
    const { port, voice, server } = await start(adapter);
    cleanups.push(() => {
      voice.close();
      server.close();
    });
    const ws = await connect(port);
    cleanups.push(() => ws.close());
    ws.send(JSON.stringify({ type: "tts.speak", id: "t1", text: "你好" }));
    expect(await nextMessage(ws)).toMatchObject({ type: "error", code: "SESSION_NOT_STARTED" });
  });

  it("Origin 校验允许同源/本机，拒绝第三方", () => {
    expect(defaultOriginAllowed(undefined, "127.0.0.1:4097")).toBe(true);
    expect(defaultOriginAllowed("http://127.0.0.1:4097", "127.0.0.1:4097")).toBe(true);
    expect(defaultOriginAllowed("http://localhost:5175", "127.0.0.1:4097")).toBe(true);
    expect(defaultOriginAllowed("https://evil.example", "127.0.0.1:4097")).toBe(false);
  });
});
