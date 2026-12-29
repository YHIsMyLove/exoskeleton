import { describe, expect, it } from "vitest";
import { injectRuntimeConfig, TIANDITU_TK_ENV } from "./runtime-config.js";

const BASE = 'window.__EXO_CONFIG__ = { mapWsUrl: "ws://127.0.0.1:4097/bridge" };\n';

describe("injectRuntimeConfig", () => {
  it("未配置 EXO_TDT_TK 时原样返回", () => {
    expect(injectRuntimeConfig(BASE, {})).toBe(BASE);
    expect(injectRuntimeConfig(BASE, { [TIANDITU_TK_ENV]: "   " })).toBe(BASE);
  });

  it("配置后追加合并赋值，不破坏已有字段", () => {
    const out = injectRuntimeConfig(BASE, { [TIANDITU_TK_ENV]: " test-token " });
    expect(out.startsWith(BASE.trimEnd())).toBe(true);
    expect(out).toContain(
      `Object.assign(window.__EXO_CONFIG__ || {}, {"tiandituTk":"test-token"})`,
    );
  });

  it("追加脚本可执行并保留原有配置字段", () => {
    const out = injectRuntimeConfig(BASE, { [TIANDITU_TK_ENV]: "tok" });
    const window: { __EXO_CONFIG__?: Record<string, unknown> } = {};
    new Function("window", out)(window);
    expect(window.__EXO_CONFIG__).toEqual({
      mapWsUrl: "ws://127.0.0.1:4097/bridge",
      tiandituTk: "tok",
    });
  });
});
