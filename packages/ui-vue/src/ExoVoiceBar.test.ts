import { type AguiAgent, createInitialState } from "@exoskeleton/ui-core";
import { mount } from "@vue/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { shallowRef } from "vue";
import ExoVoiceBar from "./ExoVoiceBar.vue";
import type { UseExoChatReturn } from "./useExoChat.js";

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
}

const createChat = (): UseExoChatReturn =>
  ({
    state: shallowRef(createInitialState({ threadId: "t-1", locale: "zh-CN" })),
    send: vi.fn(),
    abort: vi.fn(),
    approve: vi.fn(),
    reject: vi.fn(),
    retry: vi.fn(),
    newThread: vi.fn(),
    setLocale: vi.fn(),
    chat: {} as AguiAgent & never,
  }) as unknown as UseExoChatReturn;

function sessionStartFor(props: Record<string, unknown> = {}): Record<string, unknown> {
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  const wrapper = mount(ExoVoiceBar, { props: { chat: createChat(), ...props } });
  const socket = FakeWebSocket.instances[0];
  expect(socket).toBeDefined();
  socket?.open();
  const start = socket?.sent
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .find((message) => message.type === "session.start");
  expect(start).toBeDefined();
  wrapper.unmount();
  return start as Record<string, unknown>;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ExoVoiceBar.vue", () => {
  it("未传 tts 时默认开启 TTS（不被 Boolean prop 缺省值误关）", () => {
    expect(sessionStartFor().tts).toBe(true);
  });

  it("显式传 tts=false 时关闭 TTS", () => {
    expect(sessionStartFor({ tts: false }).tts).toBe(false);
  });
});
