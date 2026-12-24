import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { type RawData, WebSocket, WebSocketServer } from "ws";
import type { CapabilityIndex } from "./capability-index.js";
import {
  ConfigError,
  DEFAULT_KIND_TIMEOUTS,
  DEFAULT_MAX_CALL_TIMEOUT_MS,
  type KindTimeouts,
} from "./config.js";
import { isLoopbackHost, isOriginAllowed, isTokenValid, readTokenFromUrl } from "./ws-security.js";

/** 页面回执：Demo 页面的 `{id, ok, result, message}`；新版页面可带标准错误码。 */
export interface PageReply {
  ok: boolean;
  result?: unknown;
  /** 页面回什么就透传什么：NOT_FOUND / NOT_IMPLEMENTED / INVALID_PARAMS / BUSY / TIMEOUT / INTERNAL。 */
  code?: string;
  message?: string;
}

/** 页面 hello 自报的信息；老页面不发 hello → legacy=true、capabilities 为空。 */
export interface PageInfo {
  app: string | undefined;
  /** M2：页面自报来源（map / cesium）；老页面没有该字段。 */
  source?: string;
  legacy: boolean;
  /** id → kind（页面自报）；index 有该 id 时以 index 为准，这里只兜底。 */
  capabilities: Map<string, string>;
}

export interface BridgeOptions {
  /** 能力索引：提供 kind / timeoutMs；hello-ok 的 accepted 也按它过滤。 */
  index?: CapabilityIndex;
  /** kind → 毫秒；缺省用 config.ts 的内置表。 */
  kindTimeouts?: KindTimeouts;
  /** 单次调用硬顶；缺省 110000（chat-proxy 整轮上限 120s）。 */
  maxCallTimeoutMs?: number;
  /** 监听地址；缺省 127.0.0.1。非回环地址必须配 token。 */
  host?: string;
  /** 握手令牌；只从 EXO_SERVER_API_KEY / EXO_API_KEY 来，绝不写日志。 */
  token?: string;
  /** 强制令牌；缺省按 host 是否回环推导。 */
  requireToken?: boolean;
  /** Origin 白名单；缺省只允许本机回环来源，外部来源必须显式配置。 */
  allowedOrigins?: string[];
  /**
   * 复用外部 http.Server 的 upgrade 事件（单端口 gateway）：不再自己 listen 端口，
   * 由宿主在 upgrade 里调用返回的 handleUpgrade。握手校验在 handleUpgrade 内完成
   * （ws 在 noServer 模式下不执行 verifyClient）。
   */
  noServer?: boolean;
}

export interface Bridge {
  /** 实际监听端口（传 0 时由系统分配，测试用）。 */
  port: number;
  /** 把一次能力调用转给已连接的页面，等它的回执；任何异常都折成 ok:false。 */
  call(name: string, params: Record<string, unknown>): Promise<PageReply>;
  close(): Promise<void>;
}

/** 真实 bridge 额外暴露的查询面；测试里的假 bridge 只需实现 Bridge 三件套。 */
export type LiveBridge = Bridge & {
  /** 当前页面（最后连上的那个）的 hello 信息；未连接时 undefined。 */
  page(): PageInfo | undefined;
  /** 该能力实际生效的超时，测试与排查用。 */
  timeoutFor(name: string): number;
  /** noServer 模式：宿主在 http.Server 的 upgrade 事件里调用；校验失败直接 destroy。 */
  handleUpgrade?(req: IncomingMessage, socket: Duplex, head: Buffer): void;
};

const NO_PAGE = "地图页面未连接，请确认 Demo 页面已打开";

