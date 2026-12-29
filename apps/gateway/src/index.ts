/**
 * exo-gateway（M1）：一个进程、一个端口（EXO_PORT，默认 4097）。
 * - /api/*   健康/语音/审计/注册表 +（EXO_LEGACY_API=1 时）旧对话 API
 * - /bridge  能力桥 WebSocket（同一 http.Server 的 upgrade，noServer 模式）
 * - /agui    CopilotKit AG-UI（M4，同进程同端口；EXO_AGUI=0 关闭）
 * - /        对话页静态
 * - /map/*   地图页静态
 * opencode 仍是受管子进程；MCP host 仍只绑 loopback 临时端口。
 * 语音 HTTP 路由与 /bridge 不依赖 opencode 是否就绪，模型进程挂了它们仍可用。
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";
import { createStaticHandler, type StaticHandler } from "@exoskeleton/agent-server";
import { generateFromRegistry } from "@exoskeleton/capability-core";
import type { AuditSink } from "@exoskeleton/capability-mcp";
import { type ChatApp, createChatApp } from "@exoskeleton/map-chat-server/app";
import {
  APP,
  CAPABILITY_INDEX,
  type McpHost,
  startMcpHost,
  startOpencode,
  WIKI_DIR,
} from "@exoskeleton/map-chat-server/opencode";
import { createVoiceRouteHandler } from "@exoskeleton/map-chat-server/voice-http";
import { resolveVoiceAdapterSafe } from "@exoskeleton/voice-runtime";
import {
  type AguiListener,
  aguiEnabled,
  createAguiForOpencode,
  handleAguiRoute,
  isAguiPath,
} from "./agui/mount.js";
import { handleAuditRoute } from "./audit/routes.js";
import {
  auditDirOf,
  createDailyAuditSink,
  retentionDaysOf,
  startAuditRetention,
} from "./audit/store.js";
import { type LoadedRegistry, loadRegistry, registrySummary } from "./registry/load.js";
import { handleRegistryRoute } from "./registry/routes.js";
import { classifyPath } from "./routing.js";
import { injectRuntimeConfig, TIANDITU_TK_ENV } from "./runtime-config.js";
import { createVoiceServer } from "./voice/server.js";

const TEXT = { "content-type": "text/plain; charset=utf-8" } as const;
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" } as const;

function unavailable(res: http.ServerResponse, error: string): void {
  res.writeHead(503, JSON_HEADERS).end(JSON.stringify({ ready: false, error }));
}

function serveStatic(handler: StaticHandler, req: http.IncomingMessage, res: http.ServerResponse) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, TEXT).end("method not allowed");
    return;
  }
  if (!handler(req, res)) res.writeHead(404, TEXT).end("404");
}

function pathnameOf(req: http.IncomingMessage): string {
  return new URL(req.url ?? "/", "http://127.0.0.1").pathname;
}

/** 收尾统一入口：先关监听，再关受管子进程（opencode/MCP host），避免孤儿占端口。 */
function installShutdown(server: http.Server, close?: () => void): void {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      console.log(`[gateway] ${signal} 收到，关闭中`);
      server.close(() => process.exit(0));
      close?.();
    });
  }
}

