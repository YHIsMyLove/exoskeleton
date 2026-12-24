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
const PROMPT_FILE = "apps/map-chat-server/src/opencode.ts";

/** 已声明、但 Cesium 前端尚未实现的能力；当前 19 条已全部实现，留空。 */
const CESIUM_PENDING: string[] = [];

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
}

const TARGETS: Target[] = [
  {
    name: "apps/demo 2D OpenLayers 能力（map-chat-server 运行时真源）",
    specFile: "apps/demo/capabilities/map/capabilities.json",
    wikiFile: "apps/map-chat-server/.cap-wiki/_capability-index.json",
    frontendFiles: [{ file: "apps/demo/src/exo-map.ts", interfaceName: "ExoApi" }],
    registration: {
      file: "apps/demo/src/main.ts",
      pattern: /window\.exoMap\s*=\s*Object\.fromEntries\(/,
      message: "页面没有把 api 注册到 window.exoMap",
    },
    pending: [],
  },
  {
    name: "apps/demo 3D Cesium 能力",
    specFile: "apps/demo/capabilities/cesium/capabilities.json",
    wikiFile: "apps/demo/.cap-wiki/cesium/_capability-index.json",
    frontendFiles: [
      { file: "apps/demo/src/cesium/exo-camera.ts", interfaceName: "ExoCesiumCamera" },
      { file: "apps/demo/src/cesium/exo-layer.ts", interfaceName: "ExoCesiumLayer" },
      { file: "apps/demo/src/cesium/exo-geometry.ts", interfaceName: "ExoCesiumGeometry" },
      { file: "apps/demo/src/cesium/exo-terrain.ts", interfaceName: "ExoCesiumTerrain" },
    ],
    registration: {
      file: "apps/demo/src/main.ts",
      pattern: /capabilities:\s*cesiumCaps/,
      message: "页面没有把已实现能力通过 hello 自报给 bridge",
    },
    pending: CESIUM_PENDING,
  },
];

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
            file: PROMPT_FILE,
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
const promptSource = await readFile(join(ROOT, PROMPT_FILE), "utf8");
const promptTemplateFile = "apps/map-chat-server/system-prompt.md";
const promptTemplate = await readFile(join(ROOT, promptTemplateFile), "utf8");
// 外置提示词模板必须留 {{CATALOG}} 占位，且运行时用 promptCatalog(query) 的候选文本替换
if (
  !promptSource.includes("promptCatalog(query).text") ||
  !promptTemplate.includes("{{CATALOG}}")
) {
  issues.push({
    file: promptTemplateFile,
    id: "",
    kind: "prompt-source",
    message: "提示词模板没有通过 {{CATALOG}} 插入 promptCatalog() 的目录文本，能力目录可能被写死",
  });
}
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
