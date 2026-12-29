import { bytesToBase64 } from "@exoskeleton/voice-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { effectScope, nextTick, shallowRef } from "vue";
import { createVoiceChatState, type VoiceChatPort, type VoiceChatState } from "./port.js";
import { type UseVoiceLoopReturn, useVoiceLoop } from "./useVoiceLoop.js";

const h = vi.hoisted(() => ({
  playQueue: [] as Array<() => void>,
  playing: false,
  captureOptions: null as null | {
    onSpeechStart: (id: string) => void;
    onSpeechEnd: (id: string) => void;
    silenceMs?: number;
  },
  threshold: 0,
}));

vi.mock("./player.js", () => ({
  createVoicePlayer: () => ({
    play: () =>
      new Promise<void>((resolve) => {
        h.playing = true;
        h.playQueue.push(() => {
          h.playing = false;
          resolve();
        });
      }),
    cancel: () => {
      h.playing = false;
      for (const resolve of h.playQueue.splice(0)) resolve();
    },
    isPlaying: () => h.playing,
  }),
}));

vi.mock("./capture.js", () => ({
  createVoiceCapture: (options: {
    onSpeechStart: (id: string) => void;
    onSpeechEnd: (id: string) => void;
    silenceMs?: number;
  }) => {
    h.captureOptions = options;
    return {
      start: async () => undefined,
      stop: () => undefined,
      setThreshold: (value: number) => {
        h.threshold = value;
      },
      isActive: () => true,
    };
  },
}));

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  readonly sent: string[] = [];
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string | ArrayBuffer | ArrayBufferView): void {
    if (typeof data === "string") this.sent.push(data);
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.(new Event("open"));
  }

  emit(message: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(message) } as MessageEvent);
  }

  messages(): Array<Record<string, unknown>> {
    return this.sent.map((line) => JSON.parse(line) as Record<string, unknown>);
  }
}

const AUDIO_BASE64 = bytesToBase64(new Uint8Array([1, 2, 3]));

const createChat = () => {
  const state = shallowRef<VoiceChatState>(createVoiceChatState({ threadId: "t-1" }));
  return {
    state,
    threadId: shallowRef("t-1"),
    isRunning: shallowRef(false),
    run: vi.fn(async () => undefined),
    stop: vi.fn(),
    stopMotion: vi.fn(),
    approve: vi.fn(async () => undefined),
    reject: vi.fn(async () => undefined),
  };
};

const flush = async (): Promise<void> => {
  for (let index = 0; index < 6; index += 1) await Promise.resolve();
  await nextTick();
};

async function setup(): Promise<{
  chat: ReturnType<typeof createChat>;
  loop: UseVoiceLoopReturn;
  socket: FakeWebSocket;
  dispose: () => void;
}> {
  FakeWebSocket.instances = [];
  h.playQueue = [];
  h.playing = false;
  h.captureOptions = null;
  vi.stubGlobal("WebSocket", FakeWebSocket);
  const chat = createChat();
  const scope = effectScope();
  let loop!: UseVoiceLoopReturn;
  scope.run(() => {
    loop = useVoiceLoop({ chat: chat as unknown as VoiceChatPort, wsUrl: "ws://test/voice" });
  });
  loop.connect();
  const socket = FakeWebSocket.instances[0];
  if (!socket) throw new Error("socket not created");
  socket.open();
  socket.emit({
    type: "session.ready",
    provider: "qwen",
    configured: true,
    asrModel: "m",
    ttsModel: "m",
    voice: "v",
  });
  await loop.start();
  return {
    chat,
    loop,
    socket,
    dispose: () => {
      loop.stop();
      scope.stop();
    },
  };
}

