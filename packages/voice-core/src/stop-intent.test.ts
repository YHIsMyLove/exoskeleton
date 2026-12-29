import { describe, expect, it } from "vitest";
import { hasStopIntent, parseStopIntent } from "./stop-intent.js";

describe("明确停止意图", () => {
  it("句首清晰停止词命中", () => {
    for (const text of [
      "停下",
      "停！",
      "停下。",
      "请停下",
      "你先停下吧",
      "停止",
      "停止播报",
      "别说了",
      "取消",
      "算了",
      "暂停",
      "打断",
      "打断一下",
      "stop",
      "Cancel!",
    ]) {
      expect(hasStopIntent(text), text).toBe(true);
    }
  });

  it("停止词后带新命令时返回剩余内容", () => {
    expect(parseStopIntent("停下，定位到北京")).toEqual({ stop: true, rest: "定位到北京" });
    expect(parseStopIntent("取消！放大地图")).toEqual({ stop: true, rest: "放大地图" });
  });

  it("普通命令与包含停止字的词不误触发", () => {
    for (const text of [
      "放大地图",
      "定位到上海",
      "停车场在哪",
      "停下来看看",
      "取消订单",
      "把地图停在当前位置",
      "",
    ]) {
      expect(hasStopIntent(text), text).toBe(false);
    }
    expect(parseStopIntent("  放大地图 ")).toEqual({ stop: false, rest: "放大地图" });
  });
});
