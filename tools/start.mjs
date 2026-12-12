// 一键启动：默认只起 gateway（单进程单端口 4097，静态页 + /api + /bridge）。
// EXO_LEGACY_LAUNCH=1 回滚到旧多端口：静态页（地图 5175 / 对话 5176）+ 后端（4098，WS 8099）。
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

const legacyLaunch = process.env.EXO_LEGACY_LAUNCH === "1";
const gatewayPort = Number(
  process.env.EXO_PORT ?? config.gateway?.port ?? config.server?.port ?? 4097,
);
const serverPort = Number(config.server?.port ?? 4098);
const host = process.env.EXO_HOST ?? config.gateway?.host ?? config.server?.host ?? "127.0.0.1";
const mapPort = Number(config.frontend?.mapPort ?? 5175);
const chatPort = Number(config.frontend?.chatPort ?? 5176);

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
const gatewayEntry = path.join(ROOT, "apps/gateway/dist/index.js");
const serverEntry = path.join(ROOT, "apps/map-chat-server/dist/index.js");

const open = process.argv.includes("--open");
const children = [];

function spawnChild(entry, env, label) {
  const child = spawn(process.execPath, [entry], {
    cwd: ROOT,
    env: { ...process.env, EXO_CONFIG_FILE: configFile, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  const prefix = (chunk) => chunk.toString().replace(/^(?=.)/gm, `[${label}] `);
  child.stdout.on("data", (c) => process.stdout.write(prefix(c)));
  child.stderr.on("data", (c) => process.stderr.write(prefix(c)));
  child.on("exit", (code) => {
    console.error(`[start] ${label} 退出，code=${code}`);
    shutdown(code ?? 1);
  });
  return child;
}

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

  if (legacyLaunch) return startLegacy();
  return startGateway();
}

async function startGateway() {
  spawnChild(gatewayEntry, { EXO_PORT: String(gatewayPort), EXO_HOST: host }, "gateway");

  const shownHost = host === "0.0.0.0" ? "127.0.0.1" : host;
  const chatUrl = `http://${shownHost}:${gatewayPort}/`;
  const mapUrl = `http://${shownHost}:${gatewayPort}/map/`;
  console.log(
    [
      "",
      "  exoskeleton · 单端口 gateway",
      `  对话页   ${chatUrl}`,
      `  地图页   ${mapUrl}`,
      `  能力桥   ws://${shownHost}:${gatewayPort}/bridge`,
      `  配置     ${configFile}`,
      `  回滚     设 EXO_LEGACY_LAUNCH=1 走旧多端口`,
      "",
      "  Ctrl+C 停止全部进程。",
      "",
    ].join("\n"),
  );

  if (open) {
    await waitHealthy(gatewayPort, host, 30_000).catch(() => {});
    void openBrowser(chatUrl);
    void openBrowser(mapUrl);
  }
  installSignals();
}

async function startLegacy() {
  const mapSrv = await startStaticServer({ root: mapRoot, port: mapPort, host, label: "地图页" });
  const chatSrv = await startStaticServer({ root: chatRoot, port: chatPort, host, label: "对话页" });
  spawnChild(serverEntry, {}, "server");

  console.log(
    [
      "",
      "  exoskeleton · 旧多端口（EXO_LEGACY_LAUNCH=1）",
      `  地图页   ${mapSrv.url}`,
      `  对话页   ${chatSrv.url}`,
      `  后端     http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${serverPort}  (WS ${config.ws?.port ?? 8099})`,
      `  配置     ${configFile}`,
      "",
      "  Ctrl+C 停止全部进程。",
      "",
    ].join("\n"),
  );

  if (open) {
    await waitHealthy(serverPort, host, 30_000).catch(() => {});
    void openBrowser(mapSrv.url);
    void openBrowser(chatSrv.url);
  }
  installSignals();
}

function installSignals() {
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
