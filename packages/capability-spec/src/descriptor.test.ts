import { describe, expect, it } from "vitest";
import {
  approvalOf,
  type CapabilityDescriptor,
  digestOfCapabilities,
  isDescriptor,
  kindOf,
  normalizeLegacySpec,
  riskOf,
  statusOf,
  validateDescriptor,
} from "./descriptor.js";

const descriptor = (over: Record<string, unknown> = {}): CapabilityDescriptor =>
  ({
    descriptorVersion: "1.0",
    source: { id: "map", type: "frontend", name: "地图", version: "1.0.0" },
    capabilities: [
      {
        id: "zoom_in",
        name: "放大",
        domain: "view",
        description: "放大一级",
        whenToUse: "用户想放大时",
        risk: "read",
        status: "active",
      },
    ],
    ...over,
  }) as CapabilityDescriptor;

describe("descriptor 校验", () => {
  it("合法 descriptor 通过，旧 spec 可被识别并包装", () => {
    expect(validateDescriptor(descriptor()).errors).toEqual([]);

    const legacy = {
      name: "旧地图",
      version: "1.0",
      capabilities: descriptor().capabilities,
    };
    expect(isDescriptor(legacy)).toBe(false);
    const normalized = normalizeLegacySpec(legacy, { sourceId: "map", sourceType: "frontend" });
    expect(normalized.ok).toBe(true);
    if (normalized.ok) {
      expect(normalized.descriptor.source.id).toBe("map");
      expect(normalized.descriptor.source.type).toBe("frontend");
      expect(normalized.descriptor.source.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(normalized.descriptor.descriptorVersion).toBe("1.0");
    }
  });

  it("source.id / type / descriptorVersion 非法直接拒绝", () => {
    const bad = validateDescriptor(
      descriptor({ descriptorVersion: "2.0", source: { id: "Map", type: "remote" } }),
    );
    expect(bad.ok).toBe(false);
    expect(bad.errors.join("\n")).toContain("descriptorVersion");
    expect(bad.errors.join("\n")).toContain("source.id");
    expect(bad.errors.join("\n")).toContain("source.type");
  });

  it("审批只能收紧：write/destructive 不能 auto", () => {
    const write = descriptor({
      capabilities: [
        {
          ...descriptor().capabilities[0],
          risk: "write",
          approval: "auto",
        },
      ],
    });
    expect(validateDescriptor(write).errors.join("\n")).toContain("approval=auto");

    const tightened = descriptor({
      capabilities: [{ ...descriptor().capabilities[0], risk: "read", approval: "confirm" }],
    });
    expect(validateDescriptor(tightened).errors).toEqual([]);
  });

  it("别名必须指向同来源内存在的能力", () => {
    const bad = descriptor({
      capabilities: [{ ...descriptor().capabilities[0], aliasOf: "zoom_plus" }],
    });
    expect(validateDescriptor(bad).errors.join("\n")).toContain("aliasOf");

    const good = descriptor({
      capabilities: [
        { ...descriptor().capabilities[0], id: "zoom_in" },
        {
          ...descriptor().capabilities[0],
          id: "zoom_plus",
          aliasOf: "zoom_in",
          deprecated: true,
        },
      ],
    });
    expect(validateDescriptor(good).errors).toEqual([]);
  });

  it("digest 稳定：键顺序不同不影响结果，内容不同则不同", () => {
    const a = [{ id: "x", name: "X", params: [{ name: "p", type: "string" }] }];
    const b = [{ params: [{ type: "string", name: "p" }], name: "X", id: "x" }];
    const c = [{ id: "x", name: "Y" }];
    expect(digestOfCapabilities(a)).toBe(digestOfCapabilities(b));
    expect(digestOfCapabilities(a)).not.toBe(digestOfCapabilities(c));
  });
});

describe("risk / approval / status 推导", () => {
  it("旧字段推导：danger=true → destructive，mutation → write", () => {
    expect(riskOf({ danger: true })).toBe("destructive");
    expect(riskOf({ kind: "mutation" })).toBe("write");
    expect(riskOf({ kind: "long_running" })).toBe("read");
    expect(riskOf({ kind: "readonly" })).toBe("read");
  });

  it("kind 缺省由 risk 推导，显式 long_running 保留", () => {
    expect(kindOf({ risk: "destructive" })).toBe("destructive");
    expect(kindOf({ risk: "write" })).toBe("mutation");
    expect(kindOf({ risk: "read" })).toBe("readonly");
    expect(kindOf({ kind: "long_running", risk: "read" })).toBe("long_running");
  });

  it("approval 缺省跟随 risk，status 缺省 active", () => {
    expect(approvalOf({ risk: "read" })).toBe("auto");
    expect(approvalOf({ risk: "write" })).toBe("confirm");
    expect(approvalOf({ risk: "destructive" })).toBe("confirm");
    expect(statusOf({})).toBe("active");
    expect(statusOf({ status: "draft" })).toBe("draft");
  });
});
