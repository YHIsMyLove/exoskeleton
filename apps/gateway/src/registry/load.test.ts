import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inferSourceId, loadRegistry, registrySummary } from "./load.js";

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exo-registry-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const legacySpec = (id: string) => ({
  name: id,
  version: "1.0",
  capabilities: [
    {
      id,
      name: id,
      domain: "view",
      description: `${id} 描述`,
      whenToUse: `${id} 时机`,
    },
  ],
});

const descriptorFile = (sourceId: string, capabilityId: string) => ({
  descriptorVersion: "1.0",
  source: { id: sourceId, type: "frontend", digest: `sha256:${"a".repeat(64)}` },
  capabilities: [
    {
      id: capabilityId,
      name: capabilityId,
      domain: "view",
      description: `${capabilityId} 描述`,
      whenToUse: `${capabilityId} 时机`,
      risk: "read",
    },
  ],
});

describe("loadRegistry：descriptor 模式", () => {
  it("旧 spec 与 descriptor 同目录加载，来源标记不丢、同名不串", () => {
    const root = tempDir();
    const mapDir = path.join(root, "map");
    const cesiumDir = path.join(root, "cesium-map");
    fs.mkdirSync(mapDir, { recursive: true });
    fs.mkdirSync(cesiumDir, { recursive: true });
    fs.writeFileSync(path.join(mapDir, "capabilities.json"), JSON.stringify(legacySpec("zoom_in")));
    fs.writeFileSync(
      path.join(cesiumDir, "capabilities.json"),
      JSON.stringify(descriptorFile("cesium", "zoom_in")),
    );

    const loaded = loadRegistry({
      mode: "descriptor",
      files: [path.join(mapDir, "capabilities.json"), path.join(cesiumDir, "capabilities.json")],
      legacySpec: path.join(mapDir, "capabilities.json"),
    });
    expect(loaded.ok).toBe(true);
    expect(loaded.registry?.multiSource).toBe(true);
    expect(loaded.registry?.entries.map((entry) => entry.key)).toEqual([
      "map__zoom_in",
      "cesium__zoom_in",
    ]);
    expect(loaded.registry?.entries.map((entry) => entry.source)).toEqual(["map", "cesium"]);
    expect(loaded.registry?.sources.map((source) => source.id)).toEqual(["map", "cesium"]);
    expect(registrySummary(loaded).sources).toEqual(["map", "cesium"]);
  });

  it("单个坏文件被跳过，好文件仍加载；全是坏文件才失败", () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, "good.json"), JSON.stringify(legacySpec("zoom_in")));
    fs.writeFileSync(path.join(root, "bad.json"), "{ 不是 json");
    const loaded = loadRegistry({
      mode: "descriptor",
      files: [path.join(root, "good.json"), path.join(root, "bad.json")],
      legacySpec: path.join(root, "good.json"),
    });
    expect(loaded.ok).toBe(true);
    expect(loaded.errors.join("\n")).toContain("bad.json");

    const broken = loadRegistry({
      mode: "descriptor",
      files: [path.join(root, "bad.json")],
      legacySpec: path.join(root, "bad.json"),
    });
    expect(broken.ok).toBe(false);
    expect(broken.registry).toBeNull();
  });

  it("同 source 不同 digest 冲突拒绝", () => {
    const root = tempDir();
    const a = path.join(root, "a.json");
    const b = path.join(root, "b.json");
    fs.writeFileSync(
      a,
      JSON.stringify({
        ...descriptorFile("map", "zoom_in"),
        source: { id: "map", type: "frontend", digest: `sha256:${"a".repeat(64)}` },
      }),
    );
    fs.writeFileSync(
      b,
      JSON.stringify({
        ...descriptorFile("map", "zoom_out"),
        source: { id: "map", type: "frontend", digest: `sha256:${"b".repeat(64)}` },
      }),
    );
    const loaded = loadRegistry({ mode: "descriptor", files: [a, b], legacySpec: a });
    expect(loaded.ok).toBe(false);
    expect(loaded.errors.join("\n")).toContain("不同 digest");
  });

  it("目录扫描只收 *.json，跳过 package.json", () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, "capabilities.json"), JSON.stringify(legacySpec("zoom_in")));
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "x" }));
    const loaded = loadRegistry({
      mode: "descriptor",
      files: [],
      dirs: [root],
      legacySpec: path.join(root, "capabilities.json"),
    });
    expect(loaded.ok).toBe(true);
    expect(loaded.files).toEqual([path.join(root, "capabilities.json")]);
  });
});

describe("loadRegistry：legacy 回滚", () => {
  it("EXO_REGISTRY_MODE=legacy 只读单 spec，裸 id、mode=legacy", () => {
    const root = tempDir();
    const spec = path.join(root, "map", "capabilities.json");
    fs.mkdirSync(path.dirname(spec), { recursive: true });
    fs.writeFileSync(spec, JSON.stringify(legacySpec("zoom_in")));

    const loaded = loadRegistry({ mode: "legacy", files: [], legacySpec: spec });
    expect(loaded.ok).toBe(true);
    expect(loaded.mode).toBe("legacy");
    expect(loaded.files).toEqual([spec]);
    expect(loaded.registry?.multiSource).toBe(false);
    expect(loaded.registry?.entries[0].key).toBe("zoom_in");
    expect(loaded.registry?.entries[0].source).toBe("map");
  });
});

describe("inferSourceId", () => {
  it("apps/map → map，apps/cesium-map → cesium", () => {
    expect(inferSourceId(path.join("apps", "map", "capabilities.json"))).toBe("map");
    expect(inferSourceId(path.join("apps", "cesium-map", "capabilities.json"))).toBe("cesium");
  });
});
