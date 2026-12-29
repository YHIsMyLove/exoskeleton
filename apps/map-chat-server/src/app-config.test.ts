import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadAppConfig, resetAppConfigCacheForTests } from "./app-config.js";

const KEYS = ["EXO_CONFIG_FILE", "EXO_LEGACY_API", "EXO_REGISTRY_MODE", "EXO_LEGACY_LAUNCH"];
let saved: Record<string, string | undefined> = {};

function writeConfig(json: unknown): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exo-cfg-"));
  const file = path.join(dir, "exo.config.json");
  fs.writeFileSync(file, JSON.stringify(json));
  return file;
}

beforeEach(() => {
  saved = {};
  for (const key of KEYS) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  resetAppConfigCacheForTests();
});

afterEach(() => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  resetAppConfigCacheForTests();
});

describe("loadAppConfig 双源收口", () => {
  it("默认：旧对话接口关闭、registry 走 descriptor", () => {
    process.env.EXO_CONFIG_FILE = writeConfig({});
    const config = loadAppConfig();
    expect(config.legacyApi).toBe(false);
    expect(config.registryMode).toBe("descriptor");
  });

  it("exo.config.json 可开启 legacyApi / 切换 registry.mode，env 优先级更高", () => {
    process.env.EXO_CONFIG_FILE = writeConfig({
      server: { legacyApi: true },
      registry: { mode: "legacy" },
    });
    const fromFile = loadAppConfig();
    expect(fromFile.legacyApi).toBe(true);
    expect(fromFile.registryMode).toBe("legacy");

    process.env.EXO_LEGACY_API = "0";
    process.env.EXO_REGISTRY_MODE = "descriptor";
    resetAppConfigCacheForTests();
    const overridden = loadAppConfig();
    expect(overridden.legacyApi).toBe(false);
    expect(overridden.registryMode).toBe("descriptor");
  });

  it("结果缓存：重复调用返回同一对象，不重复读盘解析", () => {
    process.env.EXO_CONFIG_FILE = writeConfig({});
    const first = loadAppConfig();
    const second = loadAppConfig();
    expect(second).toBe(first);
  });
});
