import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generate, resolveMode } from "./generate.js";

/** 本机现成的 OpenAPI 3.x spec，优先用第一份存在的。 */
const REAL_SPECS = [
  "D:/0-projects/gaea-ai/gaea-ai/docs/动态接口服务_Apifox导入.json",
  "D:/0-projects/gaea-ai/gaea-ai/docs/openapi-task.apifox.json",
];

/** 本机找不到 spec 时的最小兜底：3 个域 6 个接口。 */
const INLINE_SPEC = JSON.stringify({
  openapi: "3.0.3",
  info: { title: "内联测试系统", version: "1.0.0" },
  servers: [{ url: "https://api.test.local" }],
  security: [{ ApiKeyAuth: [] }],
  paths: {
    "/": {
      get: { operationId: "root", summary: "根信息", responses: { "200": { description: "OK" } } },
    },
    "/pets": {
      get: {
        operationId: "listPets",
        summary: "列宠物",
        responses: { "200": { description: "OK" } },
      },
      post: {
        operationId: "createPet",
        summary: "新建宠物",
        requestBody: {
          content: { "application/json": { schema: { properties: { name: { type: "string" } } } } },
        },
        responses: { "200": { description: "OK" } },
      },
    },
    "/orders": {
      get: {
        operationId: "listOrders",
        summary: "列订单",
        responses: { "200": { description: "OK" } },
      },
      post: {
        operationId: "createOrder",
        summary: "新建订单",
        responses: { "200": { description: "OK" } },
      },
    },
    "/orders/{id}": {
      get: {
        operationId: "getOrder",
        summary: "查订单",
        parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
        responses: { "200": { description: "OK" } },
      },
    },
  },
});

async function pickSpec(dir: string): Promise<string> {
  const found = process.env.EXOSKELETON_SPEC ?? REAL_SPECS.find((path) => existsSync(path));
  if (found) return found;
  const file = join(dir, "inline-openapi.json");
  await writeFile(file, INLINE_SPEC, "utf8");
  return file;
}

/** 程序化合成 spec：每个接口都带一个必填 query 参数。 */
function synthSpec(count: number): string {
  const paths: Record<string, unknown> = {};
  for (let i = 0; i < count; i += 1) {
    paths[`/svc${i % 5}/res${i}`] = {
      get: {
        operationId: `op${i}`,
        summary: `接口 ${i}`,
        parameters: [
          { name: "q", in: "query", required: true, schema: { type: "string" } },
          { name: "page", in: "query", schema: { type: "integer" } },
        ],
        responses: { "200": { description: "OK" } },
      },
    };
  }
  return JSON.stringify({
    openapi: "3.0.3",
    info: { title: "合成系统", version: "1.0.0" },
    paths,
  });
}

interface IndexJson {
  mode: string;
  count: number;
  apis: Array<{
    id: string;
    method: string;
    path: string;
    pathParams: string[];
    requiredParams: string[];
  }>;
}

async function writeSynthSpec(dir: string, count: number): Promise<string> {
  const spec = join(dir, `synth-${count}.json`);
  await writeFile(spec, synthSpec(count), "utf8");
  return spec;
}

const lines = (text: string) => text.trimEnd().split("\n");

