import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readCapabilityIndex, resolveCapabilityId } from "./capability-index.js";

const dirs: string[] = [];

function writeIndex(body: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exo-index-"));
  dirs.push(dir);
  const file = path.join(dir, "_capability-index.json");
  fs.writeFileSync(file, JSON.stringify(body));
  return file;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const capability = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  params: [],
  description: `${id} 描述`,
  whenToUse: `${id} 时机`,
  ...extra,
});

describe("source-aware 索引", () => {
  it("source/risk/approval/status/aliasOf 透传，不丢来源标记", () => {
    const file = writeIndex({
      mode: "registry",
      sources: [{ id: "map", type: "frontend" }],
      capabilities: [
        capability("map__zoom_in", {
          source: "map",
          sourceType: "frontend",
          risk: "read",
          approval: "auto",
          status: "active",
        }),
      ],
    });
    const index = readCapabilityIndex(file);
    const entry = index?.byId.get("map__zoom_in");
    expect(entry?.source).toBe("map");
    expect(entry?.sourceType).toBe("frontend");
    expect(entry?.risk).toBe("read");
    expect(entry?.approval).toBe("auto");
    expect(entry?.status).toBe("active");
  });

  it("顶层 aliases 解析旧 id；目标不在索引时返回 undefined", () => {
    const file = writeIndex({
      aliases: { map__zoom_plus: "map__zoom_in", ghost: "map__missing" },
      capabilities: [capability("map__zoom_in", { source: "map" })],
    });
    const index = readCapabilityIndex(file);
    if (!index) throw new Error("index 应可读");
    expect(resolveCapabilityId(index, "map__zoom_plus")).toBe("map__zoom_in");
    expect(resolveCapabilityId(index, "map__zoom_in")).toBe("map__zoom_in");
    expect(resolveCapabilityId(index, "ghost")).toBeUndefined();
    expect(resolveCapabilityId(index, "nope")).toBeUndefined();
  });

  it("老索引（无 aliases / 无 source）照常可读，行为不变", () => {
    const file = writeIndex({ capabilities: [capability("zoom_in")] });
    const index = readCapabilityIndex(file);
    if (!index) throw new Error("index 应可读");
    expect(index.aliases.size).toBe(0);
    expect(index.byId.get("zoom_in")?.source).toBeUndefined();
    expect(resolveCapabilityId(index, "zoom_in")).toBe("zoom_in");
  });
});
