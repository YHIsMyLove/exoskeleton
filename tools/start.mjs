// 一键启动：起 gateway（单进程单端口 4097，静态页 + /api + /agui + /bridge）。
// 配置统一读包根 exo.config.json；env 仍可覆盖（见 docs/configuration.md）。
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const configFile = process.env.EXO_CONFIG_FILE?.trim() || path.join(ROOT, "exo.config.json");

if (!fs.existsSync(configFile)) {
  console.error(`[start] 找不到配置：${configFile}`);
  process.exit(1);
}
const config = JSON.parse(fs.readFileSync(configFile, "utf8"));

const gatewayPort = Number(
  process.env.EXO_PORT ?? config.gateway?.port ?? config.server?.port ?? 4097,
);
const host = process.env.EXO_HOST ?? config.gateway?.host ?? config.server?.host ?? "127.0.0.1";
/** /api/health 就绪等待上限；opencode + MCP 冷启动通常 5–20s。 */
const startTimeoutMs = Number(process.env.EXO_START_TIMEOUT_MS ?? 120_000);
const gatewayEntry = path.join(ROOT, "apps/gateway/dist/index.js");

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
    process.env.EXO_SPEC ?? config.capabilities?.specFile ?? "apps/demo/capabilities/map/capabilities.json",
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

  return startGateway();
}

async function startGateway() {
  if (!fs.existsSync(gatewayEntry)) {
    throw new Error(`找不到 gateway 构建产物：${gatewayEntry}（先 pnpm -r build）`);
  }
  // 端口预检：被占用时直接给可操作的提示，不让 gateway 抛 EADDRINUSE 堆栈。
  await assertPortFree(gatewayPort, host);
  spawnChild(gatewayEntry, { EXO_PORT: String(gatewayPort), EXO_HOST: host }, "gateway");
  installSignals(); // 就绪等待期间按 Ctrl+C 也要收干净子进程

  // 就绪前不打印地址：静态页此时可用，但 /api/health 仍 503（opencode 启动中）。
  const health = await waitHealthy(gatewayPort, host, startTimeoutMs);

  const shownHost = host === "0.0.0.0" ? "127.0.0.1" : host;
  const demoUrl = `http://${shownHost}:${gatewayPort}/`;
  console.log(
    [
      "",
      "  exoskeleton · 单端口 gateway（已就绪）",
      `  Demo     ${demoUrl}`,
      `  能力桥   ws://${shownHost}:${gatewayPort}/bridge`,
      `  健康     ${JSON.stringify(health)}`,
      `  配置     ${configFile}`,
      "",
      "  Ctrl+C 停止全部进程。",
      "",
    ].join("\n"),
  );

  if (open) void openBrowser(demoUrl);
}

function installSignals() {
  const stop = () => shutdown(0);
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

/** 预检端口是否可绑定；EADDRINUSE 时给出关闭占用进程/换端口的明确提示。 */
function assertPortFree(port, hostName) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.unref();
    probe.once("error", (error) => {
      if (error.code === "EADDRINUSE") {
        const hint =
          process.platform === "win32"
            ? `先查占用：netstat -ano | findstr :${port}，再 taskkill /PID <pid> /T /F`
            : `先查占用：lsof -i :${port}`;
        reject(new Error(`端口 ${port} 已被占用。${hint}；或设 EXO_PORT 换一个端口。`));
        return;
      }
      reject(error);
    });
    probe.listen(port, hostName, () => probe.close(resolve));
  });
}

async function waitHealthy(port, hostName, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const base = `http://${hostName === "0.0.0.0" ? "127.0.0.1" : hostName}:${port}/api/health`;
  let last = "无响应";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(base);
      const body = await res.json().catch(() => null);
      if (res.ok && body?.ready === true) return body;
      last = `HTTP ${res.status}${body?.ready === false ? "（opencode/MCP 未就绪）" : ""}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await new Promise((r) => setTimeout(r, 800));
  }
  throw new Error(
    `等待 ${base} 就绪超时（${timeoutMs}ms，最后状态：${last}）。` +
      "常见原因：opencode 版本不是 1.19.x、EXO_API_KEY 未设置、模型地址不可达。详见上方 gateway 日志。",
  );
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

/** Windows 上 child.kill() 只杀直接子进程，opencode 等孙进程会变孤儿；taskkill /T 收整棵树。 */
function killTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32" && child.pid) {
    const result = spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore",
    });
    if (result.status === 0 || result.status === 128) return; // 128 = 进程已不存在
    console.error(`[start] taskkill 失败（pid=${child.pid}），回退 child.kill()`);
  }
  try {
    child.kill();
  } catch {
    // 已退出
  }
}

function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) killTree(child);
  setTimeout(() => process.exit(code), 300);
}

// 兜底：任何路径退出（包括未捕获异常）都不留子进程。
process.on("exit", () => {
  for (const child of children) killTree(child);
});

main().catch((error) => {
  console.error("[start] 启动失败：", error instanceof Error ? error.message : error);
  process.exit(1);
});
