#!/usr/bin/env node
/**
 * pnpm check:capabilities：校验每份 capabilities.json 与 wiki / system prompt / 前端注册是否同步。
 * 真源只有 capabilities.json；任何一处漏项、改名残留、重复 id 都让命令失败。
 */
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generate } from "@exoskeleton/capability-core";
import { loadSpec } from "@exoskeleton/capability-spec";
import {
  checkCapabilities,
  extractInterfaceKeys,
  type Issue,
  parseCatalogIds,
  type WikiEntry,
} from "./capability-consistency.js";
import { buildCatalog } from "./opencode.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
/** 项目清单是新增被控项目的唯一入口；可用 EXO_PROJECTS 指向别处（测试/多环境）。 */
const PROJECTS_FILE = process.env.EXO_PROJECTS ?? "exo.projects.json";

interface FrontendSource {
  file: string;
  interfaceName: string;
}

interface RegistrationCheck {
  file: string;
  pattern: RegExp;
  message: string;
}

interface Target {
  name: string;
  specFile: string;
  /** 运行时 wiki；不存在时只校验生成链路，不判定过期。 */
  wikiFile: string;
  frontendFiles: FrontendSource[];
  /** 接口键只是声明；这里再确认页面确实把它们注册到了运行时的调用入口。 */
  registration?: RegistrationCheck;
  pending: string[];
  /** 该项目自己的 system prompt；缺省用根级 promptFile（多项目共用一个模板时）。 */
  promptFile?: string;
}

interface ProjectsConfig {
  promptFile: string;
  targets: Target[];
}

const asString = (value: unknown, at: string): string => {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${at} 必须是非空字符串`);
  return value;
};

const asArray = (value: unknown, at: string): unknown[] => {
  if (!Array.isArray(value)) throw new Error(`${at} 必须是数组`);
  return value;
};

/** 读 exo.projects.json；结构错误直接抛出，避免配置写错后被静默跳过。 */
async function readProjects(file: string): Promise<ProjectsConfig> {
  const raw = JSON.parse(await readFile(resolve(ROOT, file), "utf8")) as Record<string, unknown>;
  const targets = asArray(raw.targets, "targets").map((item, i): Target => {
    const at = `targets[${i}]`;
    const target = item as Record<string, unknown>;
    const registration = target.registration as Record<string, unknown> | undefined;
    return {
      name: asString(target.name, `${at}.name`),
      specFile: asString(target.specFile, `${at}.specFile`),
      wikiFile: asString(target.wikiFile, `${at}.wikiFile`),
      frontendFiles: asArray(target.frontendFiles, `${at}.frontendFiles`).map((source, j) => {
        const entry = source as Record<string, unknown>;
        return {
          file: asString(entry.file, `${at}.frontendFiles[${j}].file`),
          interfaceName: asString(entry.interfaceName, `${at}.frontendFiles[${j}].interfaceName`),
        };
      }),
      registration: registration
        ? {
            file: asString(registration.file, `${at}.registration.file`),
            pattern: new RegExp(asString(registration.pattern, `${at}.registration.pattern`)),
            message: asString(registration.message, `${at}.registration.message`),
          }
        : undefined,
      pending:
        target.pending === undefined
          ? []
          : asArray(target.pending, `${at}.pending`).map((id, j) =>
              asString(id, `${at}.pending[${j}]`),
            ),
      promptFile:
        target.promptFile === undefined
          ? undefined
          : asString(target.promptFile, `${at}.promptFile`),
    };
  });
  if (targets.length === 0) throw new Error("targets 不能为空");
  return { promptFile: asString(raw.promptFile, "promptFile"), targets };
}

let projects: ProjectsConfig;
try {
  projects = await readProjects(PROJECTS_FILE);
} catch (error: unknown) {
  console.error(
    `✗ 无法读取项目清单 ${PROJECTS_FILE}: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exit(1);
}
const PROMPT_FILE = projects.promptFile;
const TARGETS = projects.targets;
/** 共享 prompt 只检查一次，避免多 target 重复报同一个问题。 */
const checkedPrompts = new Set<string>();

const readJson = async (file: string): Promise<unknown> =>
  JSON.parse(await readFile(file, "utf8")) as unknown;

const wikiEntriesOf = (raw: unknown): WikiEntry[] => {
  const capabilities = (raw as { capabilities?: unknown })?.capabilities;
  return Array.isArray(capabilities) ? (capabilities as WikiEntry[]) : [];
};

