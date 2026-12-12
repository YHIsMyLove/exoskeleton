/**
 * 页面端 bridge 客户端（异步版）：连 WS、重连、hello 自报、await 回包。
 * 协议形状与 packages/capability-mcp/src/bridge.ts 的 PageReply / PageHello 对齐；
 * 页面侧不引 Node 包，类型与常量只在本文件维护一份。
 */
export interface CapabilityReply {
  ok: boolean;
  result?: unknown;
  code?: string;
  message?: string;
}

/** 页面能力一律异步：Cesium 调用可能等待加载，调用方统一 await。 */
export type CapabilityFn = (params: Record<string, unknown>) => Promise<CapabilityReply>;

export interface HelloCapability {
  id: string;
  kind: string;
}

export interface BridgeClientOptions {
  url: string;
  app: string;
  /** M2：页面来源 id（map / cesium）；多来源索引用它拼 source__id。 */
  source?: string;
  /** 只报已实现的能力；bridge 用 hello ∩ index 过滤出 accepted。 */
  capabilities: HelloCapability[];
  dispatch: (name: string, params: Record<string, unknown>) => Promise<CapabilityReply>;
  onStatus?: (connected: boolean) => void;
  onLog?: (line: string) => void;
}

const RECONNECT_MS = 2000;

/** 服务端下行帧：能力调用请求，或 hello-ok 应答。 */
interface WireMessage {
  id?: string | number;
  name?: string;
  params?: unknown;
  type?: string;
  accepted?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const parse = (data: unknown): WireMessage | undefined => {
  try {
    const value: unknown = JSON.parse(String(data));
    return isRecord(value) ? (value as WireMessage) : undefined;
  } catch {
    return undefined;
  }
};

export function connectBridge(options: BridgeClientOptions): void {
  const { url, app, source, capabilities, dispatch, onStatus, onLog } = options;

  const connect = (): void => {
    const ws = new WebSocket(url);
    ws.onopen = () => {
      onStatus?.(true);
      ws.send(
        JSON.stringify({
          type: "hello",
          role: "page",
          app,
          ...(source === undefined ? {} : { source }),
          capabilities,
        }),
      );
    };
    ws.onclose = () => {
      onStatus?.(false);
      setTimeout(connect, RECONNECT_MS);
    };
    ws.onerror = () => ws.close();
    ws.onmessage = async (event) => {
      const message = parse(event.data);
      if (!message) return;
      if (message.type === "hello-ok") {
        const accepted = Array.isArray(message.accepted) ? message.accepted : [];
        onLog?.(`hello-ok accepted=${accepted.length}: ${accepted.join(",")}`);
        return;
      }
      if (
        message.type !== undefined ||
        typeof message.name !== "string" ||
        message.id === undefined
      ) {
        return;
      }
      const params = isRecord(message.params) ? message.params : {};
      let reply: CapabilityReply;
      try {
        reply = await dispatch(message.name, params);
      } catch (error: unknown) {
        reply = {
          ok: false,
          code: "INTERNAL",
          message: error instanceof Error ? error.message : String(error),
        };
      }
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ id: message.id, ...reply }));
      }
    };
  };

  connect();
}