/** 页面 hello：`{type:"hello",role:"page",app?,source?,capabilities:[{id,kind?}],visible?}`；不合格的帧按普通回执处理。 */
interface PageHello {
  app: string | undefined;
  source: string | undefined;
  capabilities: Array<{ id: string; kind: string | undefined }>;
  /** 页面是否可见（前台标签）；老页面不带该字段按可见处理 */
  visible: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function readHello(message: Record<string, unknown>): PageHello | undefined {
  if (message.type !== "hello" || message.role !== "page" || !Array.isArray(message.capabilities)) {
    return undefined;
  }
  const capabilities = message.capabilities
    .filter(isRecord)
    .filter(
      (cap): cap is { id: string; kind?: unknown } => typeof cap.id === "string" && cap.id !== "",
    )
    .map((cap) => ({ id: cap.id, kind: typeof cap.kind === "string" ? cap.kind : undefined }));
  return {
    app: typeof message.app === "string" ? message.app : undefined,
    source:
      typeof message.source === "string" && message.source !== "" ? message.source : undefined,
    capabilities,
    visible: message.visible !== false,
  };
}

/**
 * 页面自报的裸 id → 索引里的对外 key（多来源为 `source__id`）。
 * 单来源/老索引没有 key 时保持裸 id，老页面不受影响。
 */
export function capabilityKey(
  index: CapabilityIndex | undefined,
  source: string | undefined,
  id: string,
): string {
  if (index === undefined) return source === undefined ? id : `${source}__${id}`;
  if (source !== undefined && index.byId.has(`${source}__${id}`)) return `${source}__${id}`;
  return index.byId.has(id) ? id : source === undefined ? id : `${source}__${id}`;
}

/**
 * 工具面 id → 页面路由：多来源索引的 `source__id` 拆成来源 + 页面认识的裸 id。
 * 没有前缀 / 索引里来源对不上时按老单页模式路由，不误伤旧页面。
 */
export function splitCapabilityName(
  index: CapabilityIndex | undefined,
  name: string,
): { source?: string; bare: string } {
  const sep = name.indexOf("__");
  if (sep <= 0) return { bare: name };
  const source = name.slice(0, sep);
  const entry = index?.byId.get(name);
  if (entry?.source !== undefined && entry.source !== source) return { bare: name };
  return { source, bare: name.slice(sep + 2) };
}

interface TimeoutPolicy {
  /** 未声明 kind 时的兜底（旧 EXO_WS_TIMEOUT_MS）。 */
  fallbackMs: number;
  kindTimeouts: KindTimeouts;
  maxCallTimeoutMs: number;
  index?: CapabilityIndex;
}

/**
 * 能力级 timeoutMs 优先，否则按 kind 查表（都没有走旧全局值），最后压硬顶。
 * 例：readonly 10s / mutation 30s / long_running 300s，硬顶默认 110s。
 */
export function resolveTimeout(
  name: string,
  page: PageInfo | undefined,
  policy: TimeoutPolicy,
): number {
  const entry = policy.index?.byId.get(name);
  // index 有该能力就只信 index（含 kind 缺失）：页面自报只给 index 没有的 id 兜底
  const kind = entry ? entry.kind : page?.capabilities.get(name);
  const kindMs = (kind === undefined ? undefined : policy.kindTimeouts[kind]) ?? policy.fallbackMs;
  return Math.min(entry?.timeoutMs ?? kindMs, policy.maxCallTimeoutMs);
}

/** ws 的 RawData → utf8 文本；只处理文本帧（页面永远发 JSON 字符串）。 */
const rawText = (raw: RawData): string =>
  Array.isArray(raw)
    ? Buffer.concat(raw).toString("utf8")
    : Buffer.from(raw as ArrayBuffer).toString("utf8");

/**
 * 在 `port` 上起 WS server；页面连上来后把 call() 的请求转发过去，按 msgId 等回执。
 *
 * 单活动页面语义（2026-11-26 真机修正）：登记所有页面，但请求只发给「活动页面」；
 * 旧实现是「最后连上的接管」，于是用户在后台标签上刷新一次，调用就全落到看不见的页面上，
 * AI 报成功而画面没反应。现在：
 *   - 活动页要能接请求：存活，且老页面（可见性未知）或自报可见；新连接只让「已知可见」的活动页拦住；
 *   - hello 自带 `visible:false` 时把活动页还给另一个可用页（含 legacy）；一个可用的都没有就清空；
 *   - 活动页面断开时自动回落到最近活跃的可见页面；没有可见页时 call() 直接返回 NO_PAGE，
 *     而不是静默打到隐藏标签上（老页面只在它自己就是活动页时才收请求）。
 */
export async function startBridge(
  port: number,
  timeoutMs: number,
  options: BridgeOptions = {},
): Promise<LiveBridge> {
  const policy: TimeoutPolicy = {
    fallbackMs: timeoutMs,
    kindTimeouts: options.kindTimeouts ?? DEFAULT_KIND_TIMEOUTS,
    maxCallTimeoutMs: options.maxCallTimeoutMs ?? DEFAULT_MAX_CALL_TIMEOUT_MS,
    index: options.index,
  };
  const host = options.host ?? "127.0.0.1";
  const requireToken = options.requireToken ?? !isLoopbackHost(host);
  // 对外监听没有令牌：拒绝启动，不做「半开」的兼容
  if (requireToken && !options.token) {
    throw new ConfigError(`能力桥监听地址 ${host} 不是本机回环地址，必须配置握手令牌`);
  }
  const noServer = options.noServer === true;
  const wss = noServer
    ? new WebSocketServer({ noServer: true })
    : new WebSocketServer({
        port,
        host,
        // 握手阶段就拒绝：Origin 防浏览器跨站，令牌防非本机客户端；消息里绝不回显令牌
        verifyClient: (info, done) => {
          if (!isOriginAllowed(info.origin, options.allowedOrigins)) {
            done(false, 403, "Origin 不被允许");
            return;
          }
          if (requireToken && !isTokenValid(options.token, readTokenFromUrl(info.req.url))) {
            done(false, 401, "未授权");
            return;
          }
          done(true);
        },
      });
  if (!noServer) {
    await new Promise<void>((resolve, reject) => {
      wss.once("listening", resolve);
      wss.once("error", reject);
    });
  }

  interface PageEntry {
    socket: WebSocket;
    info: PageInfo;
    visible: boolean;
    lastSeen: number;
  }

  const pages = new Map<WebSocket, PageEntry>();
  /**
   * 每个来源各自的活动页面（无来源/legacy 用 ""）：多来源 Demo 里 map 与 cesium 两条 WS
   * 同时在线，不能共用一个全局 active，否则后连上的页面会吞掉另一个来源的调用。
   */
  const activeByScope = new Map<string, WebSocket>();
  let seq = 0;
  const pending = new Map<string, { resolve: (reply: PageReply) => void; timer: NodeJS.Timeout }>();

  const alive = (socket: WebSocket): boolean => socket.readyState === WebSocket.OPEN;
  const scopeKey = (source: string | undefined): string => source ?? "";
  /**
   * 能接请求的页面：存活、来源匹配（指定来源时），且（老页面可见性未知 → 按可用处理）或自报可见。
   * legacy 活动页必须算可用：否则新连接把它抢走后、新页又自报不可见，就会跌到 NO_PAGE。
   */
  const usable = (entry: PageEntry | undefined, source?: string): entry is PageEntry =>
    entry !== undefined &&
    alive(entry.socket) &&
    (source === undefined || entry.info.source === source) &&
    (entry.info.legacy || entry.visible);
  /**
   * 回落到「自报可见」的页面。不发 hello 的老页面可见性未知（不可信），回落时不选它——
   * 否则又会出现「调用落在看不见的标签上，AI 报完成但画面没动」。
   * 指定来源时只在该来源的页面里选，绝不把 map 的调用落到 cesium 页。
   */
  const pickPage = (source?: string): PageEntry | undefined => {
    const key = scopeKey(source);
    const currentSocket = activeByScope.get(key);
    const current = currentSocket === undefined ? undefined : pages.get(currentSocket);
    if (usable(current, source)) return current;
    let newest: PageEntry | undefined;
    for (const entry of pages.values()) {
      if (!alive(entry.socket) || !entry.visible) continue;
      if (source !== undefined && entry.info.source !== source) continue;
      if (newest === undefined || entry.lastSeen >= newest.lastSeen) newest = entry;
    }
    return newest;
  };

  const settle = (msgId: string, reply: PageReply): void => {
    const entry = pending.get(msgId);
    if (!entry) return;
    pending.delete(msgId);
    clearTimeout(entry.timer);
    entry.resolve(reply);
  };
  const failPending = (message: string): void => {
    for (const msgId of [...pending.keys()]) settle(msgId, { ok: false, message });
  };

  wss.on("connection", (socket) => {
    // 新连接不抢已自报可见的活动页（后台标签连上/刷新不该把调用从用户正在看的页面抢走）；
    // 老页面不发 hello，保持「最后连上的接管」的旧语义。
    const entry: PageEntry = {
      socket,
      info: { app: undefined, legacy: true, capabilities: new Map() },
      // 老页面不发 hello，可见性未知 → 不参与回落（只在它自己是活动页面时收请求）
      visible: false,
      lastSeen: Date.now(),
    };
    pages.set(socket, entry);
    const currentActiveSocket = activeByScope.get("");
    const currentActive =
      currentActiveSocket === undefined ? undefined : pages.get(currentActiveSocket);
    // 只有「已知可见」的活动页才拦住新连接；老页面可见性未知，保持「最后连上的接管」旧语义
    const activeBlocksTakeover =
      currentActive !== undefined && alive(currentActive.socket) && currentActive.visible;
    if (!activeBlocksTakeover) activeByScope.set("", socket);
    socket.on("message", (raw) => {
      let message: Record<string, unknown>;
      try {
        const parsed: unknown = JSON.parse(rawText(raw));
        if (!isRecord(parsed)) return;
        message = parsed;
      } catch {
        return;
      }
      const hello = readHello(message);
      if (hello) {
        entry.lastSeen = Date.now();
        entry.visible = hello.visible;
        // 连接刚建立时登记的 "" 占位只服务 legacy；hello 带 source 后归到自己的来源活动槽
        if (hello.source !== undefined && activeByScope.get("") === socket) {
          activeByScope.delete("");
        }
        // index 有该能力时忽略页面自报的 kind（冲突要留痕）；只有 index 无该条目才兜底
        const kinds = new Map<string, string>();
        for (const cap of hello.capabilities) {
          if (cap.kind === undefined) continue;
          const key = capabilityKey(policy.index, hello.source, cap.id);
          const indexed = policy.index?.byId.get(key);
          if (indexed) {
            if (indexed.kind !== cap.kind) {
              process.stderr.write(
                `[exo-cap-mcp] 能力 ${key} 页面自报 kind=${cap.kind} 与 index kind=${indexed.kind ?? "(缺失)"} 冲突，以 index 为准\n`,
              );
            }
            continue;
          }
          kinds.set(key, cap.kind);
        }
        entry.info = {
          app: hello.app,
          ...(hello.source === undefined ? {} : { source: hello.source }),
          legacy: false,
          capabilities: kinds,
        };
        const key = scopeKey(hello.source);
        if (hello.visible) {
          // 前台标签认领自己来源的活动槽（页面切回可见时会重发 hello）
          activeByScope.set(key, socket);
        } else if (activeByScope.get(key) === socket) {
          // 后台标签自报不可见：把活动页还给同来源的另一个可用页（含 legacy）；一个都没有就清空，调用改报 NO_PAGE
          const fallback = [...pages.values()].find(
            (page) => page !== entry && usable(page, hello.source),
          );
          if (fallback) activeByScope.set(key, fallback.socket);
          else activeByScope.delete(key);
        }
        socket.send(
          JSON.stringify({
            type: "hello-ok",
            app: hello.app ?? "unknown",
            ...(hello.source === undefined ? {} : { source: hello.source }),
            accepted: hello.capabilities
              .map((cap) => capabilityKey(policy.index, hello.source, cap.id))
              .filter((key) => policy.index === undefined || policy.index.byId.has(key)),
            ts: Date.now(),
          }),
        );
        return;
      }
      settle(String(message.id), {
        ok: message.ok === true,
        result: message.result,
        code: typeof message.code === "string" ? message.code : undefined,
        message: typeof message.message === "string" ? message.message : undefined,
      });
    });
    socket.on("close", () => {
      pages.delete(socket);
      for (const [key, activeSocket] of activeByScope) {
        if (activeSocket === socket) activeByScope.delete(key);
      }
      // 还有别的存活页面就回落过去；一个都没了才算真断线
      if (pickPage() === undefined) failPending("地图页面已断开，请重新打开 Demo 页面");
    });
  });

  // noServer 模式没有自己的监听 socket，wss.address() 会抛错
  const address = noServer ? null : wss.address();
  const boundPort = address !== null && typeof address === "object" ? address.port : port;
  return {
    port: boundPort,
    page: () => pickPage()?.info,
    timeoutFor: (name) =>
      resolveTimeout(name, pickPage(splitCapabilityName(policy.index, name).source)?.info, policy),
    ...(noServer
      ? {
          // noServer 模式不执行 verifyClient，握手校验必须在这里显式做
          handleUpgrade: (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
            if (!isOriginAllowed(req.headers.origin, options.allowedOrigins)) {
              socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
              socket.destroy();
              return;
            }
            if (requireToken && !isTokenValid(options.token, readTokenFromUrl(req.url))) {
              socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
              socket.destroy();
              return;
            }
            wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
          },
        }
      : {}),
    call: async (name, params) => {
      const { source, bare } = splitCapabilityName(policy.index, name);
      const target = pickPage(source);
      if (!target || target.socket.readyState !== WebSocket.OPEN) {
        return {
          ok: false,
          message: source === undefined ? NO_PAGE : `${NO_PAGE}（来源：${source}）`,
        };
      }
      const msgId = `c${++seq}`;
      const budget = resolveTimeout(name, target.info, policy);
      return new Promise<PageReply>((resolve) => {
        const timer = setTimeout(() => {
          pending.delete(msgId);
          resolve({ ok: false, code: "TIMEOUT", message: `等待页面回执超时（${budget}ms）` });
        }, budget);
        pending.set(msgId, { resolve, timer });
        try {
          // 页面自报的是裸能力 id；多来源的 source__ 前缀只存在于工具面/索引
          target.socket.send(JSON.stringify({ id: msgId, name: bare, params }));
        } catch (error: unknown) {
          settle(msgId, {
            ok: false,
            code: "INTERNAL",
            message: `发送失败：${error instanceof Error ? error.message : String(error)}`,
          });
        }
      });
    },
    close: async () => {
      failPending("服务正在关闭");
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}
