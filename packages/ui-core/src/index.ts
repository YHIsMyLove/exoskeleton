/**
 * @exoskeleton/ui-core：框架无关的 AG-UI 会话核心。
 *
 * 生产接法：
 *   const agent = createHttpAgent({ endpoint: "/agui/agent/exo/run" });
 *   const chat = createExoChat({ agent });
 * 测试接法：把一个实现 run(input) 的假 agent 传进来即可，不需要浏览器与后端。
 */
import { HttpAgent } from "@ag-ui/client";
import type { AguiAgent } from "./controller.js";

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

/**
 * 生产传输：POST 到 gateway 的 CopilotKit runtime 路由。
 *
 * 每次 run 新建 HttpAgent / AbortController：@ag-ui/client 的 HttpAgent.run() 复用构造时的
 * controller，abortRun() 后旧 controller 永久处于 aborted，下一次请求会被立即中止。
 * 同时通知网关 stop 路由中止服务端 opencode run（CopilotKit SSE 断连不会自动停 run）。
 */
export function createHttpAgent(config: {
  endpoint: string;
  headers?: Record<string, string>;
  agentId?: string;
}): AguiAgent {
  let active: { agent: HttpAgent; threadId: string; runId: string } | null = null;
  const build = (): HttpAgent =>
    new HttpAgent({
      url: config.endpoint,
      ...(config.headers === undefined ? {} : { headers: config.headers }),
      ...(config.agentId === undefined ? {} : { agentId: config.agentId }),
    });
  const stopEndpoint = (threadId: string): string =>
    config.endpoint.endsWith("/run")
      ? `${config.endpoint.slice(0, -4)}/stop/${encodeURIComponent(threadId)}`
      : "";
  return {
    run(input) {
      const agent = build();
      const record = { agent, threadId: input.threadId, runId: input.runId };
      active = record;
      return agent.run(input);
    },
    abortRun() {
      const record = active;
      active = null;
      record?.agent.abortRun();
      if (!record) return;
      const url = stopEndpoint(record.threadId);
      if (url === "") return;
      void fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...(config.headers ?? {}) },
        body: JSON.stringify({ runId: record.runId }),
      }).catch(() => undefined);
    },
  };
}
