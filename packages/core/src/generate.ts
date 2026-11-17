import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import SwaggerParser from "@apidevtools/swagger-parser";
import { groupByDomain, renderApi, renderDomain, renderIndex, renderSkill } from "./nav-tree.js";
import { parseOpenApiSpec } from "./openapi-parser.js";

export interface GenerateResult {
  title: string;
  domainCount: number;
  apiCount: number;
}

/** 读 spec、渲染目录树、落盘。只有这一层碰文件系统。 */
export async function generate(specPath: string, outDir: string): Promise<GenerateResult> {
  // SwaggerParser.parse 自带 json/yaml 解析，不需要额外的 yaml 依赖。
  const doc = (await SwaggerParser.parse(specPath)) as Record<string, unknown>;
  const parsed = await parseOpenApiSpec(doc, "");
  const title = parsed.title ?? "Untitled API";
  const domains = groupByDomain(parsed.operations, {
    defaultAuth: securityNames(doc.security),
    tagDescriptions: tagDescriptions(doc.tags),
  });

  await mkdir(join(outDir, "domains"), { recursive: true });
  await mkdir(join(outDir, "apis"), { recursive: true });

  // 字符串写入不带 BOM；换行已在渲染层固定为 \n
  const put = (path: string, text: string) => writeFile(path, text, "utf8");

  await put(join(outDir, "SKILL.md"), renderSkill(title));

  // index 域多时会分页：index.md、index-2.md…
  for (const [index, page] of renderIndex(domains).entries()) {
    await put(join(outDir, index === 0 ? "index.md" : `index-${index + 1}.md`), page);
  }

  for (const domain of domains) {
    const pages = renderDomain(domain);
    for (const [index, page] of pages.entries()) {
      await put(
        join(
          outDir,
          "domains",
          index === 0 ? `${domain.slug}.md` : `${domain.slug}-${index + 1}.md`,
        ),
        page,
      );
    }
    for (const entry of domain.entries) {
      await put(join(outDir, "apis", `${entry.id}.md`), renderApi(entry));
    }
  }

  return { title, domainCount: domains.length, apiCount: parsed.operations.length };
}

function securityNames(security: unknown): string[] {
  if (!Array.isArray(security)) return [];
  return security.flatMap((item) => Object.keys(item as Record<string, unknown>));
}

function tagDescriptions(tags: unknown): Record<string, string> {
  if (!Array.isArray(tags)) return {};
  const out: Record<string, string> = {};
  for (const tag of tags) {
    const { name, description } = tag as { name?: string; description?: string };
    if (name && description) out[name] = description;
  }
  return out;
}
