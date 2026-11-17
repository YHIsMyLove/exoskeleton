import { describe, expect, it } from "vitest";
import type { NavDomain, NavEntry } from "./nav-tree.js";
import {
  buildApiIndex,
  groupByDomain,
  renderApi,
  renderDomain,
  renderFlatSkill,
  renderIndex,
  renderSkill,
} from "./nav-tree.js";
import type { OpenApiOperation } from "./openapi-parser.js";

function op(method: string, path: string, extra: Partial<OpenApiOperation> = {}): OpenApiOperation {
  return {
    operationId: `${method}_${path}`,
    method,
    path,
    parameters: [],
    responses: {},
    ...extra,
  };
}

function mustDomain(domains: NavDomain[]): NavDomain {
  const [domain] = domains;
  if (!domain) throw new Error("期望至少一个域");
  return domain;
}

function mustEntry(domain: NavDomain): NavEntry {
  const [entry] = domain.entries;
  if (!entry) throw new Error("期望至少一个接口");
  return entry;
}

describe("groupByDomain", () => {
  it("按 path 第一段分域", () => {
    const domains = groupByDomain([
      op("GET", "/pets", { summary: "列宠物" }),
      op("GET", "/pets/{id}"),
      op("GET", "/orders"),
      op("POST", "/orders"),
    ]);
    expect(domains.map((d) => d.slug)).toEqual(["orders", "pets"]);
    expect(domains.find((d) => d.slug === "pets")?.entries).toHaveLength(2);
  });

  it("跳过 v1/v2 版本段", () => {
    const domains = groupByDomain([op("GET", "/v2/pets/1"), op("GET", "/v2/pets/2")]);
    expect(domains.map((d) => d.name)).toEqual(["pets"]);
  });

  it("根路径与单接口域都归 misc", () => {
    const domains = groupByDomain([
      op("GET", "/"),
      op("GET", "/solo/one"),
      op("GET", "/pair/a"),
      op("GET", "/pair/b"),
    ]);
    expect(domains.map((d) => d.slug).sort()).toEqual(["misc", "pair"]);
    expect(domains.find((d) => d.slug === "misc")?.entries).toHaveLength(2);
  });

  it("hint 用 tag description，其次用首个 summary，最后写条数", () => {
    const tagged = groupByDomain([op("GET", "/pets/1"), op("GET", "/pets/2")], {
      tagDescriptions: { pets: "宠物增删改查" },
    });
    expect(tagged[0]?.hint).toBe("宠物增删改查");

    const summarized = groupByDomain([
      op("GET", "/pets/1", { summary: "列宠物" }),
      op("GET", "/pets/2", { summary: "查宠物" }),
    ]);
    expect(summarized[0]?.hint).toBe("列宠物；查宠物");

    const bare = groupByDomain([op("GET", "/pets/1"), op("GET", "/pets/2")]);
    expect(bare[0]?.hint).toBe("包含 2 个接口");
  });

  it("operationId 重复时补序号，id 全树唯一", () => {
    const ops = Array.from({ length: 6 }, (_, i) =>
      op("GET", `/pets/${i}`, { operationId: "listPets" }),
    );
    const ids = groupByDomain(ops).flatMap((d) => d.entries.map((e) => e.id));
    expect(new Set(ids).size).toBe(6);
    expect(ids).toContain("listPets-2");
  });

  it("operationId 只差大小写也算重复（win32 文件名不区分大小写）", () => {
    const ids = groupByDomain([
      op("GET", "/a/1", { operationId: "getUser" }),
      op("GET", "/b/2", { operationId: "GetUser" }),
    ]).flatMap((d) => d.entries.map((e) => e.id));

    expect(ids).toHaveLength(2);
    expect(new Set(ids.map((id) => id.toLowerCase())).size).toBe(2);
    expect(ids).toContain("getUser");
    expect(ids).toContain("GetUser-2");
  });

  it("没有 operationId 时用 method_path 兜底并去掉路径分隔符", () => {
    const [domain] = groupByDomain([{ ...op("GET", "/pets/{id}"), operationId: "" }]);
    expect(domain?.entries[0]?.id).toBe("GET__pets_id_");
  });

  it("继承 spec 顶层 security，operation 声明为空数组时视为无鉴权", () => {
    const domains = groupByDomain([op("GET", "/pets/1"), op("GET", "/pets/2", { security: [] })], {
      defaultAuth: ["ApiKeyAuth"],
    });
    expect(domains[0]?.entries.map((e) => e.auth)).toEqual(["ApiKeyAuth", "无"]);
  });
});

