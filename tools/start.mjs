// 一键启动：静态页（地图 5175 / 对话 5176）+ 后端（4098，含进程内 MCP 与 WS 8099）。
// 配置统一读包根 exo.config.json；env 仍可覆盖（见《交付说明》优先级表）。
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { startStaticServer } from "./static-server.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const configFile = process.env.EXO_CONFIG_FILE?.trim() || path.join(ROOT, "exo.config.json");

if (!fs.existsSync(configFile)) {
  console.error(`[start] 找不到配置：${configFile}`);
  process.exit(1);
}
const config = JSON.parse(fs.readFileSync(configFile, "utf8"));

const serverPort = Number(config.server?.port ?? 4098);
const host = config.server?.host ?? "127.0.0.1";
const mapPort = Number(config.frontend?.mapPort ?? 5175);
const chatPort = Number(config.frontend?.chatPort ?? 5176);
const model = config.opencode?.model ?? {};

/** 开发树用 apps 下的 dist，离线包用 web 目录；两处都探测，显式 env 最优先。 */
const pick = (envName, packed, source) => {
  const explicit = process.env[envName]?.trim();
  if (explicit) return path.resolve(ROOT, explicit);
  const packedPath = path.join(ROOT, packed);
  if (fs.existsSync(path.join(packedPath, "index.html"))) return packedPath;
  return path.join(ROOT, source);
};

const mapRoot = pick("EXO_WEB_MAP_DIR", "web/map", "apps/map/dist");
const chatRoot = pick("EXO_WEB_CHAT_DIR", "web/chat", "apps/map-chat/dist");
const serverEntry = path.join(ROOT, "apps/map-chat-server/dist/index.js");

const open = process.argv.includes("--open");
const children = [];

async function main() {
  // 先用 capabilities.json 重新生成 wiki：改了能力清单，重启即生效
  const spec = path.resolve(
    ROOT,
    process.env.EXO_SPEC ?? config.capabilities?.specFile ?? "apps/map/capabilities.json",
  );
  const wiki = path.resolve(
    ROOT,
    process.env.EXO_WIKI_DIR ?? config.capabilities?.wikiDir ?? "apps/map-chat-server/.cap-wiki",
  );
  const gen = spawnSync(
    process.execPath,
    [path.join(ROOT, "packages/capability-core/dist/cli.js"), "--spec", spec, "--out", wiki],
    { cwd: ROOT, stdio: "inherit" },
  );
  if (gen.status !== 0) {
    console.error(`[start] 能力 wiki 生成失败，检查 ${spec}`);
    process.exit(1);
  }

  const mapSrv = await startStaticServer({ root: mapRoot, port: mapPort, host, label: "地图页" });
  const chatSrv = await startStaticServer({ root: chatRoot, port: chatPort, host, label: "对话页" });

  const backend = spawn(process.execPath, [serverEntry], {
    cwd: ROOT,
    env: { ...process.env, EXO_CONFIG_FILE: configFile },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(backend);
  const prefix = (chunk) => chunk.toString().replace(/^(?=.)/gm, "[server] ");
  backend.stdout.on("data", (c) => process.stdout.write(prefix(c)));
  backend.stderr.on("data", (c) => process.stderr.write(prefix(c)));
  backend.on("exit", (code) => {
    console.error(`[start] 后端退出，code=${code}`);
    shutdown(code ?? 1);
  });

  console.log(
    [
      "",
      "  exoskeleton · OpenLayers 能力地图",
      `  地图页   ${mapSrv.url}`,
      `  对话页   ${chatSrv.url}`,
      `  后端     http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${serverPort}  (WS ${config.ws?.port ?? 8099})`,
      `  模型     ${model.providerId ?? "local-qwen"}/${model.modelId ?? "qwen3.5-4b"} ← ${model.baseURL ?? "(未配置)"}`,
      `  配置     ${configFile}`,
      "",
      "  Ctrl+C 停止全部进程。",
      "",
    ].join("\n"),
  );

  if (open) {
    // 等后端把 MCP 连上再开页面，避免首页一闪而过「未连接」
    await waitHealthy(serverPort, host, 30_000).catch(() => {});
    void openBrowser(mapSrv.url);
    void openBrowser(chatSrv.url);
  }

  const stop = () => shutdown(0);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

async function waitHealthy(port, hostName, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const base = `http://${hostName === "0.0.0.0" ? "127.0.0.1" : hostName}:${port}/api/health`;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(base);
      if (res.ok) return;
    } catch {
      // 后端还没监听，继续等
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  throw new Error("后端 30s 内未就绪");
}

function openBrowser(url) {
  const cmd =
    process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  try {
    spawn(cmd[0], cmd[1], { detached: true, stdio: "ignore" }).unref();
  } catch {
    console.log(`[start] 请手动打开 ${url}`);
  }
}

let stopping = false;
function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    try {
      child.kill();
    } catch {
      // 已退出
    }
  }
  setTimeout(() => process.exit(code), 300);
}

main().catch((error) => {
  console.error("[start] 启动失败：", error instanceof Error ? error.message : error);
  process.exit(1);
});
