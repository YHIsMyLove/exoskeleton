import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { AuthConfig } from "./auth-binder.js";
import { executeHttpRequest, HttpExecutorError, HttpTimeoutError } from "./http-executor.js";

interface PendingResponse {
  status: number;
  body: string;
  headers: Record<string, string>;
  /** 若设置，使服务器在给定毫秒后才响应，用于触发超时 */
  delayMs?: number;
}

/**
 * 真实本地回环 HTTP 服务器，验证 executeHttpRequest 的真实网络行为
 * （JSON 解析、查询参数拼接、鉴权头注入、超时、连接失败）。
 * 不依赖任何 mock，直接命中 node:http。
 */
function startLoopback(
  handler: (req: import("node:http").IncomingMessage) => PendingResponse,
): Promise<Server> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      res.on("error", () => {
        // 客户端已 abort（超时测试）后写入会抛错，忽略即可
      });
      const pending = handler(req);
      const respond = () => {
        res.writeHead(pending.status, pending.headers);
        res.end(pending.body);
      };
      if (pending.delayMs && pending.delayMs > 0) {
        setTimeout(respond, pending.delayMs);
      } else {
        respond();
      }
    });
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function baseUrl(server: Server): string {
  const { port } = server.address() as AddressInfo;
  return `http://127.0.0.1:${port}/`;
}

const noneAuth: AuthConfig = { type: "none", secretRef: "" };
const noopResolver = (_ref: string): string | undefined => undefined;

describe("executeHttpRequest (real loopback)", () => {
  let server: Server | undefined;

  afterEach(async () => {
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
  });

  it("returns status, parsed JSON body, and captured response headers", async () => {
    server = await startLoopback(() => ({
      status: 200,
      body: JSON.stringify({ ok: true, count: 3 }),
      headers: { "content-type": "application/json", "x-trace": "abc123" },
    }));

    const res = await executeHttpRequest(
      {
        url: baseUrl(server),
        method: "GET",
        headers: {},
        timeoutMs: 5000,
      },
      noneAuth,
      noopResolver,
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, count: 3 });
    expect(res.headers["x-trace"]).toBe("abc123");
  });

  it("appends query params to the URL", async () => {
    let capturedUrl = "";
    server = await startLoopback((req) => {
      capturedUrl = req.url ?? "";
      return { status: 200, body: "{}", headers: { "content-type": "application/json" } };
    });

    await executeHttpRequest(
      {
        url: baseUrl(server),
        method: "GET",
        headers: {},
        queryParams: { q: "hello", page: "2" },
        timeoutMs: 5000,
      },
      noneAuth,
      noopResolver,
    );

    expect(capturedUrl).toContain("q=hello");
    expect(capturedUrl).toContain("page=2");
  });

  it("injects bearer Authorization header from tokenResolver", async () => {
    let authHeader = "";
    server = await startLoopback((req) => {
      authHeader = req.headers.authorization ?? "";
      return { status: 200, body: "{}", headers: { "content-type": "application/json" } };
    });

    const res = await executeHttpRequest(
      {
        url: baseUrl(server),
        method: "GET",
        headers: {},
        timeoutMs: 5000,
      },
      { type: "bearer", secretRef: "TOKEN" },
      (ref) => (ref === "TOKEN" ? "secret-xyz" : undefined),
    );

    expect(authHeader).toBe("Bearer secret-xyz");
    expect(res.status).toBe(200);
  });

  it("serializes POST body as JSON and the server receives it", async () => {
    let received = "";
    let method = "";
    server = await startLoopback((req) => {
      method = req.method ?? "";
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c as Buffer));
      req.on("end", () => {
        received = Buffer.concat(chunks).toString("utf8");
      });
      return {
        status: 201,
        body: JSON.stringify({ created: true }),
        headers: { "content-type": "application/json" },
      };
    });

    const res = await executeHttpRequest(
      {
        url: baseUrl(server),
        method: "POST",
        headers: {},
        body: { foo: "bar", n: 42 },
        timeoutMs: 5000,
      },
      noneAuth,
      noopResolver,
    );

    expect(method).toBe("POST");
    expect(received).toBe(JSON.stringify({ foo: "bar", n: 42 }));
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ created: true });
  });

  it("returns text body when content-type is not JSON", async () => {
    server = await startLoopback(() => ({
      status: 200,
      body: "plain text payload",
      headers: { "content-type": "text/plain" },
    }));

    const res = await executeHttpRequest(
      {
        url: baseUrl(server),
        method: "GET",
        headers: {},
        timeoutMs: 5000,
      },
      noneAuth,
      noopResolver,
    );

    expect(res.body).toBe("plain text payload");
  });

  it("throws HttpTimeoutError when the server does not respond in time", async () => {
    server = await startLoopback(() => ({
      status: 200,
      body: "{}",
      headers: { "content-type": "application/json" },
      delayMs: 300,
    }));

    await expect(
      executeHttpRequest(
        {
          url: baseUrl(server),
          method: "GET",
          headers: {},
          timeoutMs: 50,
        },
        noneAuth,
        noopResolver,
      ),
    ).rejects.toBeInstanceOf(HttpTimeoutError);
  });

  it("throws HttpTimeoutError when the response body stalls after headers", async () => {
    server = await new Promise<Server>((resolve) => {
      const slow = createServer((_req, res) => {
        res.on("error", () => {});
        // 先回头部再慢慢吐 body，body 永远不结束
        res.writeHead(200, { "content-type": "application/json" });
        res.write('{"partial":');
      });
      slow.listen(0, "127.0.0.1", () => resolve(slow));
    });

    await expect(
      executeHttpRequest(
        {
          url: baseUrl(server),
          method: "GET",
          headers: {},
          timeoutMs: 80,
        },
        noneAuth,
        noopResolver,
      ),
    ).rejects.toBeInstanceOf(HttpTimeoutError);
  }, 10_000);

  it("throws HttpExecutorError when the connection is refused", async () => {
    await expect(
      executeHttpRequest(
        {
          // 端口 1 通常无服务监听，必触发连接失败
          url: "http://127.0.0.1:1/",
          method: "GET",
          headers: {},
          timeoutMs: 2000,
        },
        noneAuth,
        noopResolver,
      ),
    ).rejects.toBeInstanceOf(HttpExecutorError);
  });
});
