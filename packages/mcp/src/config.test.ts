import { describe, expect, it } from "vitest";
import { ConfigError, loadConfig } from "./config.js";

const BASE = { EXO_BASE_URL: "http://127.0.0.1:8080" };

describe("loadConfig", () => {
  it("缺 EXO_BASE_URL 时抛出可读错误", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(/EXO_BASE_URL/);
  });

  it("只填 base 时用默认值", () => {
    const config = loadConfig(BASE);
    expect(config.timeoutMs).toBe(15000);
    expect(config.authType).toBe("none");
    expect(config.apiKeyHeader).toBe("X-API-Key");
    expect(config.token).toBeUndefined();
  });

  it("鉴权类型非 none 时缺 token 就报错", () => {
    expect(() => loadConfig({ ...BASE, EXO_AUTH_TYPE: "bearer" })).toThrow(/EXO_AUTH_TOKEN/);
  });

  it("非法 timeout / 鉴权类型报错", () => {
    expect(() => loadConfig({ ...BASE, EXO_TIMEOUT_MS: "abc" })).toThrow(/EXO_TIMEOUT_MS/);
    expect(() => loadConfig({ ...BASE, EXO_AUTH_TYPE: "oauth2" })).toThrow(/EXO_AUTH_TYPE/);
  });
});
