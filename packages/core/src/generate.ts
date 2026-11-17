import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import SwaggerParser from "@apidevtools/swagger-parser";
import {
  buildApiIndex,
  groupByDomain,
  renderApi,
  renderDomain,
  renderFlatIndex,
  renderFlatSkill,
  renderIndex,
  renderSkill,
} from "./nav-tree.js";
import { parseOpenApiSpec } from "./openapi-parser.js";

export type GenerateMode = "auto" | "flat" | "tree";

/** auto 的分界：M0 实验里 ≤80 接口时全量灌入比分层导航更准也更便宜。 */
export const AUTO_FLAT_MAX_APIS = 80;

export interface GenerateOptions {
  /** 默认 auto。 */
  mode?: GenerateMode;
}

export interface GenerateResult {
  title: string;
  mode: "flat" | "tree";
  domainCount: number;
  apiCount: number;
  /** flat 三个产物的总字节；tree 不统计。 */
  sizeBytes?: number;
  /** flat 的 api-index.md 字节（唯一进上下文的文件，用于对照 30KB 目标）。 */
  apiIndexBytes?: number;
}

export function resolveMode(mode: GenerateMode, apiCount: number): "flat" | "tree" {
  if (mode !== "auto") return mode;
  return apiCount <= AUTO_FLAT_MAX_APIS ? "flat" : "tree";
}

/** 产物标记：目录里有任意一个，才认定归本工具所有（tree 先写 SKILL.md，flat 也会写它）。 */
const PRODUCT_MARKERS = ["SKILL.md", "_api-index.json"];

/**
 * 准备输出目录：不存在→建；空→用；含产物标记→清空重建；非空且无标记→拒绝。
 * 拒绝而不是清空，避免把用户自己的目录当成产物目录删掉。
 */
async function prepareOutDir(outDir: string): Promise<void> {
  const entries = await readdir(outDir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (entries === undefined) {
    await mkdir(outDir, { recursive: true });
    return;
  }
  if (entries.length === 0) return;
  if (!PRODUCT_MARKERS.some((marker) => entries.includes(marker))) {
    throw new Error(`输出目录非空且不是本工具生成，请指定空目录或先手动清理：${outDir}`);
  }
  // 只清本工具的产物，模式互切时旧 domains/apis/index*.md 不会残留
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
}

/** 读 spec、按模式渲染、落盘。只有这一层碰文件系统。 */
export async function generate(
  specPath: string,
  outDir: string,
  options: GenerateOptions = {},
): Promise<GenerateResult> {
  // SwaggerParser.parse 自带 json/yaml 解析，不需要额外的 yaml 依赖。
  const doc = (await SwaggerParser.parse(specPath)) as Record<string, unknown>;
  const parsed = await parseOpenApiSpec(doc, "");
  const title = parsed.title ?? "Untitled API";
  const domains = groupByDomain(parsed.operations, {
    defaultAuth: securityNames(doc.security),
    tagDescriptions: tagDescriptions(doc.tags),
  });
  const mode = resolveMode(options.mode ?? "auto", parsed.operations.length);

  await prepareOutDir(outDir);

  // 字符串写入不带 BOM；换行已在渲染层固定为 \n
  const put = (path: string, text: string) => writeFile(path, text, "utf8");

  // md 与 json 都取自同一份 domains，id 集合必然一致
  const apiIndexText = `${JSON.stringify(buildApiIndex(mode, basename(specPath), domains), null, 2)}\n`;
  await put(join(outDir, "_api-index.json"), apiIndexText);

  const result = {
    title,
    mode,
    domainCount: domains.length,
    apiCount: parsed.operations.length,
  };

  if (mode === "flat") {
    const skill = renderFlatSkill(title);
    const index = renderFlatIndex(domains);
    await put(join(outDir, "SKILL.md"), skill);
    await put(join(outDir, "api-index.md"), index);
    const texts = [skill, index, apiIndexText];
    return {
      ...result,
      sizeBytes: texts.reduce((sum, text) => sum + Buffer.byteLength(text, "utf8"), 0),
      apiIndexBytes: Buffer.byteLength(index, "utf8"),
    };
  }

  await mkdir(join(outDir, "domains"), { recursive: true });
  await mkdir(join(outDir, "apis"), { recursive: true });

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

  return result;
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
