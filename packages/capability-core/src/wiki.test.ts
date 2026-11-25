import type { Capability } from "@exoskeleton/capability-spec";
import { describe, expect, it } from "vitest";
import {
  buildCapabilityIndex,
  CAPABILITY_MAX_CHARS,
  type CapabilityDomain,
  groupByDomain,
  PAGE_MAX_BYTES,
  PAGE_SIZE,
  renderCapability,
  renderDomain,
  renderIndex,
  renderSkill,
} from "./wiki.js";

function cap(id: string, domain: string, extra: Partial<Capability> = {}): Capability {
  return {
    id,
    name: `能力${id}`,
    domain,
    description: `${id} 的说明`,
    whenToUse: `想 ${id} 时`,
    ...extra,
  };
}

function mustDomain(domains: CapabilityDomain[]): CapabilityDomain {
  const [domain] = domains;
  if (!domain) throw new Error("期望至少一个域");
  return domain;
}

describe("groupByDomain", () => {
  it("按 domain 字段分域并稳定排序", () => {
    const domains = groupByDomain([
      cap("zoom_in", "view"),
      cap("add_layer", "layer"),
      cap("zoom_out", "view"),
    ]);
    expect(domains.map((d) => d.slug)).toEqual(["layer", "view"]);
    expect(domains.find((d) => d.slug === "view")?.entries).toHaveLength(2);
  });

  it("同 slug 但大小写不同的域合并前先按原值分桶", () => {
    const domains = groupByDomain([cap("a_one", "View"), cap("b_one", "view")]);
    expect(domains).toHaveLength(1);
    expect(domains[0]?.entries).toHaveLength(2);
  });

  it("非法 id 直接报错，避免落盘覆盖", () => {
    expect(() => groupByDomain([cap("Zoom_In", "view")])).toThrow(/id 非法/);
    expect(() => groupByDomain([cap("../x", "view")])).toThrow(/id 非法/);
  });
});

describe("renderSkill", () => {
  it("四个步骤齐全且 ≤2KB", () => {
    const text = renderSkill("Exoskeleton 地图");
    expect(text).toContain("# Exoskeleton 地图 能力导航");
    expect(text).toContain("1. 读 index.md 找域");
    expect(text).toContain("4. 调用 call_capability(id, params)");
    expect(text).toContain("NO_MATCH");
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(PAGE_MAX_BYTES);
  });
});

describe("renderIndex", () => {
  it("一行一域，含能力数与进入条件", () => {
    const [page] = renderIndex(groupByDomain([cap("zoom_in", "view"), cap("add_layer", "layer")]));
    expect(page).toContain("| 域 | 能力数 | 什么时候进这里 |");
    expect(page).toContain("| layer | 1 |");
    expect(page).toContain("| view | 1 |");
    expect(Buffer.byteLength(page ?? "", "utf8")).toBeLessThanOrEqual(PAGE_MAX_BYTES);
  });

  it("域数超预算时分页，页尾指向下一页；超长域名也不撑破单页预算", () => {
    const many = Array.from({ length: 120 }, (_, i) =>
      cap(`cap_${i}`, `domain-${i}-${"很长的域名".repeat(20)}`),
    );
    const pages = renderIndex(groupByDomain(many));
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0]).toContain("下一页：index-2.md");
    expect(pages.at(-1)).not.toContain("下一页");
    for (const page of pages) {
      expect(Buffer.byteLength(page, "utf8")).toBeLessThanOrEqual(PAGE_MAX_BYTES);
    }
  });

  it("超长域名同样不撑破域页预算", () => {
    const longName = `domain-${"长".repeat(500)}`;
    const domain = mustDomain(groupByDomain([cap("zoom_in", longName), cap("zoom_out", longName)]));
    for (const page of renderDomain(domain)) {
      expect(Buffer.byteLength(page, "utf8")).toBeLessThanOrEqual(PAGE_MAX_BYTES);
    }
  });
});

describe("renderDomain", () => {
  it("一行一能力，必含 id / name / whenToUse", () => {
    const domain = mustDomain(groupByDomain([cap("zoom_in", "view", { name: "放大地图" })]));
    const [page] = renderDomain(domain);
    expect(page).toContain("# view（1 个能力）");
    expect(page).toContain("- [zoom_in] 放大地图 — 想 zoom_in 时");
    expect(Buffer.byteLength(page ?? "", "utf8")).toBeLessThanOrEqual(PAGE_MAX_BYTES);
  });

  it(`每页 ≤${PAGE_SIZE} 条，超出即分页`, () => {
    const entries = Array.from({ length: PAGE_SIZE + 5 }, (_, i) => cap(`cap_${i}`, "view"));
    const pages = renderDomain(mustDomain(groupByDomain(entries)));
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain("下一页：view-2.md");
    expect(pages[1]).toContain(`> 第 2/2 页`);
    for (const page of pages) {
      expect(Buffer.byteLength(page, "utf8")).toBeLessThanOrEqual(PAGE_MAX_BYTES);
    }
  });
});

describe("renderCapability", () => {
  it("包含 id、whenToUse、参数与调用方式", () => {
    const text = renderCapability(
      cap("zoom_in", "view", {
        name: "放大地图",
        params: [{ name: "delta", type: "number", required: false, description: "放大级数" }],
        example: "放大一点",
      }),
    );
    expect(text).toContain("# 放大地图（zoom_in）");
    expect(text).toContain("什么时候用：想 zoom_in 时");
    expect(text).toContain("- delta (number, 可选) — 放大级数");
    expect(text).toContain('调用：call_capability(id="zoom_in", params={...})');
    expect(text).toContain("示例：放大一点");
  });

  it("无参数写「参数：无」，无示例不写示例行", () => {
    const text = renderCapability(cap("draw_clear", "draw"));
    expect(text).toContain("参数：无");
    expect(text).not.toContain("示例：");
  });

  it(`超长描述也 ≤${CAPABILITY_MAX_CHARS} 字`, () => {
    const long = cap("cap_0", "view", {
      description: "长".repeat(300),
      whenToUse: "长".repeat(300),
      params: [{ name: "p", type: "string", required: true, description: "长".repeat(300) }],
      example: "长".repeat(300),
    });
    expect(renderCapability(long).length).toBeLessThanOrEqual(CAPABILITY_MAX_CHARS);
  });
});

describe("buildCapabilityIndex", () => {
  it("count 与 capabilities 一致，params 缺省为空数组", () => {
    const spec = {
      name: "demo",
      version: "1.0",
      capabilities: [cap("zoom_in", "view"), cap("draw_clear", "draw", { params: [] })],
    };
    const index = buildCapabilityIndex(spec);
    expect(index.count).toBe(2);
    expect(index.capabilities.map((entry) => entry.id)).toEqual(["zoom_in", "draw_clear"]);
    expect(index.capabilities.every((entry) => Array.isArray(entry.params))).toBe(true);
    // 检索语料随索引落盘，否则 search.ts 只能靠 id/name 命中
    expect(index.capabilities[0]?.description).toBe("zoom_in 的说明");
    expect(index.capabilities[0]?.whenToUse).toBe("想 zoom_in 时");
  });
});
