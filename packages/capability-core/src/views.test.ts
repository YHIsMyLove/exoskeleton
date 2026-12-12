import type { CapabilityDescriptor } from "@exoskeleton/capability-spec";
import { describe, expect, it } from "vitest";
import { mergeDescriptors, type RegistryEntry } from "./registry.js";
import { toJsonSchema, toMcpTool, toOpenAiTool, toOpenApiOperation } from "./views.js";

const descriptor = (sourceId: string, capabilities: CapabilityDescriptor["capabilities"]) =>
  ({
    descriptorVersion: "1.0",
    source: { id: sourceId, type: "frontend", digest: `sha256:${"a".repeat(64)}` },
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

const entryOf = (): RegistryEntry => {
  const merged = mergeDescriptors([
    descriptor("map", [
      cap("zoom_in", {
        risk: "read",
        params: [
          { name: "delta", type: "number", description: "放大级数" },
          { name: "mode", type: "string", required: true, enum: ["smooth", "instant"] },
        ],
      }),
    ]),
  ]);
  if (!merged.ok) throw new Error(merged.errors.join("\n"));
  return merged.registry.entries[0];
};

describe("三视图投影一致", () => {
  it("OpenAI / MCP / OpenAPI 的参数与 required 完全一致", () => {
    const entry = entryOf();
    const schema = toJsonSchema(entry);
    expect(schema.required).toEqual(["mode"]);
    expect(Object.keys(schema.properties)).toEqual(["delta", "mode"]);
    expect(schema.properties.mode.enum).toEqual(["smooth", "instant"]);

    expect(toOpenAiTool(entry).function.parameters).toEqual(schema);
    expect(toMcpTool(entry).inputSchema).toEqual(schema);
    expect(toOpenApiOperation(entry).requestBody.content["application/json"].schema).toEqual(
      schema,
    );
  });

  it("工具名使用对外 key（多来源带 source 前缀）", () => {
    const merged = mergeDescriptors([
      descriptor("map", [cap("zoom_in", { risk: "read" })]),
      descriptor("cesium", [cap("zoom_in", { risk: "read" })]),
    ]);
    if (!merged.ok) throw new Error(merged.errors.join("\n"));
    const keys = merged.registry.entries.map((entry) => entry.key);
    expect(keys).toEqual(["map__zoom_in", "cesium__zoom_in"]);
    expect(toOpenAiTool(merged.registry.entries[0]).function.name).toBe("map__zoom_in");
    expect(toMcpTool(merged.registry.entries[1]).name).toBe("cesium__zoom_in");
    expect(toOpenApiOperation(merged.registry.entries[0]).operationId).toBe("map__zoom_in");
  });

  it("无参数能力三视图都是空 properties / 空 required", () => {
    const merged = mergeDescriptors([descriptor("map", [cap("reset", { risk: "read" })])]);
    if (!merged.ok) throw new Error(merged.errors.join("\n"));
    const entry = merged.registry.entries[0];
    for (const schema of [
      toJsonSchema(entry),
      toOpenAiTool(entry).function.parameters,
      toMcpTool(entry).inputSchema,
      toOpenApiOperation(entry).requestBody.content["application/json"].schema,
    ]) {
      expect(schema.properties).toEqual({});
      expect(schema.required).toEqual([]);
    }
  });
});