describe("generate 端到端", () => {
  it("生成后可逐层导航的目录树，且每层都在预算内", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exoskeleton-gen-"));
    const spec = await pickSpec(dir);
    const out = join(dir, "out");
    const result = await generate(spec, out, { mode: "tree" });

    expect(result.apiCount).toBeGreaterThan(0);
    expect(result.domainCount).toBeGreaterThan(0);

    const skill = await readFile(join(out, "SKILL.md"));
    expect(Buffer.byteLength(skill)).toBeLessThanOrEqual(2048);
    expect(skill.toString("utf8")).toContain("1. 读 index.md 找域");

    const index = await readFile(join(out, "index.md"), "utf8");
    // 表头 2 行 + 每域 1 行 + 空行 + 分组方式
    const indexLines = lines(index);
    expect(indexLines).toHaveLength(result.domainCount + 4);
    expect(indexLines.at(-1)).toMatch(
      /^分组方式：(path-seg1|path-seg2|tag)(\+(path-seg1|path-seg2|tag))*$/,
    );

    const domainFiles = await readdir(join(out, "domains"));
    expect(domainFiles.length).toBeGreaterThan(0);
    for (const file of domainFiles) {
      const text = await readFile(join(out, "domains", file), "utf8");
      expect(lines(text).length, `${file} 超出行数预算`).toBeLessThanOrEqual(45);
      expect(lines(text)[0]).toMatch(/^# .+（\d+ 个接口）$/);
    }

    const apiFiles = await readdir(join(out, "apis"));
    expect(apiFiles).toHaveLength(result.apiCount);
    for (const file of apiFiles) {
      const text = await readFile(join(out, "apis", file), "utf8");
      expect(text.length, `${file} 超出字符预算`).toBeLessThanOrEqual(400);
      expect(text.startsWith("# ")).toBe(true);
    }
  }, 60_000);

  it("内联 spec 两域以上时域文件与 index 一一对应", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exoskeleton-gen-inline-"));
    const spec = join(dir, "inline.json");
    await writeFile(spec, INLINE_SPEC, "utf8");
    const out = join(dir, "out");
    const result = await generate(spec, out, { mode: "tree" });

    expect(result.domainCount).toBe(3); // pets / orders / misc
    expect(result.apiCount).toBe(6);
    const index = await readFile(join(out, "index.md"), "utf8");
    expect(index).toContain("| pets | 2 |");
    expect(index).toContain("| orders | 3 |");
    expect(index).toContain("| misc | 1 |");
  }, 30_000);

  it("operationId 只差大小写时各落一个文件，内容不串", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exoskeleton-gen-case-"));
    const spec = join(dir, "case.json");
    await writeFile(
      spec,
      JSON.stringify({
        openapi: "3.0.3",
        info: { title: "大小写冲突", version: "1.0.0" },
        paths: {
          "/a/1": {
            get: {
              operationId: "getUser",
              summary: "取用户 A",
              responses: { "200": { description: "OK" } },
            },
          },
          "/b/2": {
            get: {
              operationId: "GetUser",
              summary: "取用户 B",
              responses: { "200": { description: "OK" } },
            },
          },
        },
      }),
      "utf8",
    );

    const out = join(dir, "out");
    const result = await generate(spec, out, { mode: "tree" });
    expect(result.apiCount).toBe(2);

    const files = (await readdir(join(out, "apis"))).sort();
    expect(files).toHaveLength(2);
    // win32 文件名不区分大小写：小写后仍必须是两个不同名字
    expect(new Set(files.map((file) => file.toLowerCase())).size).toBe(2);

    const read = (name: string) => readFile(join(out, "apis", name), "utf8");
    expect(await read("getUser.md")).toContain("# GET /a/1");
    expect(await read("GetUser-2.md")).toContain("# GET /b/2");
    expect(await read("GetUser-2.md")).toContain("原始 operationId：GetUser");
  }, 30_000);

  it("读得动 yaml 格式的 spec", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exoskeleton-gen-yaml-"));
    const spec = join(dir, "openapi.yaml");
    await writeFile(
      spec,
      [
        "openapi: 3.0.3",
        "info: { title: YAML 测试系统, version: 1.0.0 }",
        "paths:",
        "  /users:",
        "    get:",
        "      operationId: listUsers",
        "      summary: 列用户",
        '      responses: { "200": { description: OK } }',
        "  /users/{id}:",
        "    delete:",
        "      operationId: deleteUser",
        "      summary: 删用户",
        "      parameters:",
        "        - { name: id, in: path, required: true, schema: { type: string } }",
        '      responses: { "204": { description: 已删除 } }',
        "",
      ].join("\n"),
      "utf8",
    );
    const out = join(dir, "out");
    const result = await generate(spec, out, { mode: "tree" });
    expect(result.apiCount).toBe(2);
    expect((await readdir(join(out, "apis"))).sort()).toEqual(["deleteUser.md", "listUsers.md"]);
  }, 30_000);
});

