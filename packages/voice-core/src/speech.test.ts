import { describe, expect, it } from "vitest";
import { splitSpeechSentences } from "./speech.js";

describe("splitSpeechSentences", () => {
  it("按句末标点切分并保留标点", () => {
    expect(splitSpeechSentences("好的，已经定位到北京。需要我继续放大吗？")).toEqual([
      "好的，已经定位到北京。",
      "需要我继续放大吗？",
    ]);
  });

  it("连续标点与句末引号并入前句", () => {
    expect(splitSpeechSentences("他说“到了！！”然后呢…好")).toEqual([
      "他说“到了！！”",
      "然后呢…",
      "好",
    ]);
  });

  it("换行切分且忽略空白", () => {
    expect(splitSpeechSentences("第一行\n\n第二行")).toEqual(["第一行", "第二行"]);
  });

  it("超长句按逗号二次切分，仍超长则硬切", () => {
    const long = `${"一二三四五，".repeat(6)}结束。`;
    const parts = splitSpeechSentences(long, 20);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(20);
    expect(parts.join("")).toBe(long);
  });

  it("空文本返回空数组", () => {
    expect(splitSpeechSentences("   ")).toEqual([]);
  });
});
