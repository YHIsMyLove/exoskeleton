/**
 * M4：/agui 同进程挂载点。
 *
 * - 只有显式 EXO_AGUI=0/false/off 才关闭；关闭时 /agui* 返回 404（旧 SSE 不受影响）
 * - runtime 由本进程创建，不额外监听端口；opencode 未就绪时返回 503
 */
import type http from "node:http";
import { CopilotKitRuntime, InMemoryAgentRunner } from "@copilotkit/runtime";
import { createCopilotKitNodeListener } from "@copilotkit/runtime/node";
import type { ToolRuntime } from "@exoskeleton/capability-mcp";
import {
  buildSystemPrompt,
  type Opencode,
  readModel,
  TURN_CONTEXT_FILE,
} from "@exoskeleton/map-chat-server/opencode";
import { type AguiClient, ExoAgent } from "./agent.js";

export const AGUI_BASE_PATH = "/agui";
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" } as const;

export type AguiEnv = Record<string, string | undefined>;
export type AguiListener = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>;

/** 回滚开关：默认开，避免部署时忘配就丢掉新入口。 */
export function aguiEnabled(env: AguiEnv): boolean {
  const value = (env.EXO_AGUI ?? "").trim().toLowerCase();
  return !(value === "0" || value === "false" || value === "off");
}

export function isAguiPath(pathname: string): boolean {
  return pathname === AGUI_BASE_PATH || pathname.startsWith(`${AGUI_BASE_PATH}/`);
}

export interface AguiListenerOptions {
  client: AguiClient;
  runtime?: ToolRuntime;
  runTimeoutMs?: number;
}

/** 进程内 agent + CopilotKit listener；测试可直接传入假 client/真 ToolRuntime。 */
export function createAguiListener(options: AguiListenerOptions): AguiListener {
  const agent = new ExoAgent({
    client: options.client,
    ...(options.runtime === undefined ? {} : { runtime: options.runtime }),
    model: readModel(),
    buildSystemPrompt,
    turnContextFile: TURN_CONTEXT_FILE,
    ...(options.runTimeoutMs === undefined ? {} : { runTimeoutMs: options.runTimeoutMs }),
  });
  // 打断/立刻重发同一 thread：旧 run 未完成收尾时由新 run 接管并中止旧 agent，避免 ThreadAlreadyRunning
  const runtime = new CopilotKitRuntime({
    agents: { exo: agent },
    runner: new InMemoryAgentRunner({ onConcurrentRun: "supersede" }),
    // 本地单用户网关：无身份提供方（匿名访问即本机用户），显式放开线程列表/清空，
    // 避免默认 owner 模式下 GET /agui/threads、POST /agui/threads/clear 返回 403。
    // 若未来对外多用户部署，应改为 identifyUser（配合支持 owner 的 runner）而不是保留 open。
    threads: { access: "open" },
  });
  return createCopilotKitNodeListener({
    runtime,
    basePath: AGUI_BASE_PATH,
    cors: true,
    // 本仓库只用 HTTP/SSE；Channel 会额外开 WebSocket，单端口约束下不需要
    activateChannels: false,
  });
}

/** opencode 就绪后构造；开关关闭返回 null，调用方保持旧路由不变。 */
export function createAguiForOpencode(
  opencode: Opencode,
  env: AguiEnv = process.env,
): AguiListener | null {
  if (!aguiEnabled(env)) return null;
  return createAguiListener({
    // OpencodeClient 的签名比最小面更细，运行时结构一致
    client: opencode.client as unknown as AguiClient,
    ...(opencode.runtime === undefined ? {} : { runtime: opencode.runtime }),
  });
}

export interface AguiRouteContext {
  /** 回滚开关；关闭时统一 404，避免暴露“这里有东西但没开”。 */
  enabled: boolean;
  /** opencode 未就绪或初始化失败时为 undefined → 503。 */
  listener?: AguiListener;
  /** opencode 未就绪的原因，便于排障。 */
  reason?: string;
}

/** /agui* 的唯一入口；listener 自己负责 CORS 与 SSE。 */
export function handleAguiRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  context: AguiRouteContext,
): void {
  if (!context.enabled) {
    res.writeHead(404, JSON_HEADERS).end(JSON.stringify({ error: "agui disabled" }));
    return;
  }
  if (!context.listener) {
    res
      .writeHead(503, JSON_HEADERS)
      .end(JSON.stringify({ ready: false, error: context.reason ?? "agui 未就绪" }));
    return;
  }
  void context.listener(req, res).catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    if (res.headersSent) {
      res.end();
      return;
    }
    res.writeHead(500, JSON_HEADERS).end(JSON.stringify({ error: message }));
  });
}