describe("flat / tree 双模式", () => {
  it("auto 的分界：80 接口出 flat，81 出 tree", () => {
    expect(resolveMode("auto", 80)).toBe("flat");
    expect(resolveMode("auto", 81)).toBe("tree");
    expect(resolveMode("flat", 300)).toBe("flat");
    expect(resolveMode("tree", 3)).toBe("tree");
  });

  it("30 接口 auto 出 flat：只有 3 个文件，md 每行格式正确且 id 集合与 json 相等", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exoskeleton-flat-"));
    const spec = await writeSynthSpec(dir, 30);
    const out = join(dir, "out");

    const result = await generate(spec, out);
    expect(result.mode).toBe("flat");
    expect(result.apiCount).toBe(30);

    const files = await readdir(out);
    expect(files.sort()).toEqual(["SKILL.md", "_api-index.json", "api-index.md"].sort());

    const skill = await readFile(join(out, "SKILL.md"));
    expect(Buffer.byteLength(skill)).toBeLessThanOrEqual(2048);
    expect(skill.toString("utf8")).toContain("NO_MATCH");

    const index = JSON.parse(await readFile(join(out, "_api-index.json"), "utf8")) as IndexJson;
    expect(index.mode).toBe("flat");
    expect(index.count).toBe(30);
    expect(index.apis).toHaveLength(30);
    expect(index.apis[0]?.requiredParams).toEqual(["q"]);
    // 合成 spec 的 path 没有占位符，pathParams 必须是空数组而不是缺字段
    expect(
      index.apis.every((api) => Array.isArray(api.pathParams) && api.pathParams.length === 0),
    ).toBe(true);

    const mdLines = lines(await readFile(join(out, "api-index.md"), "utf8"));
    expect(mdLines).toHaveLength(30);
    for (const line of mdLines) {
      expect(line).toMatch(/^- \[[^\]]+\] (GET|POST|PUT|PATCH|DELETE) \/\S* — .+ — 必填：.+$/);
    }

    const mdIds = new Set(mdLines.map((line) => /^- \[([^\]]+)\]/.exec(line)?.[1]));
    const jsonIds = new Set(index.apis.map((api) => api.id));
    expect(mdIds).toEqual(jsonIds);
  }, 30_000);

  it("100 接口 auto 出 tree，并额外产 _api-index.json", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exoskeleton-tree-"));
    const spec = await writeSynthSpec(dir, 100);
    const out = join(dir, "out");

    const result = await generate(spec, out);
    expect(result.mode).toBe("tree");
    expect(await readdir(out)).toContain("index.md");
    expect((await readdir(join(out, "domains"))).length).toBeGreaterThan(1);
    expect((await readdir(join(out, "apis"))).length).toBe(100);

    const index = JSON.parse(await readFile(join(out, "_api-index.json"), "utf8")) as IndexJson;
    expect(index.mode).toBe("tree");
    expect(index.count).toBe(100);

    // tree 的 apis/<id>.md 与 json 的 id 是同一批
    const files = new Set(
      (await readdir(join(out, "apis"))).map((file) => file.replace(/\.md$/, "")),
    );
    expect(files).toEqual(new Set(index.apis.map((api) => api.id)));
  }, 60_000);

  it("--mode flat 强制：300 接口也出 flat，只报告产物大小不拦截", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exoskeleton-flat-300-"));
    const spec = await writeSynthSpec(dir, 300);
    const out = join(dir, "out");

    const result = await generate(spec, out, { mode: "flat" });
    expect(result.mode).toBe("flat");
    expect(result.sizeBytes).toBeGreaterThan(0);
    expect((await readdir(out)).length).toBe(3);

    const md = await readFile(join(out, "api-index.md"));
    expect(lines(md.toString("utf8"))).toHaveLength(300);
    expect(result.apiIndexBytes).toBe(Buffer.byteLength(md));
    console.log(
      `300 接口 flat：api-index.md ${Buffer.byteLength(md)} 字节，三个产物合计 ${result.sizeBytes} 字节`,
    );
  }, 60_000);
});

describe("输出目录清理与模式互切", () => {
  it("不存在 / 空 / 有产物标记可复用；非空且无标记则报错且不动用户文件", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exoskeleton-clean-"));
    const spec = await writeSynthSpec(dir, 6);

    // 1) 不存在：连父目录一起建
    const fresh = join(dir, "a", "b");
    expect((await generate(spec, fresh)).mode).toBe("flat");
    expect((await readdir(fresh)).length).toBe(3);

    // 2) 存在且为空：直接写
    const empty = join(dir, "empty");
    await mkdir(empty);
    await generate(spec, empty);
    expect((await readdir(empty)).length).toBe(3);

    // 3) 有产物标记：tree → flat 互切后只剩 flat 的 3 个文件
    const reused = join(dir, "reused");
    await generate(spec, reused, { mode: "tree" });
    expect(await readdir(reused)).toContain("index.md");
    await generate(spec, reused, { mode: "flat" });
    expect((await readdir(reused)).sort()).toEqual(
      ["SKILL.md", "_api-index.json", "api-index.md"].sort(),
    );

    // 4) 非空且无标记：报错退出，用户文件原样保留
    const foreign = join(dir, "foreign");
    await mkdir(foreign);
    await writeFile(join(foreign, "notes.txt"), "用户自己的东西", "utf8");
    await expect(generate(spec, foreign)).rejects.toThrow(/输出目录非空且不是本工具生成/);
    expect(await readdir(foreign)).toEqual(["notes.txt"]);
  }, 60_000);
});
