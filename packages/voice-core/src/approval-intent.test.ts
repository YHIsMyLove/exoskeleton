import { describe, expect, it } from "vitest";
import { parseApprovalIntent } from "./approval-intent.js";

describe("parseApprovalIntent", () => {
  it("识别确认类指令", () => {
    for (const text of [
      "确认",
      "确定吧",
      "请确认",
      "批准",
      "同意执行",
      "可以",
      "好",
      "是的",
      "OK",
      "yes",
    ]) {
      expect(parseApprovalIntent(text), text).toBe("approve");
    }
  });

  it("识别拒绝类指令", () => {
    for (const text of [
      "取消",
      "拒绝",
      "不要",
      "不行",
      "算了",
      "别执行",
      "不用了",
      "不同意",
      "cancel",
      "no",
    ]) {
      expect(parseApprovalIntent(text), text).toBe("reject");
    }
  });

  it("不是纯指令时不误判", () => {
    for (const text of [
      "确认一下北京在哪里",
      "取消明天的行程",
      "可以帮我查天气吗",
      "停车场在哪",
      "",
    ]) {
      expect(parseApprovalIntent(text), text).toBeNull();
    }
  });
});