async function main(): Promise<void> {
  for (const [label, dir] of [
    ["Demo", APP.webChatDir],
    ["Demo(备用入口)", APP.webMapDir],
  ] as const) {
    if (!fs.existsSync(path.join(dir, "index.html"))) {
      console.warn(`[gateway] ${label}构建产物缺失：${dir}（先 pnpm build），静态请求会 404`);
    }
  }

  const chatStatic = createStaticHandler({ root: APP.webChatDir });
  const mapStatic = createStaticHandler({ root: APP.webMapDir, mountPath: "/map" });
  /** 语音协议入口独立于 opencode；provider 由外部 env 决定，即使 opencode 未就绪也先可握手并返回配置状态。 */
  const voiceAdapter = await resolveVoiceAdapterSafe(process.env, (error) => {
    console.warn(`[gateway] 语音 provider 配置无效，已降级（configured=false）：${error.message}`);
  });
  const voiceServer = createVoiceServer({ adapter: voiceAdapter });
  /** /api/voice/*：独立于 opencode 与 ChatApp，opencode 未就绪时也能查询配置/转写/合成。 */
  const voiceRoute = createVoiceRouteHandler({
    voice: voiceAdapter,
    corsOrigins: APP.corsOrigins,
    host: APP.host,
  });

  // M3：审计唯一落点是按日 JSONL；工具层写失败时默认 fail-closed（EXO_AUDIT_FAIL_OPEN=1 可放开）。
  const auditDir = auditDirOf();
  const auditRetentionDays = retentionDaysOf();
  const auditSink: AuditSink = createDailyAuditSink({ dir: auditDir });
  startAuditRetention({
    dir: auditDir,
    retentionDays: auditRetentionDays,
    onError: (error: unknown) => {
      console.error(
        `[gateway] 审计清理失败：${error instanceof Error ? error.message : String(error)}`,
      );
    },
  });

  let app: ChatApp | undefined;
  let bridgeUpgrade:
    | ((req: http.IncomingMessage, socket: Duplex, head: Buffer) => void)
    | undefined;
  /** opencode 未就绪时的原因；/api/health 与其余 /api 返回 503，进程本身继续服务静态页。 */
  let startupError = "opencode 启动中";

  /** M4：/agui 与旧 /api 同进程、同端口；EXO_AGUI=0 时整段路由 404。 */
  const aguiOn = aguiEnabled(process.env);
  let aguiListener: AguiListener | undefined;
  let aguiReason = "opencode 启动中";

  /** 注册表当前状态：reload 路由与启动摘要都读它。 */
  let loaded: LoadedRegistry | null = null;

  /** 加载 → 校验 → 合并 → 生成索引/wiki；失败不覆盖最后一次成功产物（fail-closed）。 */
  async function reloadRegistry(): Promise<LoadedRegistry> {
    const next = loadRegistry({
      mode: APP.registryMode,
      files: APP.registryFiles,
      dirs: APP.registryDirs,
      legacySpec: APP.specFile,
    });
    if (next.ok && next.registry) {
      const generated = await generateFromRegistry(next.registry, WIKI_DIR);
      loaded = next;
      console.log(
        `[gateway] registry mode=${next.mode} sources=${next.registry.sources
          .map((source) => source.id)
          .join(
            ",",
          )} active=${generated.capabilityCount} catalog=${generated.mode} → ${CAPABILITY_INDEX}`,
      );
    } else {
      console.error(`[gateway] registry 加载失败：${next.errors.join("；")}`);
    }
    return next;
  }

  const registryCtx = {
    enabled: APP.registryReload,
    current: () => loaded,
    reload: reloadRegistry,
  };

  const server = http.createServer((req, res) => {
    const pathname = pathnameOf(req);
    if (pathname === "/api/audit") {
      handleAuditRoute(req, res, { dir: auditDir, retentionDays: auditRetentionDays });
      return;
    }
    if (pathname === "/api/registry" || pathname.startsWith("/api/registry/")) {
      void handleRegistryRoute(req, res, registryCtx);
      return;
    }
    if (isAguiPath(pathname)) {
      handleAguiRoute(req, res, {
        enabled: aguiOn,
        ...(aguiListener === undefined ? {} : { listener: aguiListener }),
        ...(aguiListener === undefined ? { reason: aguiReason } : {}),
      });
      return;
    }
    switch (classifyPath(pathname)) {
      case "api":
        void (async () => {
          const url = new URL(req.url ?? "/", "http://127.0.0.1");
          // 语音路由先于 app 判定：opencode 未就绪时 /api/voice/* 仍正常返回。
          if (await voiceRoute(req, res, url)) return;
          if (!app) {
            unavailable(res, startupError);
            return;
          }
          await app.handler(req, res);
        })().catch((error: unknown) => {
          if (!res.headersSent) {
            res.writeHead(500, JSON_HEADERS).end(
              JSON.stringify({
                error: error instanceof Error ? error.message : String(error),
              }),
            );
          }
        });
        return;
      case "map":
        serveStatic(mapStatic, req, res);
        return;
      case "chat": {
        // .env.local 的敏感运行时配置（如 EXO_TDT_TK）只在响应 /config.js 时注入，不落仓库。
        if (
          pathname === "/config.js" &&
          (req.method === "GET" || req.method === "HEAD") &&
          (process.env[TIANDITU_TK_ENV] ?? "").trim()
        ) {
          const configFile = path.join(APP.webChatDir, "config.js");
          if (fs.existsSync(configFile)) {
            const script = injectRuntimeConfig(fs.readFileSync(configFile, "utf8"), process.env);
            res.writeHead(200, {
              "content-type": "text/javascript; charset=utf-8",
              "cache-control": "no-store",
            });
            res.end(req.method === "HEAD" ? undefined : script);
            return;
          }
        }
        serveStatic(chatStatic, req, res);
        return;
      }
      case "bridge":
      case "voice":
        // 普通 HTTP 打到 WS 路径：明确提示 upgrade，而不是落到静态 404
        res.writeHead(426, { ...TEXT, upgrade: "websocket" }).end("upgrade required");
        return;
    }
  });

  server.on("upgrade", (req, socket, head) => {
    const kind = classifyPath(pathnameOf(req));
    if (kind === "voice") {
      voiceServer.handleUpgrade(req, socket, head);
      return;
    }
    if (kind === "bridge" && bridgeUpgrade) {
      bridgeUpgrade(req, socket, head);
      return;
    }
    socket.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
    socket.destroy();
  });

  // 先监听：静态页与 503 健康检查在 opencode 启动期间就可用（路由表要求）
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(APP.gatewayPort, APP.host, resolve);
  });

  const shownHost = APP.host === "0.0.0.0" ? "127.0.0.1" : APP.host;
  console.log(`[gateway] http://${shownHost}:${APP.gatewayPort}`);
  console.log(
    `[gateway] / Demo（三维 Cesium + 助手） · /api/* · /bridge WS · /voice WS · /agui AG-UI`,
  );

  // M2：registry 是唯一真源。加载失败时 /api 与 /bridge 都不启动（fail-closed），静态页仍可用。
  const firstLoad = await reloadRegistry();
  if (!firstLoad.ok) {
    startupError = `registry 加载失败：${firstLoad.errors.join("；")}`;
    aguiReason = startupError;
    console.error(`[gateway] ${startupError}`);
    installShutdown(server, () => voiceServer.close());
    return;
  }
  console.log(`[gateway] registry ${JSON.stringify(registrySummary(firstLoad))}`);

  // 先起 MCP host：/bridge 不依赖 opencode，模型进程挂了页面桥仍可用
  let mcpHost: McpHost | null = null;
  try {
    mcpHost = await startMcpHost({ server, audit: auditSink });
    bridgeUpgrade = mcpHost?.handleUpgrade;

    const opencode = await startOpencode({ server, mcpHost });
    app = await createChatApp(opencode, { voice: voiceAdapter });
    aguiListener = createAguiForOpencode(opencode) ?? undefined;
    console.log(
      `[gateway] /agui ${aguiOn ? (aguiListener === undefined ? "关闭" : "就绪（同端口）") : "关闭（EXO_AGUI=0）"}`,
    );
    console.log(`[gateway] opencode 就绪：${opencode.url}`);

    // opencode 子进程不关就会变成孤儿继续占端口，必须和 HTTP server 一起收；
    // mcpHost 生命周期归 gateway（startOpencode 不再关闭外部传入的 mcpHost），这里一并回收。
    installShutdown(server, () => {
      voiceServer.close();
      opencode.close();
      if (mcpHost) void mcpHost.close();
    });
  } catch (error) {
    startupError = error instanceof Error ? error.message : String(error);
    aguiReason = startupError;
    console.error(
      `[gateway] opencode 未就绪，对话类 /api/* 返回 503（/api/voice/*、/bridge 与静态页不受影响）：${startupError}`,
    );
    installShutdown(server, () => {
      voiceServer.close();
      if (mcpHost) void mcpHost.close();
    });
  }
}

main().catch((error: unknown) => {
  console.error("[gateway] 启动失败：", error instanceof Error ? error.message : error);
  process.exit(1);
});
