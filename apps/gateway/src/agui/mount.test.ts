/**
 * M4：回滚开关与 /agui 路由边界。
 * EXO_AGUI=0 必须整段 404；opencode 未就绪时 503，旧 SSE 路由不受影响。
 */
import type http from "node:http";
import { createServer as httpServer } from "node:http";
import { describe, expect, it, vi } from "vitest";
import { aguiEnabled, createAguiListener, handleAguiRoute, isAguiPath } from "./mount.js";

function fakeResponse(): {
  res: http.ServerResponse;
  status: () => number;
  body: () => string;
} {
  let code = 0;
  let payload = "";
  const res = {
    headersSent: false,
    writeHead: (next: number) => {
      code = next;
      return res;
    },
    end: (chunk?: string) => {
      payload = chunk ?? "";
      return res;
    },
  } as unknown as http.ServerResponse;
  return { res, status: () => code, body: () => payload };
}

const req = {} as http.IncomingMessage;

describe("AG-UI 回滚开关", () => {
  it("默认开启，只有显式 0/false/off 才关闭", () => {
    expect(aguiEnabled({})).toBe(true);
    expect(aguiEnabled({ EXO_AGUI: "1" })).toBe(true);
    expect(aguiEnabled({ EXO_AGUI: "0" })).toBe(false);
    expect(aguiEnabled({ EXO_AGUI: "false" })).toBe(false);
    expect(aguiEnabled({ EXO_AGUI: "OFF" })).toBe(false);
  });

  it("路径匹配只覆盖 /agui 与 /agui/*", () => {
    expect(isAguiPath("/agui")).toBe(true);
    expect(isAguiPath("/agui/agent/exo/run")).toBe(true);
    expect(isAguiPath("/agui-something")).toBe(false);
    expect(isAguiPath("/api/events")).toBe(false);
  });

  it("关闭时 404，且不会调用 listener", () => {
    const listener = vi.fn();
    const { res, status, body } = fakeResponse();
    handleAguiRoute(req, res, { enabled: false, listener });
    expect(status()).toBe(404);
    expect(body()).toContain("agui disabled");
    expect(listener).not.toHaveBeenCalled();
  });

  it("开启但 opencode 未就绪 → 503 并带原因", () => {
    const { res, status, body } = fakeResponse();
    handleAguiRoute(req, res, { enabled: true, reason: "opencode 启动中" });
    expect(status()).toBe(503);
    expect(body()).toContain("opencode 启动中");
  });

  it("开启且就绪 → 交给 CopilotKit listener", () => {
    const listener = vi.fn(() => Promise.resolve());
    const { res } = fakeResponse();
    handleAguiRoute(req, res, { enabled: true, listener });
    expect(listener).toHaveBeenCalledWith(req, res);
  });

  it("本地线程列表默认放开：GET /agui/threads 返回 200 而不是 403", async () => {
    const listener = createAguiListener({
      client: {
        session: {
          create: async () => ({ data: { id: "s-1" } }),
          promptAsync: async () => ({}),
        },
        event: {
          subscribe: async () => ({
            stream: (async function* () {})(),
          }),
        },
      },
    });
    const server = httpServer((request, response) => {
      void listener(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const address = server.address();
      const port = typeof address === "object" && address !== null ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}/agui/threads`);
      expect(response.status).toBe(200);
      const body = (await response.json()) as { threads?: unknown };
      expect(Array.isArray(body.threads)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
