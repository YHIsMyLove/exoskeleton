import type { CapabilityDescriptor, DescriptorCapability } from "@exoskeleton/capability-spec";
import { describe, expect, it } from "vitest";
import { buildPromptCatalog } from "./catalog.js";
import { mergeDescriptors, toSearchEntries } from "./registry.js";
import { toJsonSchema, toOpenAiTool } from "./views.js";
import { buildRegistryIndex } from "./wiki.js";

const descriptor = (
  sourceId: string,
  capabilities: CapabilityDescriptor["capabilities"],
): CapabilityDescriptor =>
  ({
    descriptorVersion: "1.0",
    source: { id: sourceId, type: "frontend", digest: `sha256:${"a".repeat(64)}` },
    capabilities,
  }) as CapabilityDescriptor;

const cap = (id: string, over: Record<string, unknown> = {}): DescriptorCapability =>
  ({
    id,
    name: id,
    domain: "view",
    description: `${id} 描述`,
    whenToUse: `用户想 ${id} 时`,
    risk: "read",
    ...over,
  }) as DescriptorCapability;

const registryOf = (count: number, sourceId = "map") => {
  const merged = mergeDescriptors([
    descriptor(
      sourceId,
      Array.from({ length: count }, (_, i) => cap(`cap_${i}`)),
    ),
  ]);
  if (!merged.ok) throw new Error(merged.errors.join("\n"));
  return merged.registry;
};

describe("descriptor → 索引 → catalog/views 三处一致", () => {
  it("索引 id 集合 = catalog 输入 id 集合 = OpenAI tool 名称集合", () => {
    const registry = registryOf(5);
    const index = buildRegistryIndex(registry);
    const searchEntries = toSearchEntries(registry.active);
    const tools = registry.active.map(toOpenAiTool);

    expect(index.capabilities.map((entry) => entry.id)).toEqual(
      searchEntries.map((entry) => entry.id),
    );
    expect(tools.map((tool) => tool.function.name)).toEqual(
      index.capabilities.map((entry) => entry.id),
    );
    expect(index.count).toBe(5);
    expect(index.mode).toBe("registry");
  });

  it("索引参数与视图 required 一致，来源字段贯穿三处", () => {
    const merged = mergeDescriptors([
      descriptor("map", [
        cap("zoom_in", {
          params: [
            { name: "delta", type: "number" },
            { name: "mode", type: "string", required: true },
          ],
        }),
      ]),
      descriptor("cesium", [cap("zoom_in")]),
    ]);
    if (!merged.ok) throw new Error(merged.errors.join("\n"));
    const index = buildRegistryIndex(merged.registry);
    const mapEntry = merged.registry.active[0];

    const indexed = index.capabilities.find((entry) => entry.id === "map__zoom_in");
    expect(indexed?.source).toBe("map");
    expect(indexed?.sourceType).toBe("frontend");
    expect(indexed?.risk).toBe("read");
    expect(indexed?.approval).toBe("auto");

    const schema = toJsonSchema(mapEntry);
    expect(schema.required).toEqual(
      (indexed?.params ?? []).filter((param) => param.required).map((param) => param.name),
    );
    expect(index.sources?.map((source) => source.id)).toEqual(["map", "cesium"]);
    expect(index.capabilities.map((entry) => entry.id)).toEqual([
      "map__zoom_in",
      "cesium__zoom_in",
    ]);
  });

  it("80 条 flat、81 条 top-k；catalog 渲染的 id 与索引一致", () => {
    const flatRegistry = registryOf(80);
    const flatIndex = buildRegistryIndex(flatRegistry);
    const flatCatalog = buildPromptCatalog(toSearchEntries(flatRegistry.active), "cap");
    expect(flatCatalog.mode).toBe("flat");
    expect(flatCatalog.entries).toHaveLength(80);
    expect(flatCatalog.text).toContain("- cap_0｜");
    expect(flatIndex.count).toBe(80);

    const topRegistry = registryOf(81);
    const topIndex = buildRegistryIndex(topRegistry);
    const topCatalog = buildPromptCatalog(toSearchEntries(topRegistry.active), "cap_7");
    expect(topCatalog.mode).toBe("top-k");
    expect(topCatalog.entries.length).toBeLessThan(81);
    expect(topCatalog.text).toContain("- cap_7");
    expect(topCatalog.text).not.toContain("- cap_0｜");
    expect(topIndex.count).toBe(81);
  });

  it("多来源 catalog 渲染 source__id，不把两个来源混成一个 id", () => {
    const merged = mergeDescriptors([
      descriptor("map", [cap("zoom_in")]),
      descriptor("cesium", [cap("zoom_in")]),
    ]);
    if (!merged.ok) throw new Error(merged.errors.join("\n"));
    const catalog = buildPromptCatalog(toSearchEntries(merged.registry.active), "放大");
    expect(merged.registry.active).toHaveLength(2);
    expect(catalog.mode).toBe("flat");
    expect(catalog.text).toContain("map__zoom_in");
    expect(catalog.text).toContain("cesium__zoom_in");
  });
});
