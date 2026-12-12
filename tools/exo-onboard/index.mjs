#!/usr/bin/env node
/**
 * exo onboard <项目目录|openapi.json> [--out <目录>]
 * 生成 capabilities.json 草稿 + 页面 bridge 模板 + TODO 统计，并用现有
 * @exoskeleton/capability-spec 校验、@exoskeleton/capability-core 试生成 wiki。
 *
 * 先决：pnpm --filter @exoskeleton/capability-core build（根脚本 onboard 已代跑）。
 */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { buildSpec, renderBridge } from "./onboard.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const SPEC_DIST = join(ROOT, "packages/capability-spec/dist/index.js");
const CORE_DIST = join(ROOT, "packages/capability-core/dist/index.js");

const isFile = async (path) => {
  const info = await stat(path).catch(() => undefined);
  return info?.isFile() === true;
};

const resolveInput = async (input) => {
  const info = await stat(input).catch(() => undefined);
  if (!info) throw new Error(`找不到输入：${input}`);
  if (!info.isDirectory()) return input;
  for (const name of ["openapi.json", "openapi.yaml", "openapi.yml"]) {
    const candidate = join(input, name);
    if (await isFile(candidate)) return candidate;
  }
  throw new Error(`目录里没有 openapi.json：${input}`);
};

const loadOpenApi = async (file) => {
  if (/\.ya?ml$/i.test(file)) {
    throw new Error("YAML 输入暂不支持（TODO：加 YAML 解析或先转 JSON）");
  }
  if (/\.(ts|tsx|js|mjs)$/i.test(file)) {
    throw new Error("TS 导出 API 对象解析尚未实现（TODO）；本版只支持 OpenAPI JSON");
  }
  const raw = await readFile(file, "utf8");
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error(`解析 JSON 失败：${error instanceof Error ? error.message : String(error)}`);
  }
};

const loadDist = async (path, name) => {
  try {
    return await import(pathToFileURL(path).href);
  } catch {
    throw new Error(`缺少 ${name} 构建产物：先运行 pnpm --filter @exoskeleton/capability-core build`);
  }
};

/** 生成物里不写本机绝对路径：仓库内一律用相对路径。 */
const displayPath = (file) => {
  const rel = relative(ROOT, file).replace(/\\/g, "/");
  return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? file : rel;
};

const main = async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { out: { type: "string" } },
  });
  const input = positionals[0];
  if (!input) throw new Error("用法：exo onboard <项目目录|openapi.json> [--out <目录>]");

  const file = await resolveInput(resolve(input));
  const source = displayPath(file);
  const { spec, stats, routes, baseUrl } = buildSpec(await loadOpenApi(file));

  const project =
    basename(file) === "openapi.json"
      ? basename(dirname(file))
      : basename(file).replace(/\.json$/i, "");
  const outDir = resolve(values.out ?? join("onboard-out", project));
  await mkdir(outDir, { recursive: true });
  const specFile = join(outDir, "capabilities.json");
  await writeFile(specFile, `${JSON.stringify(spec, null, 2)}\n`, "utf8");
  await writeFile(
    join(outDir, "bridge.ts"),
    renderBridge({ app: project, spec, routes, baseUrl, source }),
    "utf8",
  );
  await writeFile(
    join(outDir, "onboard-report.json"),
    `${JSON.stringify(
      { source, project, capabilities: spec.capabilities.length, fields: stats },
      null,
      2,
    )}\n`,
    "utf8",
  );

  const { validateSpec } = await loadDist(SPEC_DIST, "@exoskeleton/capability-spec");
  const checked = validateSpec(spec);
  if (!checked.ok) throw new Error(`草稿结构校验失败：\n${checked.errors.join("\n")}`);

  const { generate } = await loadDist(CORE_DIST, "@exoskeleton/capability-core");
  const wikiDir = await mkdtemp(join(tmpdir(), "exo-onboard-wiki-"));
  let generated;
  try {
    generated = await generate(specFile, wikiDir);
  } finally {
    await rm(wikiDir, { recursive: true, force: true });
  }

  const percent = Math.round(stats.inferredRatio * 100);
  console.log(`✓ 已生成 ${spec.capabilities.length} 条能力 → ${outDir}`);
  console.log(`  字段推断：${stats.inferred}/${stats.total}（${percent}%），待补 TODO ${stats.todo} 处`);
  console.log("  结构校验：通过（@exoskeleton/capability-spec）");
  console.log(`  下游生成：通过（${generated.domainCount} 域 / ${generated.capabilityCount} 能力）`);
  if (stats.todos.length > 0) {
    console.log("  TODO 清单（详见 onboard-report.json）：");
    for (const todo of stats.todos) console.log(`    - ${todo}`);
  }
};

try {
  await main();
} catch (error) {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