describe("分页", () => {
  const ops = Array.from({ length: 42 }, (_, i) =>
    op("GET", `/pets/${i}`, { summary: `宠物 ${i}` }),
  );

  it("超大域在第二段也无区分度时保持不拆，靠分页兜住", () => {
    const domain = mustDomain(groupByDomain(ops));
    expect(domain.tier).toBe("path-seg1");
    expect(domain.entries).toHaveLength(42);
  });

  it("每页最多 40 条并指向下一页", () => {
    const pages = renderDomain(mustDomain(groupByDomain(ops)));
    expect(pages).toHaveLength(2);
    expect(pages[0]?.trimEnd().split("\n")).toHaveLength(44);
    expect(pages[0]?.trimEnd().split("\n").at(-1)).toBe("下一页：pets-2.md");
    expect(pages[1]?.trimEnd().split("\n").at(-1)).toBe("- [GET__pets_41] GET /pets/41 — 宠物 41");
  });

  it("每页正文不超过 40 条且总条数不丢", () => {
    const pages = renderDomain(mustDomain(groupByDomain(ops)));
    const listed = pages.flatMap((page) =>
      page.split("\n").filter((line) => line.startsWith("- [")),
    );
    expect(pages.every((page) => page.split("\n").filter((l) => l.startsWith("- [")).length <= 40));
    expect(listed).toHaveLength(42);
  });
});

