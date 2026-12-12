/**
 * @exoskeleton/ui-core：框架无关的 AG-UI 会话核心。
 *
 * 生产接法：
 *   const agent = createHttpAgent({ endpoint: "/agui/agent/exo/run" });
 *   const chat = createExoChat({ agent });
 * 测试接法：把一个实现 run(input) 的假 agent 传进来即可，不需要浏览器与后端。
 */
import { HttpAgent } from "@ag-ui/client";

export type {
  AguiAgent,
  ExoChatController,
  ExoChatOptions,
  ReconnectOptions,
} from "./controller.js";
export { createExoChat } from "./controller.js";
export type { ChatError, ErrorCode } from "./errors.js";
export { mapError, mapRunError } from "./errors.js";
export type { MessageKey } from "./i18n.js";
export { messageKeys, t } from "./i18n.js";
export { reduceEvent } from "./reducer.js";
export type {
  ApprovalCard,
  ApprovalStatus,
  ChatMessage,
  ExoChatInit,
  ExoChatState,
  Locale,
  MessageStatus,
  RunStatus,
  ToolCard,
  ToolStatus,
} from "./types.js";
export { createInitialState, hasPendingApproval } from "./types.js";

/** 生产传输：POST 到 gateway 的 CopilotKit runtime 路由。 */
export function createHttpAgent(config: {
  endpoint: string;
  headers?: Record<string, string>;
  agentId?: string;
}): HttpAgent {
  return new HttpAgent({
    url: config.endpoint,
    ...(config.headers === undefined ? {} : { headers: config.headers }),
    ...(config.agentId === undefined ? {} : { agentId: config.agentId }),
  });
}
