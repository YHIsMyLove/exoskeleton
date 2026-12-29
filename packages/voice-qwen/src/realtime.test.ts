import { describe, expect, it } from "vitest";
import { createQwenRealtimeTranscriber, type RealtimeSocket } from "./realtime.js";

class FakeSocket implements RealtimeSocket {
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  closed = false;
  private listeners = new Map<string, Array<(arg?: unknown) => void>>();

  constructor(
    readonly url: string,
    readonly headers: Record<string, string>,
  ) {}

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  on(event: "open" | "message" | "error" | "close", listener: (arg?: unknown) => void): unknown {
    const list = this.listeners.get(event) ?? [];
    list.push(listener);
    this.listeners.set(event, list);
    return this;
  }

  emit(event: string, arg?: unknown): void {
    if (event === "open") this.readyState = 1;
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(arg);
  }
}

function setup(overrides: Partial<Parameters<typeof createQwenRealtimeTranscriber>[0]> = {}) {
  const sockets: FakeSocket[] = [];
  const partials: string[] = [];
  const transcriber = createQwenRealtimeTranscriber(
    {
      apiKey: "sk-test",
      socketFactory: (url, headers) => {
        const socket = new FakeSocket(url, headers);
        sockets.push(socket);
        return socket;
      },
      ...overrides,
    },
    { sampleRate: 16_000, language: "zh" },
    { onPartial: (text) => partials.push(text) },
  );
  const socket = sockets[0];
  if (!socket) throw new Error("socket not created");
  return { socket, transcriber, partials };
}

describe("Qwen 实时语音识别", () => {
  it("连接参数、session.update、音频预缓冲与 partial 拼接", async () => {
    const { socket, transcriber, partials } = setup();
    expect(socket.url).toBe(
      "wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3-asr-flash-realtime",
    );
    expect(socket.headers.Authorization).toBe("Bearer sk-test");
    expect(socket.headers["OpenAI-Beta"]).toBe("realtime=v1");

    // 未 open 时先缓存音频，open 后紧跟 session.update 刷出
    transcriber.push(new Uint8Array([1, 2, 3]));
    expect(socket.sent).toHaveLength(0);

    socket.emit("open");
    expect(socket.sent[0]).toMatchObject({
      type: "session.update",
      session: {
        input_audio_format: "pcm",
        sample_rate: 16_000,
        input_audio_transcription: { language: "zh" },
        turn_detection: { type: "server_vad", threshold: 0, silence_duration_ms: 450 },
      },
    });
    expect(socket.sent[1]).toMatchObject({
      type: "input_audio_buffer.append",
      audio: Buffer.from([1, 2, 3]).toString("base64"),
    });

    transcriber.push(new Uint8Array([4, 5]));
    expect(socket.sent[2]).toMatchObject({ type: "input_audio_buffer.append" });

    socket.emit(
      "message",
      JSON.stringify({
        type: "conversation.item.input_audio_transcription.text",
        text: "",
        stash: "定位",
      }),
    );
    socket.emit(
      "message",
      JSON.stringify({
        type: "conversation.item.input_audio_transcription.text",
        text: "定位",
        stash: "到北京",
      }),
    );
    expect(partials).toEqual(["定位", "定位到北京"]);

    socket.emit(
      "message",
      JSON.stringify({
        type: "conversation.item.input_audio_transcription.completed",
        transcript: "定位到北京",
      }),
    );
    socket.emit(
      "message",
      JSON.stringify({
        type: "conversation.item.input_audio_transcription.text",
        text: "",
        stash: "好的",
      }),
    );
    expect(partials.at(-1)).toBe("定位到北京好的");

    const finished = transcriber.finish();
    expect(socket.sent.at(-1)).toMatchObject({ type: "session.finish" });
    socket.emit("message", JSON.stringify({ type: "session.finished" }));
    await expect(finished).resolves.toBe("定位到北京");
    expect(socket.closed).toBe(true);
  });

  it("会话在 open 前就被 finish：open 后按顺序刷缓冲并发送 session.finish", async () => {
    const { socket, transcriber } = setup();
    transcriber.push(new Uint8Array([7]));
    const finished = transcriber.finish();
    socket.emit("open");
    expect(socket.sent.map((event) => event.type)).toEqual([
      "session.update",
      "input_audio_buffer.append",
      "session.finish",
    ]);
    socket.emit("message", JSON.stringify({ type: "session.finished" }));
    await expect(finished).resolves.toBe("");
  });

  it("服务端 error 会让 finish 拒绝（由网关回退整段转写）", async () => {
    const { socket, transcriber } = setup();
    socket.emit("open");
    socket.emit("message", JSON.stringify({ type: "error", error: { message: "quota exceeded" } }));
    await expect(transcriber.finish()).rejects.toThrow("quota exceeded");
  });

  it("收尾超时会拒绝；abort 后续 finish 也拒绝", async () => {
    const timed = setup({ timeoutMs: 20 });
    timed.socket.emit("open");
    await expect(timed.transcriber.finish()).rejects.toThrow("超时");

    const aborted = setup();
    aborted.socket.emit("open");
    aborted.transcriber.abort();
    await expect(aborted.transcriber.finish()).rejects.toThrow("已中止");
  });
});
