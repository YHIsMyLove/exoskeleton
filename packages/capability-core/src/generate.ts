import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { loadSpec } from "@exoskeleton/capability-spec";
import { type DirectoryMode, directoryMode } from "./search.js";
import {
  buildCapabilityIndex,
  groupByDomain,
  renderCapability,
  renderDomain,
  renderFlatIndex,
  renderIndex,
  renderSkill,
} from "./wiki.js";

export interface GenerateResult {
  domainCount: number;
  capabilityCount: number;
  skillBytes: number;
  /** ≤80 平铺目录；>80 域表目录（prompt 侧再按 query 做 top-k）。 */
  mode: DirectoryMode;
}

/** 产物标记：目录里有任一，才认定归本工具所有。 */
const PRODUCT_MARKERS = ["SKILL.md", "_capability-index.json"];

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
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });
}

/** 读 spec、校验、渲染、落盘。只有这一层碰文件系统。 */
export async function generate(specPath: string, outDir: string): Promise<GenerateResult> {
  const loaded = loadSpec(specPath);
  if (!loaded.ok) throw new Error(`spec 校验失败：\n${loaded.errors.join("\n")}`);

  const { spec } = loaded;
  const domains = groupByDomain(spec.capabilities);
  const mode = directoryMode(spec.capabilities.length);
  const skill = renderSkill(spec.name, mode);

  await prepareOutDir(outDir);
  const put = (path: string, text: string) => writeFile(path, text, "utf8");
  const putPages = async (dir: string, base: string, pages: string[]): Promise<void> => {
    for (const [i, page] of pages.entries()) {
      await put(join(dir, i === 0 ? `${base}.md` : `${base}-${i + 1}.md`), page);
    }
  };

  await put(
    join(outDir, "_capability-index.json"),
    `${JSON.stringify(buildCapabilityIndex(spec), null, 2)}\n`,
  );
  await put(join(outDir, "SKILL.md"), skill);
  await putPages(
    outDir,
    "index",
    mode === "flat" ? renderFlatIndex(spec.capabilities) : renderIndex(domains),
  );

  await mkdir(join(outDir, "domains"), { recursive: true });
  await mkdir(join(outDir, "apis"), { recursive: true });
  for (const domain of domains) {
    await putPages(join(outDir, "domains"), domain.slug, renderDomain(domain));
    for (const cap of domain.entries) {
      await put(join(outDir, "apis", `${cap.id}.md`), renderCapability(cap));
    }
  }

  return {
    domainCount: domains.length,
    capabilityCount: spec.capabilities.length,
    skillBytes: Buffer.byteLength(skill, "utf8"),
    mode,
  };
}
