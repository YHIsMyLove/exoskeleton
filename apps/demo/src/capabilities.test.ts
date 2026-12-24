import { validateSpec } from "@exoskeleton/capability-spec";
import { describe, expect, it } from "vitest";
import spec from "../capabilities/map/capabilities.json" with { type: "json" };

describe("apps/demo 2D 能力声明", () => {
  it("capabilities.json 通过标准校验", () => {
    const result = validateSpec(spec);
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("声明的 id 与 window.exoMap 的命名约定一致（下划线式）", () => {
    for (const cap of spec.capabilities) {
      expect(cap.id).toMatch(/^[a-z][a-z0-9_]*$/);
    }
  });

  it("每个声明的 param 都有 type，required 缺省视为非必填", () => {
    for (const cap of spec.capabilities) {
      for (const param of cap.params ?? []) {
        expect(["string", "number", "boolean"]).toContain(param.type);
        expect(param.required ?? false).toBeTypeOf("boolean");
      }
    }
  });
});
