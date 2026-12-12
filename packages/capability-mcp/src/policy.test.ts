import { describe, expect, it } from "vitest";
import { exposureLevel, isDenied, policyMode } from "./policy.js";

describe("exposureLevel 三级判定矩阵（v2）", () => {
  it("danger:true 永远升到 destructive，优先于任何 kind/risk", () => {
    expect(exposureLevel({ kind: "readonly", danger: true })).toBe("destructive");
    expect(exposureLevel({ kind: "mutation", danger: true, risk: "read" })).toBe("destructive");
    expect(exposureLevel({ danger: true })).toBe("destructive");
  });

  it("显式 risk 按声明判定", () => {
    expect(exposureLevel({ risk: "destructive" })).toBe("destructive");
    expect(exposureLevel({ risk: "write" })).toBe("write");
    expect(exposureLevel({ risk: "read" })).toBe("read");
  });

  it("无 risk 时按旧 kind 判定：destructive / readonly / long_running", () => {
    expect(exposureLevel({ kind: "destructive" })).toBe("destructive");
    expect(exposureLevel({ kind: "readonly" })).toBe("read");
    expect(exposureLevel({ kind: "long_running" })).toBe("read");
    expect(exposureLevel({ kind: "mutation" })).toBe("write");
  });

  it("未知/缺失 kind fail-closed 归 write", () => {
    expect(exposureLevel({})).toBe("write");
    expect(exposureLevel({ kind: "whatever" })).toBe("write");
  });

  it("risk 优先于 kind：risk:read 的 mutation 视为只读", () => {
    expect(exposureLevel({ kind: "mutation", risk: "read" })).toBe("read");
  });
});

describe("EXO_POLICY_MODE=legacy 回滚", () => {
  it("policyMode 只认精确值 legacy", () => {
    expect(policyMode({})).toBe("v2");
    expect(policyMode({ EXO_POLICY_MODE: "v2" })).toBe("v2");
    expect(policyMode({ EXO_POLICY_MODE: "legacy" })).toBe("legacy");
  });

  it("legacy 只按 kind：忽略 danger/risk，approval 不再生效", () => {
    expect(exposureLevel({ kind: "mutation", danger: true }, "legacy")).toBe("write");
    expect(exposureLevel({ risk: "destructive" }, "legacy")).toBe("write");
    expect(exposureLevel({ kind: "destructive" }, "legacy")).toBe("destructive");
    expect(exposureLevel({ kind: "readonly" }, "legacy")).toBe("read");
    expect(exposureLevel({ kind: "long_running" }, "legacy")).toBe("read");
    expect(exposureLevel({ kind: "unknown" }, "legacy")).toBe("write");
    expect(isDenied({ approval: "deny" }, "legacy")).toBe(false);
  });

  it("approval:deny 在 v2 下优先", () => {
    expect(isDenied({ approval: "deny" })).toBe(true);
    expect(isDenied({ approval: "confirm" })).toBe(false);
    expect(isDenied({})).toBe(false);
  });
});
