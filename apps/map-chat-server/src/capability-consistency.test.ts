import { describe, expect, it } from "vitest";
import {
  checkCapabilities,
  extractInterfaceKeys,
  type Issue,
  parseCatalogIds,
  type SpecCapability,
} from "./capability-consistency.js";

const cap = (id: string, extra: Partial<SpecCapability> = {}): SpecCapability => ({
  id,
  name: id,
  whenToUse: `用 ${id} 时调用`,
  params: [],
  ...extra,
});

const inputOf = (overrides: {
  spec: SpecCapability[];
  wiki?: SpecCapability[];
  prompt?: string[];
  frontend?: string[];
  pending?: string[];
}) => ({
  sourceFile: "apps/demo/capabilities/map/capabilities.json",
  spec: { capabilities: overrides.spec },
  wiki: {
    file: "apps/map-chat-server/.cap-wiki/_capability-index.json",
    entries: overrides.wiki ?? overrides.spec,
  },
  prompt: {
    file: "apps/map-chat-server/src/opencode.ts",
    ids: overrides.prompt ?? overrides.spec.map((item) => item.id),
  },
  frontend: {
    file: "apps/demo/src/exo-map.ts",
    ids: overrides.frontend ?? overrides.spec.map((item) => item.id),
  },
  pending: overrides.pending
    ? { file: "check-capabilities.ts#cesium", ids: overrides.pending }
    : undefined,
});

const kindsOf = (issues: Issue[]): string[] =>
  issues.map((issue) => `${issue.kind}:${issue.id}`).sort();

describe("能力一致性检查", () => {
  it("新增能力未同步 wiki / prompt / 前端 → 失败", () => {
    const issues = checkCapabilities(
      inputOf({
        spec: [cap("zoom_in"), cap("new_cap")],
        wiki: [cap("zoom_in")],
        prompt: ["zoom_in"],
        frontend: ["zoom_in"],
      }),
    );

    expect(kindsOf(issues)).toEqual([
      "frontend-missing:new_cap",
      "prompt-missing:new_cap",
      "wiki-missing:new_cap",
    ]);
  });

  it("前端漏注册 window.exoMap 函数 → 失败", () => {
    const issues = checkCapabilities(
      inputOf({ spec: [cap("zoom_in"), cap("locate")], frontend: ["zoom_in"] }),
    );

    expect(kindsOf(issues)).toEqual(["frontend-missing:locate"]);
  });

  it("prompt 漏项 → 失败", () => {
    const issues = checkCapabilities(
      inputOf({ spec: [cap("zoom_in"), cap("locate")], prompt: ["zoom_in"] }),
    );

    expect(kindsOf(issues)).toEqual(["prompt-missing:locate"]);
  });

  it("wiki 过期 → 失败", () => {
    const issues = checkCapabilities(
      inputOf({
        spec: [cap("zoom_in", { whenToUse: "新的触发说法" })],
        wiki: [cap("zoom_in", { whenToUse: "旧的触发说法" })],
      }),
    );

    expect(kindsOf(issues)).toEqual(["wiki-stale:zoom_in"]);
    expect(issues[0]?.message).toContain("重新生成");
  });

  it("重复 id → 失败", () => {
    const issues = checkCapabilities(inputOf({ spec: [cap("zoom_in"), cap("zoom_in")] }));

    expect(kindsOf(issues)).toContain("duplicate:zoom_in");
  });

  it("id 改名后旧引用残留 → 失败", () => {
    const issues = checkCapabilities(
      inputOf({
        spec: [cap("zoom_in_v2")],
        wiki: [cap("zoom_in")],
        prompt: ["zoom_in"],
        frontend: ["zoom_in"],
      }),
    );

    expect(kindsOf(issues)).toEqual(
      [
        "frontend-extra:zoom_in",
        "prompt-extra:zoom_in",
        "wiki-extra:zoom_in",
        "frontend-missing:zoom_in_v2",
        "wiki-missing:zoom_in_v2",
        "prompt-missing:zoom_in_v2",
      ].sort(),
    );
  });

  it("待实现清单允许前端暂缺，但清单残留/重复实现仍失败", () => {
    const allowed = checkCapabilities(
      inputOf({
        spec: [cap("zoom_in"), cap("draw_start")],
        frontend: ["zoom_in"],
        pending: ["draw_start"],
      }),
    );
    expect(allowed).toEqual([]);

    const unknown = checkCapabilities(inputOf({ spec: [cap("zoom_in")], pending: ["ghost"] }));
    expect(kindsOf(unknown)).toEqual(["pending-unknown:ghost"]);

    const duplicated = checkCapabilities(inputOf({ spec: [cap("zoom_in")], pending: ["zoom_in"] }));
    expect(kindsOf(duplicated)).toEqual(["pending-implemented:zoom_in"]);
  });
});

describe("源码解析", () => {
  it("从 interface 取能力字段，忽略方法体与注释", () => {
    const source = [
      "export interface ExoApi {",
      "  zoom_in: ExoFn;",
      "  // 注释",
      "  draw_start?: ExoFn;",
      "}",
    ].join("\n");
    expect(extractInterfaceKeys(source, "ExoApi")).toEqual(["zoom_in", "draw_start"]);
    expect(extractInterfaceKeys(source, "Missing")).toBeUndefined();
  });

  it("从 system prompt 目录行取 id", () => {
    const catalog = [
      "- zoom_in｜放大地图｜delta:number｜放大时",
      "- locate｜定位｜lon:number｜定位时",
    ].join("\n");
    expect(parseCatalogIds(catalog)).toEqual(["zoom_in", "locate"]);
  });
});