const pendingState = (chat: ReturnType<typeof createChat>): VoiceChatState => ({
  ...chat.state.value,
  status: "awaiting-approval",
  messages: [
    {
      id: "m-1",
      role: "assistant",
      content: "需要确认：定位",
      status: "done",
    },
  ],
  approvals: [
    {
      id: "approval-1",
      level: "write",
      message: "需要确认：定位",
      status: "pending",
    },
  ],
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useVoiceLoop", () => {
  it("默认静音断句 450ms，并把 partial 实时写进字幕", async () => {
    const ctx = await setup();
    try {
      expect(h.captureOptions?.silenceMs).toBe(450);
      ctx.socket.emit({ type: "asr.partial", utteranceId: "u-1", text: "定位到" });
      expect(ctx.loop.transcript.value).toBe("定位到");
    } finally {
      ctx.dispose();
    }
  });

  it("等待确认时语音“确认”批准当前审批，而不是打断任务", async () => {
    const ctx = await setup();
    try {
      ctx.chat.state.value = pendingState(ctx.chat);
      await flush();
      // 进入等待确认时主动播报审批提示
      const speak = ctx.socket
        .messages()
        .find((message) => message.type === "tts.speak" && message.id === "tts-1#0");
      expect(speak).toBeDefined();
      expect(String(speak?.text)).toContain("需要确认：定位");
      expect(String(speak?.text)).toContain("确认");

      ctx.socket.emit({ type: "asr.final", utteranceId: "u-1", text: "确认" });
      expect(ctx.chat.approve).toHaveBeenCalledWith("approval-1");
      expect(ctx.chat.reject).not.toHaveBeenCalled();
      expect(ctx.chat.stop).not.toHaveBeenCalled();
    } finally {
      ctx.dispose();
    }
  });

  it("等待确认时语音“取消”拒绝审批（不被当成停止指令去 abort）", async () => {
    const ctx = await setup();
    try {
      ctx.chat.state.value = pendingState(ctx.chat);
      await flush();
      ctx.socket.emit({ type: "asr.final", utteranceId: "u-2", text: "取消" });
      expect(ctx.chat.reject).toHaveBeenCalledWith("approval-1");
      expect(ctx.chat.approve).not.toHaveBeenCalled();
      expect(ctx.chat.stop).not.toHaveBeenCalled();
    } finally {
      ctx.dispose();
    }
  });

  it("助手回复按句请求 TTS：首句音频到达就预取下一句，播完再放行队列", async () => {
    const ctx = await setup();
    try {
      const base = ctx.chat.state.value;
      ctx.chat.state.value = { ...base, status: "streaming" };
      await nextTick();
      ctx.chat.state.value = {
        ...base,
        status: "idle",
        messages: [
          {
            id: "a-1",
            role: "assistant",
            content: "第一句。第二句。",
            status: "done",
          },
        ],
      };
      await flush();
      expect(ctx.loop.status.value).toBe("speaking");

      const speaks = () =>
        ctx.socket
          .messages()
          .filter((message) => message.type === "tts.speak")
          .map((message) => ({ id: message.id, text: message.text }));
      expect(speaks()).toEqual([{ id: "tts-1#0", text: "第一句。" }]);

      // 第一句音频到达：开始播放第一句并立刻预取第二句
      ctx.socket.emit({
        type: "tts.audio",
        id: "tts-1#0",
        mimeType: "audio/wav",
        data: AUDIO_BASE64,
      });
      ctx.socket.emit({ type: "tts.done", id: "tts-1#0" });
      expect(speaks()).toEqual([
        { id: "tts-1#0", text: "第一句。" },
        { id: "tts-1#1", text: "第二句。" },
      ]);
      expect(h.playQueue).toHaveLength(1);

      ctx.socket.emit({
        type: "tts.audio",
        id: "tts-1#1",
        mimeType: "audio/wav",
        data: AUDIO_BASE64,
      });
      ctx.socket.emit({ type: "tts.done", id: "tts-1#1" });
      expect(h.playQueue).toHaveLength(1);

      h.playQueue.shift()?.();
      await flush();
      expect(h.playQueue).toHaveLength(1);
      h.playQueue.shift()?.();
      await flush();
      expect(h.playQueue).toHaveLength(0);
      expect(ctx.loop.status.value).toBe("listening");
    } finally {
      ctx.dispose();
    }
  });

  it("打断后迟到的 ASR partial/final 不会重新入队，打断后新说话正常提交", async () => {
    const ctx = await setup();
    try {
      h.captureOptions?.onSpeechStart("u-old");
      ctx.loop.interrupt();
      ctx.socket.emit({ type: "asr.partial", utteranceId: "u-old", text: "迟到字幕" });
      expect(ctx.loop.transcript.value).toBe("");
      ctx.socket.emit({ type: "asr.final", utteranceId: "u-old", text: "定位到上海" });
      expect(ctx.chat.run).not.toHaveBeenCalled();
      expect(ctx.loop.queue.value).toEqual([]);

      h.captureOptions?.onSpeechStart("u-new");
      ctx.socket.emit({ type: "asr.final", utteranceId: "u-new", text: "放大地图" });
      expect(ctx.chat.run).toHaveBeenCalledWith("放大地图");
    } finally {
      ctx.dispose();
    }
  });

  it("等待确认时语音“取消”拒绝审批，latest-wins 下不再保留待办队列", async () => {
    const ctx = await setup();
    try {
      ctx.chat.state.value = { ...ctx.chat.state.value, status: "streaming" };
      await nextTick();
      ctx.socket.emit({ type: "asr.final", utteranceId: "u-1", text: "放大地图" });
      expect(ctx.chat.run).toHaveBeenCalledWith("放大地图");
      expect(ctx.loop.queue.value).toEqual([]);

      ctx.chat.state.value = pendingState(ctx.chat);
      await flush();
      ctx.socket.emit({ type: "asr.final", utteranceId: "u-2", text: "取消" });
      expect(ctx.chat.reject).toHaveBeenCalledWith("approval-1");
      expect(ctx.loop.queue.value).toEqual([]);
    } finally {
      ctx.dispose();
    }
  });

  it("线程切换：停播报、清 TaskLane 队列、推进 speechEpoch 丢弃旧句识别", async () => {
    const ctx = await setup();
    try {
      const base = ctx.chat.state.value;
      h.captureOptions?.onSpeechStart("u-old");
      ctx.chat.state.value = { ...base, status: "streaming" };
      await nextTick();
      ctx.chat.state.value = {
        ...base,
        status: "idle",
        messages: [
          {
            id: "a-thread-1",
            role: "assistant",
            content: "第一句。",
            status: "done",
          },
        ],
      };
      await flush();
      ctx.socket.emit({
        type: "tts.audio",
        id: "tts-1#0",
        mimeType: "audio/wav",
        data: AUDIO_BASE64,
      });
      await flush();
      expect(ctx.loop.status.value).toBe("speaking");
      expect(h.playQueue).toHaveLength(1);

      // 忙时说话 latest-wins：立即 abort 旧 run 并启动新话，不进入待办队列
      ctx.chat.state.value = { ...ctx.chat.state.value, status: "streaming" };
      await nextTick();
      ctx.socket.emit({ type: "asr.final", utteranceId: "u-q", text: "旧线程待办" });
      expect(ctx.chat.run).toHaveBeenCalledWith("旧线程待办");
      expect(ctx.loop.queue.value).toEqual([]);
      ctx.chat.stop.mockClear();
      ctx.chat.run.mockClear();

      // 切换线程（桥接层同步重置为新的空线程状态）
      ctx.chat.threadId.value = "t-2";
      ctx.chat.state.value = createVoiceChatState({ threadId: "t-2" });
      await flush();

      expect(ctx.loop.queue.value).toEqual([]);
      expect(h.playQueue).toHaveLength(0);
      expect(ctx.chat.stop).toHaveBeenCalled();
      const cancels = ctx.socket.messages().filter((message) => message.type === "tts.cancel");
      expect(cancels.some((message) => message.id === undefined)).toBe(true);
      expect(ctx.loop.transcript.value).toBe("");
      expect(ctx.loop.status.value).toBe("listening");

      // 切换前已开口的迟到 final 不提交
      ctx.socket.emit({ type: "asr.final", utteranceId: "u-old", text: "旧线程迟到" });
      expect(ctx.chat.run).not.toHaveBeenCalledWith("旧线程迟到");

      // 新线程开口正常提交
      h.captureOptions?.onSpeechStart("u-new");
      ctx.socket.emit({ type: "asr.final", utteranceId: "u-new", text: "新线程说话" });
      expect(ctx.chat.run).toHaveBeenCalledWith("新线程说话");
    } finally {
      ctx.dispose();
    }
  });

  it("播报时用户开口立即停播报并取消后续句子合成", async () => {
    const ctx = await setup();
    try {
      const base = ctx.chat.state.value;
      ctx.chat.state.value = { ...base, status: "streaming" };
      await nextTick();
      ctx.chat.state.value = {
        ...base,
        status: "idle",
        messages: [
          {
            id: "a-2",
            role: "assistant",
            content: "第一句。第二句。",
            status: "done",
          },
        ],
      };
      await flush();
      ctx.socket.emit({
        type: "tts.audio",
        id: "tts-1#0",
        mimeType: "audio/wav",
        data: AUDIO_BASE64,
      });
      expect(h.playQueue).toHaveLength(1);

      h.captureOptions?.onSpeechStart("u-9");
      await flush();
      const cancels = ctx.socket.messages().filter((message) => message.type === "tts.cancel");
      expect(cancels.length).toBeGreaterThan(0);
      expect(cancels.some((message) => message.id === undefined)).toBe(true);
      expect(h.playQueue).toHaveLength(0);
      expect(ctx.loop.status.value).toBe("listening");
    } finally {
      ctx.dispose();
    }
  });

  // ===== 抢占（latest-wins）语义：四类不跟手场景回归 =====

  it("任务执行中收到新指令：立即 abort 旧 run 并启动新话（latest-wins），不排队", async () => {
    const ctx = await setup();
    try {
      ctx.chat.state.value = { ...ctx.chat.state.value, status: "streaming" };
      await nextTick();
      ctx.socket.emit({ type: "asr.final", utteranceId: "u-busy", text: "定位上海" });
      expect(ctx.chat.stop).toHaveBeenCalled();
      expect(ctx.chat.stopMotion).toHaveBeenCalled();
      expect(ctx.chat.run).toHaveBeenCalledWith("定位上海");
      expect(ctx.loop.queue.value).toEqual([]);
    } finally {
      ctx.dispose();
    }
  });

  it("任务执行中用户开口（speech_started）：立即 abort 当前 run 并停止持续运动", async () => {
    const ctx = await setup();
    try {
      ctx.chat.state.value = { ...ctx.chat.state.value, status: "streaming" };
      await nextTick();
      h.captureOptions?.onSpeechStart("u-preempt");
      expect(ctx.chat.stop).toHaveBeenCalled();
      expect(ctx.chat.stopMotion).toHaveBeenCalled();
    } finally {
      ctx.dispose();
    }
  });

  it("任务已结束但仍有持续运动时开口：调用 stopMotion（camera_stop 口径）", async () => {
    const ctx = await setup();
    try {
      h.captureOptions?.onSpeechStart("u-motion");
      expect(ctx.chat.stopMotion).toHaveBeenCalled();
      expect(ctx.chat.stop).not.toHaveBeenCalled();
    } finally {
      ctx.dispose();
    }
  });

  it("旧回复 TTS 未播完时新指令立即执行，不阻塞等旧播报结束", async () => {
    const ctx = await setup();
    try {
      const base = ctx.chat.state.value;
      ctx.chat.state.value = { ...base, status: "streaming" };
      await nextTick();
      ctx.socket.emit({ type: "asr.final", utteranceId: "u-new", text: "定位北京" });

      // 旧 run 结束并开始播报旧回复；不发 tts.audio，旧播报保持未完成
      ctx.chat.state.value = {
        ...base,
        status: "idle",
        messages: [
          {
            id: "old-reply",
            role: "assistant",
            content: "旧回复内容。",
            status: "done",
          },
        ],
      };
      await flush();

      expect(ctx.chat.run).toHaveBeenCalledWith("定位北京");
    } finally {
      ctx.dispose();
    }
  });

  it("等待确认时普通新指令：自动取消旧审批并执行新话，不排队", async () => {
    const ctx = await setup();
    try {
      ctx.chat.state.value = pendingState(ctx.chat);
      await flush();
      ctx.socket.emit({ type: "asr.final", utteranceId: "u-approval", text: "放大地图" });
      await flush();
      const cancelled =
        ctx.chat.stop.mock.calls.length > 0 || ctx.chat.reject.mock.calls.length > 0;
      expect(cancelled).toBe(true);
      expect(ctx.chat.run).toHaveBeenCalledWith("放大地图");
      expect(ctx.loop.queue.value).toEqual([]);
    } finally {
      ctx.dispose();
    }
  });

  it("被打断后迟到的旧 assistant 消息不再自动播报（代际隔离）", async () => {
    const ctx = await setup();
    try {
      const base = ctx.chat.state.value;
      ctx.chat.state.value = {
        ...base,
        status: "streaming",
        messages: [{ id: "u-old", role: "user", content: "旧问题", status: "done" }],
      };
      await nextTick();
      ctx.loop.interrupt();

      ctx.chat.state.value = {
        ...base,
        status: "idle",
        messages: [
          { id: "u-old", role: "user", content: "旧问题", status: "done" },
          {
            id: "old-assistant",
            role: "assistant",
            content: "旧的迟到回复。",
            status: "done",
          },
        ],
      };
      await flush();

      const speaks = ctx.socket.messages().filter((message) => message.type === "tts.speak");
      expect(speaks.some((message) => String(message.text).includes("旧的迟到回复"))).toBe(false);
    } finally {
      ctx.dispose();
    }
  });

  it("多个待审批逐项确认，并提示剩余数量", async () => {
    const ctx = await setup();
    try {
      const base = pendingState(ctx.chat);
      ctx.chat.state.value = {
        ...base,
        approvals: [
          { id: "approval-1", level: "write", message: "需要确认：定位", status: "pending" },
          { id: "approval-2", level: "write", message: "需要确认：放大", status: "pending" },
        ],
      };
      await flush();

      const speaks = () =>
        ctx.socket.messages().filter((message) => message.type === "tts.speak");
      expect(String(speaks().at(-1)?.text)).toContain("还有 1 项待确认");
      expect(String(speaks().at(-1)?.text)).toContain("需要确认：定位");

      ctx.socket.emit({ type: "asr.final", utteranceId: "u-multi-1", text: "确认" });
      expect(ctx.chat.approve).toHaveBeenCalledWith("approval-1");
      expect(String(speaks().at(-1)?.text)).toContain("还剩 1 项待确认");
      expect(String(speaks().at(-1)?.text)).toContain("需要确认：放大");

      ctx.socket.emit({ type: "asr.final", utteranceId: "u-multi-2", text: "确认" });
      expect(ctx.chat.approve).toHaveBeenCalledWith("approval-2");
    } finally {
      ctx.dispose();
    }
  });
});
