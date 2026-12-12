import { describe, expect, it } from "vitest";
import {
  AuthConfigError,
  isAuthorized,
  isLoopbackHost,
  readApiKeyHeader,
  resolveAuthPolicy,
} from "./security.js";

describe("监听地址鉴权", () => {
  it("本机无 key 可用：回环地址不强制鉴权，缺 header 也放行", () => {
    for (const host of ["127.0.0.1", "127.0.0.2", "::1", "localhost"]) {
      expect(isLoopbackHost(host)).toBe(true);
      const policy = resolveAuthPolicy(host, {});
      expect(policy.required).toBe(false);
      expect(isAuthorized(policy, undefined)).toBe(true);
    }
  });

  it("非本机无 key 拒绝：0.0.0.0 且未配置密钥时启动即失败", () => {
    expect(isLoopbackHost("0.0.0.0")).toBe(false);
    expect(() => resolveAuthPolicy("0.0.0.0", {})).toThrow(AuthConfigError);
    expect(() => resolveAuthPolicy("192.168.3.32", { EXO_API_KEY: "  " })).toThrow(
      /必须配置 EXO_SERVER_API_KEY/,
    );
    // 本地模型占位值 "none" 不是有效密钥
    expect(() => resolveAuthPolicy("0.0.0.0", { EXO_API_KEY: "none" })).toThrow(AuthConfigError);
    // 即使有人绕过启动检查，空密钥也必须拒绝
    expect(isAuthorized({ required: true, key: undefined }, "anything")).toBe(false);
  });

  it("非本机有 key 通过：正确密钥放行，缺失/错误密钥拒绝", () => {
    const policy = resolveAuthPolicy("0.0.0.0", { EXO_API_KEY: "s3cret" });
    expect(policy.required).toBe(true);
    expect(isAuthorized(policy, "s3cret")).toBe(true);
    expect(isAuthorized(policy, undefined)).toBe(false);
    expect(isAuthorized(policy, "wrong")).toBe(false);
    expect(isAuthorized(policy, "s3cret-longer")).toBe(false);
  });

  it("独立密钥优先于模型密钥；header 解析取首个并去空白", () => {
    const policy = resolveAuthPolicy("0.0.0.0", {
      EXO_API_KEY: "model-key",
      EXO_SERVER_API_KEY: "server-key",
    });
    expect(isAuthorized(policy, "server-key")).toBe(true);
    expect(isAuthorized(policy, "model-key")).toBe(false);
    expect(readApiKeyHeader(["  server-key  ", "x"])).toBe("server-key");
    expect(readApiKeyHeader("   ")).toBeUndefined();
  });
});
