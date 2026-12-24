/** 能力回执与能力函数签名：页面桥与通用能力模块共用，不依赖 WS 传输实现。 */
export interface CapabilityReply {
  ok: boolean;
  result?: unknown;
  code?: string;
  message?: string;
}

/** 页面能力一律异步：Cesium 调用可能等待加载，调用方统一 await。 */
export type CapabilityFn = (params: Record<string, unknown>) => Promise<CapabilityReply>;
