import type { CapabilityDescriptor } from "@exoskeleton/capability-spec";
import { describe, expect, it } from "vitest";
import { mergeDescriptors, resolveKey, toCapability, toSearchEntries } from "./registry.js";

const descriptor = (
  sourceId: string,
  capabilities: CapabilityDescriptor["capabilities"],
  over: Partial<CapabilityDescriptor["source"]> = {},
) =>
  ({
    descriptorVersion: "1.0",
    source: { id: sourceId, type: "frontend", ...over },
    capabilities,
  }) as CapabilityDescriptor;

const cap = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: id,
  domain: "view",
  description: `${id} 描述`,
  whenToUse: `用户想 ${id} 时`,
  ...over,
});

describe("mergeDescriptors：来源与冲突", () => {
  it("双来源同名 id 不串：key 加前缀，各自保留来源", () => {
    const merged = mergeDescriptors([
      descriptor("map", [cap("zoom_in", { risk: "read" })]),
      descriptor("cesium", [cap("zoom_in", { risk: "write" })]),
    ]);
    if (!merged.ok) throw new Error(merged.errors.join("\n"));
    expect(merged.registry.multiSource).toBe(true);
    expect(merged.registry.entries.map((entry) => entry.key)).toEqual([
      "map__zoom_in",
      "cesium__zoom_in",
    ]);
    expect(merged.registry.byKey.get("map__zoom_in")?.source).toBe("map");
    expect(merged.registry.byKey.get("cesium__zoom_in")?.source).toBe("cesium");
    expect(merged.registry.byKey.get("cesium__zoom_in")?.risk).toBe("write");
    expect(merged.registry.sources.map((source) => source.id)).toEqual(["map", "cesium"]);
  });

  it("单来源保留裸 id（兼容旧前端）", () => {
    const merged = mergeDescriptors([descriptor("map", [cap("zoom_in")])]);
    if (!merged.ok) throw new Error(merged.errors.join("\n"));
    expect(merged.registry.multiSource).toBe(false);
    expect(merged.registry.entries[0].key).toBe("zoom_in");
    expect(toSearchEntries(merged.registry.entries)[0].id).toBe("zoom_in");
  });

  it("同 source 不同 digest 拒绝；同 digest 幂等", () => {
    const a = descriptor("map", [cap("zoom_in")], { digest: `sha256:${"a".repeat(64)}` });
    const b = descriptor("map", [cap("zoom_in")], { digest: `sha256:${"b".repeat(64)}` });
    expect(mergeDescriptors([a, b]).ok).toBe(false);
    expect(mergeDescriptors([a, a]).ok).toBe(true);
  });

  it("同 source 内 id 重复拒绝", () => {
    const merged = mergeDescriptors([descriptor("map", [cap("zoom_in"), cap("zoom_in")])]);
    expect(merged.ok).toBe(false);
    if (!merged.ok) expect(merged.errors.join("\n")).toContain("id 重复");
  });

  it("status 非 active 不进 active，但仍可在 byKey 查到", () => {
    const merged = mergeDescriptors([
      descriptor("map", [
        cap("zoom_in", { risk: "read" }),
        cap("zoom_out", { risk: "read", status: "draft" }),
      ]),
    ]);
    if (!merged.ok) throw new Error(merged.errors.join("\n"));
    expect(merged.registry.active.map((entry) => entry.id)).toEqual(["zoom_in"]);
    expect(merged.registry.byKey.has("zoom_out")).toBe(true);
  });

  it("别名解析：旧 key → 新 key", () => {
    const merged = mergeDescriptors([
      descriptor("map", [
        cap("zoom_in", { risk: "read" }),
        cap("zoom_plus", { risk: "read", aliasOf: "zoom_in", deprecated: true }),
      ]),
    ]);
    if (!merged.ok) throw new Error(merged.errors.join("\n"));
    expect(resolveKey(merged.registry, "zoom_plus")).toBe("zoom_in");
    expect(resolveKey(merged.registry, "zoom_in")).toBe("zoom_in");
    expect(resolveKey(merged.registry, "nope")).toBeUndefined();
  });

  it("旧字段推导：danger=true 变 destructive，approval 跟随 risk", () => {
    const merged = mergeDescriptors([descriptor("map", [cap("delete_layer", { danger: true })])]);
    if (!merged.ok) throw new Error(merged.errors.join("\n"));
    const entry = merged.registry.entries[0];
    expect(entry.risk).toBe("destructive");
    expect(entry.kind).toBe("destructive");
    expect(entry.approval).toBe("confirm");
  });

  it("来源标记贯穿到 Capability 投影", () => {
    const merged = mergeDescriptors([descriptor("map", [cap("zoom_in", { risk: "read" })])]);
    if (!merged.ok) throw new Error(merged.errors.join("\n"));
    const projected = toCapability(merged.registry.entries[0]);
    expect(projected.id).toBe("zoom_in");
    expect(merged.registry.entries[0].source).toBe("map");
    expect(merged.registry.entries[0].sourceType).toBe("frontend");
  });
});