describe("三档分域", () => {
  it("第一档：首段有区分度时直接用 path-seg1", () => {
    const domains = groupByDomain([
      op("GET", "/users/1"),
      op("GET", "/users/2"),
      op("GET", "/orders/1"),
      op("GET", "/orders/2"),
    ]);
    expect(domains.map((d) => d.tier)).toEqual(["path-seg1", "path-seg1"]);
    expect(renderIndex(domains).join("\n")).toContain("分组方式：path-seg1");
  });

  it("第二档：首段退化到第二段", () => {
    // 6 个接口全在 /gaeaAI/ 下，第二段分 3 组各 2 条 → 最大组 33% 不占绝对多数
    const domains = groupByDomain([
      op("GET", "/gaeaAI/raster/a"),
      op("GET", "/gaeaAI/raster/b"),
      op("GET", "/gaeaAI/video/a"),
      op("GET", "/gaeaAI/video/b"),
      op("GET", "/gaeaAI/image/a"),
      op("GET", "/gaeaAI/image/b"),
    ]);
    expect(domains.map((d) => d.tier)).toEqual(["path-seg2", "path-seg2", "path-seg2"]);
    expect(domains.map((d) => d.slug)).toEqual(["gaeaai-image", "gaeaai-raster", "gaeaai-video"]);
    expect(renderIndex(domains).join("\n")).toContain("分组方式：path-seg2");
  });

  it("第二段 46 组也保留分组，不退回单域（无组数断崖）", () => {
    const many = Array.from({ length: 46 }, (_, i) => [
      op("GET", `/big/g${i}/a`),
      op("GET", `/big/g${i}/b`),
    ]).flat();

    const domains = groupByDomain(many);
    expect(domains.length).toBeGreaterThan(1);
    expect(domains).toHaveLength(46);
    expect(domains.every((d) => d.tier === "path-seg2")).toBe(true);
  });

  it("20 个单条子域全部并入 misc，不再一个接口一个域", () => {
    const ops = [
      ...Array.from({ length: 20 }, (_, i) => op("GET", `/big/main/${i}`)),
      ...Array.from({ length: 20 }, (_, i) => op("GET", `/big/other/${i}`)),
      ...Array.from({ length: 20 }, (_, i) => op("GET", `/big/solo${i}/x`)),
    ];

    const domains = groupByDomain(ops);
    expect(domains).toHaveLength(3);
    expect(domains.find((d) => d.name === "big/misc")?.entries).toHaveLength(20);
  });

  it("第三档：第二段也无区分度时退到 tag", () => {
    const domains = groupByDomain([
      op("GET", "/gaeaAI/AI/a", { tags: ["城市治理"] }),
      op("GET", "/gaeaAI/AI/b", { tags: ["城市治理"] }),
      op("GET", "/gaeaAI/AI/c", { tags: ["河湖四乱"] }),
      op("GET", "/gaeaAI/AI/d", { tags: ["河湖四乱"] }),
      op("GET", "/gaeaAI/AI/e", { tags: ["灾害识别"] }),
      op("GET", "/gaeaAI/AI/f", { tags: ["灾害识别"] }),
    ]);
    expect(domains.every((d) => d.tier === "tag")).toBe(true);
    expect(domains.map((d) => d.entries.length)).toEqual([2, 2, 2]);
    expect(renderIndex(domains).join("\n")).toContain("分组方式：tag");
  });

  it("到 tag 档仍无区分度时保持原域不拆", () => {
    const domains = groupByDomain([
      op("GET", "/gaeaAI/AI/a"),
      op("GET", "/gaeaAI/AI/b"),
      op("GET", "/gaeaAI/AI/c"),
    ]);
    expect(domains).toHaveLength(1);
    expect(domains[0]?.tier).toBe("path-seg1");
    expect(domains[0]?.name).toBe("gaeaAI");
    expect(domains[0]?.entries).toHaveLength(3);
  });

  it("混合档位时在 index 里列出用到的所有档", () => {
    const domains = groupByDomain([
      op("GET", "/users/1"),
      op("GET", "/users/2"),
      op("GET", "/orders/1"),
      op("GET", "/orders/2"),
      ...Array.from({ length: 6 }, (_, i) =>
        op("GET", `/gaeaAI/AI/${i}`, { tags: [i < 3 ? "A 组" : "B 组"] }),
      ),
    ]);
    expect(renderIndex(domains).join("\n")).toContain("分组方式：path-seg1+tag");
  });
});

