import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadSpec, validateSpec } from "./index.js";

const valid = {
  name: "demo",
  version: "1.0",
  capabilities: [
    {
      id: "zoom_in",
      name: "放大地图",
      domain: "view",
      description: "把地图放大一级",
      whenToUse: "用户想看清某个区域时",
      params: [{ name: "delta", type: "number", required: false, description: "放大级数" }],
      example: "放大一点",
    },
  ],
};

const without = (key: string) => {
  const cap = { ...valid.capabilities[0] } as Record<string, unknown>;
  delete cap[key];
  return { ...valid, capabilities: [cap] };
};

describe("validateSpec", () => {
  it("合法 spec 通过", () => {
    expect(validateSpec(valid)).toEqual({ ok: true, errors: [] });
  });

  it("params 可省略、可选 param 字段省略", () => {
    const cap = { ...valid.capabilities[0], params: [{ name: "kind", type: "string" }] };
    expect(validateSpec({ ...valid, capabilities: [cap] }).ok).toBe(true);
    const { params: _drop, ...rest } = cap;
    expect(validateSpec({ ...valid, capabilities: [rest] }).ok).toBe(true);
  });

  it("缺必填字段报错", () => {
    for (const field of ["id", "name", "domain", "description", "whenToUse"]) {
      const result = validateSpec(without(field));
      expect(result.ok).toBe(false);
      expect(result.errors.join()).toContain(field);
    }
  });

  it("顶层缺 name/version、capabilities 非数组报错", () => {
    expect(validateSpec({ ...valid, name: undefined }).ok).toBe(false);
    expect(validateSpec({ ...valid, version: "  " }).ok).toBe(false);
    expect(validateSpec({ ...valid, capabilities: {} }).ok).toBe(false);
    expect(validateSpec({ ...valid, capabilities: [] }).ok).toBe(false);
    expect(validateSpec(null).ok).toBe(false);
  });

  it("id 重复报错", () => {
    const result = validateSpec({
      ...valid,
      capabilities: [valid.capabilities[0], valid.capabilities[0]],
    });
    expect(result.ok).toBe(false);
    expect(result.errors.join()).toContain("重复");
  });

  it("非法 param type 报错", () => {
    const cap = { ...valid.capabilities[0], params: [{ name: "d", type: "int" }] };
    const result = validateSpec({ ...valid, capabilities: [cap] });
    expect(result.ok).toBe(false);
    expect(result.errors.join()).toContain("type 非法");
  });

  it("param 缺 name / name 重复报错", () => {
    const cap = { ...valid.capabilities[0], params: [{ type: "number" }] };
    expect(validateSpec({ ...valid, capabilities: [cap] }).ok).toBe(false);
    const dup = {
      ...valid.capabilities[0],
      params: [
        { name: "a", type: "number" },
        { name: "a", type: "number" },
      ],
    };
    expect(validateSpec({ ...valid, capabilities: [dup] }).ok).toBe(false);
  });

  it("跨字段：kind:readonly + danger:true 报错", () => {
    const cap = { ...valid.capabilities[0], kind: "readonly", danger: true };
    const result = validateSpec({ ...valid, capabilities: [cap] });
    expect(result.ok).toBe(false);
    expect(result.errors.join()).toContain("冲突");

    const normal = { ...valid.capabilities[0], kind: "destructive", danger: true };
    expect(validateSpec({ ...valid, capabilities: [normal] }).ok).toBe(true);
  });
});

describe("loadSpec", () => {
  const dir = mkdtempSync(join(tmpdir(), "cap-spec-"));
  const file = join(dir, "capabilities.json");

  it("读到合法 JSON 返回 spec", () => {
    writeFileSync(file, JSON.stringify(valid));
    const result = loadSpec(file);
    expect(result.ok).toBe(true);
    expect(result.spec?.capabilities).toHaveLength(1);
  });

  it("文件不存在或结构非法返回 errors", () => {
    expect(loadSpec(join(dir, "nope.json")).ok).toBe(false);
    writeFileSync(file, JSON.stringify({ ...valid, capabilities: [] }));
    const result = loadSpec(file);
    expect(result.ok).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
    rmSync(dir, { recursive: true, force: true });
  });
});
