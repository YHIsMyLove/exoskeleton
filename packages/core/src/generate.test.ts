import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { generate } from "./generate.js";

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

const lines = (text: string) => text.trimEnd().split("\n");

describe("generate 端到端", () => {
  it("生成后可逐层导航的目录树，且每层都在预算内", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exoskeleton-gen-"));
    const spec = await pickSpec(dir);
    const out = join(dir, "out");
    const result = await generate(spec, out);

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
    const result = await generate(spec, out);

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
    const result = await generate(spec, out);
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
    const result = await generate(spec, out);
    expect(result.apiCount).toBe(2);
    expect((await readdir(join(out, "apis"))).sort()).toEqual(["deleteUser.md", "listUsers.md"]);
  }, 30_000);
});
