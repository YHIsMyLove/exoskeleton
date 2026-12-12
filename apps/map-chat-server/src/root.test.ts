import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { resolvePackageRoot } from "./root.js";

const created: string[] = [];

function tempRoot(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "exo-root-"));
  created.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of created.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("resolvePackageRoot", () => {
  it("源码树布局：apps/map-chat-server/dist → 仓库根（有 exo.config.json）", () => {
    const root = tempRoot();
    fs.writeFileSync(path.join(root, "exo.config.json"), "{}");
    const dist = path.join(root, "apps", "map-chat-server", "dist");
    fs.mkdirSync(dist, { recursive: true });
    const moduleUrl = pathToFileURL(path.join(dist, "app-config.js")).href;
    expect(resolvePackageRoot(moduleUrl)).toBe(root);
  });

  it("离线包布局：node_modules/@exoskeleton/map-chat-server/dist → 包根，而不是 node_modules", () => {
    const root = tempRoot();
    fs.writeFileSync(path.join(root, "exo.config.json"), "{}");
    const dist = path.join(root, "node_modules", "@exoskeleton", "map-chat-server", "dist");
    fs.mkdirSync(dist, { recursive: true });
    const moduleUrl = pathToFileURL(path.join(dist, "app-config.js")).href;
    expect(resolvePackageRoot(moduleUrl)).toBe(root);
  });

  it("没有任何标记时回退旧行为（../../..）", () => {
    const root = tempRoot();
    const dist = path.join(root, "apps", "map-chat-server", "dist");
    fs.mkdirSync(dist, { recursive: true });
    const moduleUrl = pathToFileURL(path.join(dist, "app-config.js")).href;
    expect(resolvePackageRoot(moduleUrl)).toBe(root);
  });
});
