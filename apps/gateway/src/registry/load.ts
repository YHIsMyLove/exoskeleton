/**
 * 注册表加载：文件投放 → descriptor 校验 → 合并。
 * legacy 模式只读旧单 spec，产物与 M1 完全一致（回滚开关的落点）。
 */
import fs from "node:fs";
import path from "node:path";
import { mergeDescriptors, type Registry } from "@exoskeleton/capability-core";
import {
  type CapabilityDescriptor,
  loadDescriptor,
  type SourceType,
} from "@exoskeleton/capability-spec";

export type RegistryMode = "descriptor" | "legacy";

export interface RegistryOptions {
  mode: RegistryMode;
  /** descriptor 模式的显式文件列表（相对仓库根已解析成绝对路径）。 */
  files: string[];
  /** descriptor 模式额外扫描的目录：只收 *.json，跳过 package/tsconfig。 */
  dirs?: string[];
  /** legacy 模式的单 spec。 */
  legacySpec: string;
  legacySourceId?: string;
  legacySourceType?: SourceType;
}

export interface LoadedRegistry {
  ok: boolean;
  mode: RegistryMode;
  registry: Registry | null;
  descriptors: CapabilityDescriptor[];
  /** 实际参与加载的文件，health/日志可见。 */
  files: string[];
  errors: string[];
}

/** 旧 spec 文件没有 source：由所在目录推导（apps/demo/capabilities/map → map，cesium → cesium）。 */
export function inferSourceId(file: string): string {
  const dir = path.basename(path.dirname(file));
  const base = dir === "cesium-map" ? "cesium" : dir;
  const safe = base.replace(/[^a-z0-9_-]/g, "-");
  return /^[a-z]/.test(safe) ? safe : `source-${safe}`;
}

const SKIP_FILES = new Set(["package.json", "tsconfig.json", "tsconfig.test.json"]);

function listJsonFiles(dir: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .filter((entry) => !SKIP_FILES.has(entry.name) && !entry.name.startsWith("tsconfig."))
    .map((entry) => path.join(dir, entry.name));
}

/** 单文件 → descriptor；失败只影响该文件（文件投毒不应拖垮其它来源）。 */
function loadOne(
  file: string,
  options: RegistryOptions,
): { descriptor?: CapabilityDescriptor; errors: string[] } {
  const loaded = loadDescriptor(file, {
    sourceId: options.legacySourceId ?? inferSourceId(file),
    sourceType: options.legacySourceType ?? "frontend",
    origin: file,
  });
  return loaded.ok
    ? { descriptor: loaded.descriptor, errors: [] }
    : { errors: loaded.errors.map((error) => `${path.basename(file)}: ${error}`) };
}

export function loadRegistry(options: RegistryOptions): LoadedRegistry {
  if (options.mode === "legacy") {
    const loaded = loadDescriptor(options.legacySpec, {
      sourceId: options.legacySourceId ?? inferSourceId(options.legacySpec),
      sourceType: options.legacySourceType ?? "manual",
      origin: options.legacySpec,
    });
    if (!loaded.ok) {
      return {
        ok: false,
        mode: "legacy",
        registry: null,
        descriptors: [],
        files: [options.legacySpec],
        errors: loaded.errors,
      };
    }
    const merged = mergeDescriptors([loaded.descriptor]);
    return {
      ok: merged.ok,
      mode: "legacy",
      registry: merged.registry,
      descriptors: [loaded.descriptor],
      files: [options.legacySpec],
      errors: merged.ok ? [] : merged.errors,
    };
  }

  const files = [...new Set([...options.files, ...(options.dirs ?? []).flatMap(listJsonFiles)])];
  if (files.length === 0) {
    return {
      ok: false,
      mode: "descriptor",
      registry: null,
      descriptors: [],
      files,
      errors: ["没有可加载的 descriptor 文件（registry.files / registry.dirs 均为空）"],
    };
  }

  const descriptors: CapabilityDescriptor[] = [];
  const errors: string[] = [];
  for (const file of files) {
    const loaded = loadOne(file, options);
    if (loaded.descriptor) descriptors.push(loaded.descriptor);
    errors.push(...loaded.errors);
  }
  if (descriptors.length === 0) {
    return { ok: false, mode: "descriptor", registry: null, descriptors, files, errors };
  }

  const merged = mergeDescriptors(descriptors);
  return {
    ok: merged.ok,
    mode: "descriptor",
    registry: merged.registry,
    descriptors,
    files,
    errors: merged.ok ? errors : [...errors, ...merged.errors],
  };
}

/** 写索引前先跑一次加载；返回给 /api/health 与 /api/registry/reload 的摘要。 */
export function registrySummary(loaded: LoadedRegistry): Record<string, unknown> {
  return {
    mode: loaded.mode,
    ok: loaded.ok,
    sources: loaded.registry?.sources.map((source) => source.id) ?? [],
    count: loaded.registry?.active.length ?? 0,
    multiSource: loaded.registry?.multiSource ?? false,
    files: loaded.files.map((file) => path.basename(file)),
    errors: loaded.errors,
  };
}
