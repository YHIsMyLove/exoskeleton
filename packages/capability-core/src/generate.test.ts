import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { generate } from "./generate.js";

/** Demo 的真实 spec：20 个能力 / 4 个域（camera/layer/geometry/terrain）。 */
const SPEC = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../apps/demo/capabilities/cesium/capabilities.json",
);
const CAPABILITY_MAX_CHARS = 400;
const PAGE_MAX_BYTES = 2048;

const bytes = (text: string) => Buffer.byteLength(text, "utf8");

/** 从 `[id]` 行与 apis/ 文件名收集 md 侧的 id，两条路径都要和 json 对齐。 */
function idsFromDomainPages(pages: string[]): string[] {
  return pages.flatMap((page) => [...page.matchAll(/^- \[([^\]]+)\] /gm)].map((m) => m[1] ?? ""));
}

describe("generate（真实 Demo 3D capabilities.json 端到端）", () => {
  it("产出完整目录树，md ids ≡ json ids，全部卡预算", async () => {
    const out = await mkdtemp(join(tmpdir(), "capability-core-"));
    try {
      const result = await generate(SPEC, out);
      expect(result.capabilityCount).toBe(20);
      expect(result.domainCount).toBe(4);

      const root = await readdir(out);
      // 20 条 flat 目录超过 2KB，按预算分页为 index.md + index-2.md
      expect(new Set(root)).toEqual(
        new Set([
          "_capability-index.json",
          "SKILL.md",
          "apis",
          "domains",
          "index.md",
          "index-2.md",
        ]),
      );

      const skill = await readFile(join(out, "SKILL.md"), "utf8");
      expect(bytes(skill)).toBeLessThanOrEqual(PAGE_MAX_BYTES);

      const index = await readFile(join(out, "index.md"), "utf8");
      expect(bytes(index)).toBeLessThanOrEqual(PAGE_MAX_BYTES);

      const domainFiles = (await readdir(join(out, "domains"))).sort();
      expect(domainFiles).toEqual(["camera.md", "geometry.md", "layer.md", "terrain.md"]);
      const domainPages = await Promise.all(
        domainFiles.map((file) => readFile(join(out, "domains", file), "utf8")),
      );
      for (const page of domainPages) expect(bytes(page)).toBeLessThanOrEqual(PAGE_MAX_BYTES);

      const json = JSON.parse(await readFile(join(out, "_capability-index.json"), "utf8"));
      expect(json.count).toBe(20);

      const apiFiles = (await readdir(join(out, "apis"))).map((file) => file.replace(/\.md$/, ""));
      const jsonIds = json.capabilities.map((entry: { id: string }) => entry.id);
      expect(new Set(apiFiles)).toEqual(new Set(jsonIds));
      expect(new Set(idsFromDomainPages(domainPages))).toEqual(new Set(jsonIds));

      for (const id of jsonIds) {
        const page = await readFile(join(out, "apis", `${id}.md`), "utf8");
        expect(page.length).toBeLessThanOrEqual(CAPABILITY_MAX_CHARS);
        expect(page).toContain(`call_capability(id="${id}"`);
      }
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  });

  it("重复生成到同一目录不残留旧页", async () => {
    const out = await mkdtemp(join(tmpdir(), "capability-core-"));
    try {
      await generate(SPEC, out);
      await generate(SPEC, out);
      expect((await readdir(join(out, "apis"))).length).toBe(20);
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  });

  it("非产物目录拒绝写入", async () => {
    const out = await mkdtemp(join(tmpdir(), "capability-core-"));
    try {
      await generate(SPEC, out);
      const foreign = join(out, "user-notes.txt");
      await writeFile(foreign, "x", "utf8");
      await rm(join(out, "SKILL.md"));
      await rm(join(out, "_capability-index.json"));
      await expect(generate(SPEC, out)).rejects.toThrow(/不是本工具生成/);
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  });

  it("非法 spec 明确报错，不写盘", async () => {
    const out = join(tmpdir(), `capability-core-invalid-${Date.now()}`);
    await expect(generate(SPEC.replace("capabilities.json", "missing.json"), out)).rejects.toThrow(
      /校验失败|无法读取/,
    );
  });

  it("目录切换：≤80 平铺 index，>80 保留域表", async () => {
    const dir = await mkdtemp(join(tmpdir(), "capability-core-mode-"));
    const makeSpec = (count: number) => ({
      name: "mode-demo",
      version: "1.0",
      capabilities: Array.from({ length: count }, (_, i) => ({
        id: `cap_${i}`,
        name: `能力${i}`,
        domain: "misc",
        description: `第 ${i} 个能力`,
        whenToUse: `用户想用第 ${i} 个能力时`,
      })),
    });
    try {
      const spec80 = join(dir, "spec80.json");
      await writeFile(spec80, JSON.stringify(makeSpec(80)), "utf8");
      const out80 = join(dir, "out80");
      const r80 = await generate(spec80, out80);
      expect(r80.mode).toBe("flat");
      const index80 = await readFile(join(out80, "index.md"), "utf8");
      expect(index80).toContain("- [cap_0]");
      expect(index80).not.toContain("| 域 |");

      const spec81 = join(dir, "spec81.json");
      await writeFile(spec81, JSON.stringify(makeSpec(81)), "utf8");
      const out81 = join(dir, "out81");
      const r81 = await generate(spec81, out81);
      expect(r81.mode).toBe("top-k");
      const index81 = await readFile(join(out81, "index.md"), "utf8");
      expect(index81).toContain("| 域 |");
      expect(index81).not.toContain("- [cap_0]");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