const readFrontendIds = async (sources: FrontendSource[], issues: Issue[]): Promise<string[]> => {
  const ids: string[] = [];
  for (const source of sources) {
    const text = await readFile(join(ROOT, source.file), "utf8");
    const keys = extractInterfaceKeys(text, source.interfaceName);
    if (!keys) {
      issues.push({
        file: source.file,
        id: "",
        kind: "frontend-source",
        message: `找不到 interface ${source.interfaceName}`,
      });
      continue;
    }
    ids.push(...keys);
  }
  return ids;
};

async function checkTarget(target: Target): Promise<{ issues: Issue[]; count: number }> {
  const specPath = join(ROOT, target.specFile);
  const promptFile = target.promptFile ?? PROMPT_FILE;
  const loaded = loadSpec(specPath);
  if (!loaded.ok) {
    return {
      issues: loaded.errors.map((error) => ({
        file: target.specFile,
        id: "",
        kind: "spec-invalid" as const,
        message: error,
      })),
      count: 0,
    };
  }

  const issues: Issue[] = [];
  if (!checkedPrompts.has(promptFile)) {
    checkedPrompts.add(promptFile);
    const promptSource = await readFile(join(ROOT, promptFile), "utf8").catch(() => undefined);
    if (promptSource === undefined) {
      issues.push({
        file: promptFile,
        id: "",
        kind: "prompt-source",
        message: "无法读取 system prompt 文件",
      });
    } else if (!/\$\{buildCatalog\(\)\}/.test(promptSource)) {
      issues.push({
        file: promptFile,
        id: "",
        kind: "prompt-source",
        message: "SYSTEM_PROMPT 没有插入 buildCatalog()，能力目录可能被写死",
      });
    }
  }
  const temp = await mkdtemp(join(tmpdir(), "exo-cap-check-"));
  try {
    // 每次现生成：保证 wiki 与真源同源；仓库里有运行时 wiki 时再用它查过期。
    try {
      await generate(specPath, temp);
    } catch (error: unknown) {
      issues.push({
        file: target.specFile,
        id: "",
        kind: "spec-invalid",
        message: error instanceof Error ? error.message : String(error),
      });
      return { issues, count: 0 };
    }
    const generatedFile = join(temp, "_capability-index.json");
    const generatedEntries = wikiEntriesOf(await readJson(generatedFile));

    const wikiFile = join(ROOT, target.wikiFile);
    const wikiExists = existsSync(wikiFile);
    let wikiEntries = generatedEntries;
    if (wikiExists) {
      try {
        wikiEntries = wikiEntriesOf(await readJson(wikiFile));
      } catch (error: unknown) {
        issues.push({
          file: target.wikiFile,
          id: "",
          kind: "wiki-missing",
          message: `运行时 wiki 无法读取：${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }
    // prompt 走运行时同一份 wiki；wiki 缺失时才退回刚生成的产物。
    const promptIndexFile = wikiExists ? wikiFile : generatedFile;

    const frontendIds = await readFrontendIds(target.frontendFiles, issues);
    if (target.registration) {
      const text = await readFile(join(ROOT, target.registration.file), "utf8");
      if (!target.registration.pattern.test(text)) {
        issues.push({
          file: target.registration.file,
          id: "",
          kind: "frontend-source",
          message: target.registration.message,
        });
      }
    }
    return {
      issues: [
        ...issues,
        ...checkCapabilities({
          sourceFile: target.specFile,
          spec: loaded.spec,
          wiki: { file: target.wikiFile, entries: wikiEntries },
          prompt: {
            file: promptFile,
            ids: parseCatalogIds(buildCatalog(promptIndexFile)),
          },
          frontend: {
            file: target.frontendFiles.map((source) => source.file).join(" + "),
            ids: frontendIds,
          },
          pending: { file: `check-capabilities.ts#${target.name}`, ids: target.pending },
        }),
      ],
      count: loaded.spec.capabilities.length,
    };
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

const issues: Issue[] = [];
let total = 0;
for (const target of TARGETS) {
  const result = await checkTarget(target);
  issues.push(...result.issues);
  total += result.count;
}

if (issues.length === 0) {
  console.log(`✓ 能力一致性通过：${TARGETS.length} 份真源 / ${total} 条能力`);
} else {
  for (const issue of issues) {
    console.error(`✗ ${issue.file}${issue.id ? ` [${issue.id}]` : ""} ${issue.message}`);
  }
  console.error(
    `能力一致性检查失败：${issues.length} 个问题（${TARGETS.length} 份真源 / ${total} 条能力）`,
  );
  process.exitCode = 1;
}