describe("renderIndex / renderSkill", () => {
  it("每个域一行，格式固定", () => {
    const domains = groupByDomain([op("GET", "/pets/1"), op("GET", "/pets/2")]);
    const lines = (renderIndex(domains)[0] ?? "").trimEnd().split("\n");
    expect(lines[0]).toBe("| 域 | 接口数 | 什么时候进这里 |");
    expect(lines[2]).toBe("| pets | 2 | 包含 2 个接口 |");
  });

  it("45 个域 × 60 字中文 hint 时按字节分页，每页 ≤2048 字节", () => {
    const hint = "域说明".repeat(20); // 60 个中文字符，正好是 clamp 上限
    const ops = Array.from({ length: 45 }, (_, i) => [
      op("GET", `/d${i}/a`, { summary: hint }),
      op("GET", `/d${i}/b`, { summary: hint }),
    ]).flat();

    const domains = groupByDomain(ops);
    expect(domains).toHaveLength(45);
    expect(domains[0]?.hint).toHaveLength(60);

    const pages = renderIndex(domains);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      expect(Buffer.byteLength(page, "utf8"), "单页超过 2048 字节").toBeLessThanOrEqual(2048);
    }

    const listed = pages.flatMap((page) =>
      page
        .split("\n")
        .filter(
          (line) => line.startsWith("| ") && !line.startsWith("| 域") && !line.startsWith("| ---"),
        ),
    );
    expect(listed).toHaveLength(45);
    expect(pages.at(-1)?.trimEnd()).not.toContain("下一页");
  });

  it("单个域 hint 超长时截断且不死循环，整页仍 ≤2048 字节", () => {
    const giant = {
      ...mustDomain(groupByDomain([op("GET", "/giant/a"), op("GET", "/giant/b")])),
      hint: "长".repeat(2000),
    };
    const rest = groupByDomain([op("GET", "/small/a"), op("GET", "/small/b")]);

    const pages = renderIndex([giant, ...rest]);

    expect(pages.length).toBe(2);
    for (const page of pages) {
      expect(Buffer.byteLength(page, "utf8")).toBeLessThanOrEqual(2048);
    }
    expect(pages[0]).toContain("…");
    expect(pages[1]).toContain("| small | 2 |");
  });

  it("SKILL.md 不超过 2KB 且含四步导航", () => {
    const skill = renderSkill("测试系统");
    expect(Buffer.byteLength(skill, "utf8")).toBeLessThanOrEqual(2048);
    expect(skill).toContain("# 测试系统 接口导航");
    expect(skill).toContain(
      "4. 调用 call_api 时必须传 id 参数；method 和 path 由服务端根据 id 自动确定，不要填",
    );
    expect(skill).toContain("path 里的 {xxx} 用 pathParams 填");
    expect(skill).toContain("NO_MATCH");
  });

  it("flat 的 SKILL.md 同样强制 id，且不超过 2KB", () => {
    const skill = renderFlatSkill("测试系统");
    expect(Buffer.byteLength(skill, "utf8")).toBeLessThanOrEqual(2048);
    expect(skill).toContain(
      "调用 call_api 时必须传 id 参数。method 和 path 由服务端根据 id 自动确定，不要填。",
    );
  });
});

describe("renderApi", () => {
  it("列出参数、请求体、响应、鉴权与 curl 示例", () => {
    const domains = groupByDomain(
      [
        op("POST", "/pets", {
          summary: "新增宠物",
          parameters: [
            { name: "dry_run", in: "query", required: false, schema: { type: "boolean" } },
          ],
          requestBody: {
            content: {
              "application/json": { schema: { properties: { name: { type: "string" } } } },
            },
          },
          responses: { "200": { description: "OK" }, "400": { description: "参数错误" } },
        }),
      ],
      { defaultAuth: ["ApiKeyAuth"] },
    );
    const text = renderApi(mustEntry(mustDomain(domains)));
    expect(text).toContain("# POST /pets");
    expect(text).toContain("- dry_run (query, boolean, 可选)");
    expect(text).toContain("请求体：name: string");
    expect(text).toContain("响应：200 OK；400 参数错误");
    expect(text).toContain("鉴权：ApiKeyAuth");
    expect(text).toContain("curl -X POST '/pets'");
  });

  it("长 description 也压进 400 字以内", () => {
    const long = "很长的说明".repeat(200);
    const domains = groupByDomain([
      op("GET", "/pets/{id}", {
        summary: long,
        parameters: Array.from({ length: 9 }, (_, i) => ({
          name: `p${i}`,
          in: "query" as const,
          required: true,
          description: long,
          schema: { type: "string" },
        })),
        responses: { "200": { description: long } },
      }),
    ]);
    expect(renderApi(mustEntry(mustDomain(domains))).length).toBeLessThanOrEqual(400);
  });
});

describe("buildApiIndex", () => {
  it("pathParams 提取 path 里全部 {xxx} 占位符，无占位符为空数组", () => {
    const domains = groupByDomain([
      op("GET", "/pets/{petId}/owners/{ownerId}"),
      op("GET", "/pets"),
    ]);

    const index = buildApiIndex("flat", "spec.json", domains);
    const byPath = new Map(index.apis.map((api) => [api.path, api.pathParams]));

    expect(byPath.get("/pets/{petId}/owners/{ownerId}")).toEqual(["petId", "ownerId"]);
    expect(byPath.get("/pets")).toEqual([]);
  });
});
