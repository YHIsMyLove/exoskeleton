import { afterEach, describe, expect, it, vi } from "vitest";
import { createSentenceSpeaker, type SpeechAudio } from "./sentence-speaker.js";

const audioOf = (tag: string): SpeechAudio => ({
  data: new Uint8Array([tag.charCodeAt(0)]),
  mimeType: "audio/wav",
});

function deferred(): { promise: Promise<void>; resolve: () => void; reject: () => void } {
  let resolve!: () => void;
  let reject!: () => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

afterEach(() => {
  vi.useRealTimers();
});

describe("createSentenceSpeaker", () => {
  it("逐句请求并按序播放，音频到达即预取下一句", async () => {
    const requests: Array<{ id: string; text: string }> = [];
    const cancels: string[] = [];
    const plays: Array<{ tag: string; gate: ReturnType<typeof deferred> }> = [];
    const started: string[] = [];
    const finished: string[] = [];
    const speaker = createSentenceSpeaker({
      request: (id, text) => {
        requests.push({ id, text });
        return true;
      },
      cancel: (id) => cancels.push(id),
      play: (audio) => {
        const gate = deferred();
        plays.push({ tag: String.fromCharCode(audio.data[0] ?? 0), gate });
        return gate.promise;
      },
      onStart: (sid) => started.push(sid),
      onFinish: (sid) => finished.push(sid),
    });

    let spoke = false;
    const done = speaker.speak("第一句。第二句！第三句？").then(() => {
      spoke = true;
    });
    expect(started).toEqual(["tts-1"]);
    expect(requests.map((item) => item.id)).toEqual(["tts-1#0"]);
    expect(requests[0]?.text).toBe("第一句。");
    expect(speaker.isSpeaking()).toBe(true);
    expect(speaker.currentId()).toBe("tts-1");

    // 第一句音频到达：立刻预取第二句并开始播放第一句
    speaker.handleAudio("tts-1#0", audioOf("a"));
    expect(requests.map((item) => item.id)).toEqual(["tts-1#0", "tts-1#1"]);
    expect(plays.map((item) => item.tag)).toEqual(["a"]);
    expect(spoke).toBe(false);

    // 第二句音频先到（第三句被预取），但第一句没播完前不播放
    speaker.handleAudio("tts-1#1", audioOf("b"));
    expect(requests.map((item) => item.id)).toEqual(["tts-1#0", "tts-1#1", "tts-1#2"]);
    expect(plays.map((item) => item.tag)).toEqual(["a"]);

    plays[0]?.gate.resolve();
    await flush();
    expect(plays.map((item) => item.tag)).toEqual(["a", "b"]);

    speaker.handleAudio("tts-1#2", audioOf("c"));
    plays[1]?.gate.resolve();
    await flush();
    expect(plays.map((item) => item.tag)).toEqual(["a", "b", "c"]);

    plays[2]?.gate.resolve();
    await flush();
    await done;
    expect(spoke).toBe(true);
    expect(finished).toEqual(["tts-1"]);
    expect(speaker.isSpeaking()).toBe(false);
    expect(cancels).toEqual([]);
  });

  it("某句无音频就跳过该句，继续后面的句子", async () => {
    const plays: string[] = [];
    const requests: string[] = [];
    const speaker = createSentenceSpeaker({
      request: (id) => {
        requests.push(id);
        return true;
      },
      cancel: () => undefined,
      play: (audio) => {
        plays.push(String.fromCharCode(audio.data[0] ?? 0));
        return Promise.resolve();
      },
    });
    const done = speaker.speak("一。二。三。");
    speaker.handleUnavailable("tts-1#0");
    expect(requests).toEqual(["tts-1#0", "tts-1#1"]);
    expect(plays).toEqual([]);
    speaker.handleAudio("tts-1#1", audioOf("b"));
    expect(requests).toEqual(["tts-1#0", "tts-1#1", "tts-1#2"]);
    await flush();
    expect(plays).toEqual(["b"]);
    speaker.handleUnavailable("tts-1#2");
    await flush();
    await done;
    expect(plays).toEqual(["b"]);
    expect(speaker.isSpeaking()).toBe(false);
  });

  it("stop 取消在播句、结束播报并忽略后续音频", async () => {
    const cancels: string[] = [];
    const plays: Array<ReturnType<typeof deferred>> = [];
    const finished: string[] = [];
    const speaker = createSentenceSpeaker({
      request: () => true,
      cancel: (id) => cancels.push(id),
      play: () => {
        const gate = deferred();
        plays.push(gate);
        return gate.promise;
      },
      onFinish: (sid) => finished.push(sid),
    });
    let spoke = false;
    const done = speaker.speak("一。二。").then(() => {
      spoke = true;
    });
    speaker.handleAudio("tts-1#0", audioOf("a"));
    expect(plays).toHaveLength(1);
    speaker.stop();
    expect(spoke).toBe(false);
    expect(cancels).toEqual(["tts-1#0"]);
    expect(finished).toEqual(["tts-1"]);
    await done;
    expect(spoke).toBe(true);
    expect(speaker.isSpeaking()).toBe(false);
    // 停止后迟到的音频/完成不会重新开始播放
    speaker.handleAudio("tts-1#1", audioOf("b"));
    speaker.handleUnavailable("tts-1#1");
    expect(plays).toHaveLength(1);
  });

  it("再次 speak 会停掉旧播报，旧 session 的音频/取消被忽略", async () => {
    const requests: string[] = [];
    const cancels: string[] = [];
    const plays: Array<ReturnType<typeof deferred>> = [];
    const speaker = createSentenceSpeaker({
      request: (id) => {
        requests.push(id);
        return true;
      },
      cancel: (id) => cancels.push(id),
      play: () => {
        const gate = deferred();
        plays.push(gate);
        return gate.promise;
      },
    });
    const first = speaker.speak("旧一。旧二。");
    speaker.handleAudio("tts-1#0", audioOf("a"));
    expect(plays).toHaveLength(1);

    const second = speaker.speak("新一。");
    await first;
    expect(cancels).toEqual(["tts-1#0"]);
    expect(requests).toEqual(["tts-1#0", "tts-1#1", "tts-2#0"]);

    // 旧 session 的迟到音频不能被当成新播报的句子
    speaker.handleAudio("tts-1#1", audioOf("b"));
    expect(plays).toHaveLength(1);
    speaker.handleAudio("tts-2#0", audioOf("c"));
    expect(plays).toHaveLength(2);
    plays[1]?.resolve();
    await second;
    expect(speaker.isSpeaking()).toBe(false);
  });

  it("request 返回 false（无连接）时立即收尾并 resolve", async () => {
    const finished: string[] = [];
    const speaker = createSentenceSpeaker({
      request: () => false,
      cancel: () => undefined,
      play: () => Promise.resolve(),
      onFinish: (sid) => finished.push(sid),
    });
    await speaker.speak("你好。");
    expect(finished).toEqual(["tts-1"]);
    expect(speaker.isSpeaking()).toBe(false);
  });

  it("空文本直接 resolve，不请求也不触发 onStart", async () => {
    const onStart = vi.fn();
    const request = vi.fn(() => true);
    const speaker = createSentenceSpeaker({
      request,
      cancel: () => undefined,
      play: () => Promise.resolve(),
      onStart,
    });
    await speaker.speak("   ");
    expect(request).not.toHaveBeenCalled();
    expect(onStart).not.toHaveBeenCalled();
  });

  it("单句超时按无音频跳过，后续句子继续播报", async () => {
    vi.useFakeTimers();
    const requests: string[] = [];
    const plays: string[] = [];
    const speaker = createSentenceSpeaker({
      request: (id) => {
        requests.push(id);
        return true;
      },
      cancel: () => undefined,
      play: (audio) => {
        plays.push(String.fromCharCode(audio.data[0] ?? 0));
        return Promise.resolve();
      },
      timeoutMs: 1_000,
    });
    const done = speaker.speak("一。二。");
    expect(requests).toEqual(["tts-1#0"]);
    vi.advanceTimersByTime(1_000);
    expect(requests).toEqual(["tts-1#0", "tts-1#1"]);
    speaker.handleAudio("tts-1#1", audioOf("b"));
    await vi.advanceTimersByTimeAsync(0);
    expect(plays).toEqual(["b"]);
    await done;
    expect(speaker.isSpeaking()).toBe(false);
  });
});
