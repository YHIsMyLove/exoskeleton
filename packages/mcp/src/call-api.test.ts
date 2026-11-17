import { createServer as createHttpServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";

interface Captured {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

interface ToolReply {
  isError?: boolean;
  content: Array<{ type: string; text?: string }>;
}

let http: ReturnType<typeof createHttpServer>;
let client: Client;
let captured: Captured | undefined;

function reply(url: string, res: ServerResponse): void {
  if (url.startsWith("/api/secret")) {
    res.writeHead(401, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "unauthorized", token: "SECRET-TOKEN-VALUE" }));
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ code: 0, data: { id: 1, name: "张三" } }));
}

async function callApi(args: Record<string, unknown>): Promise<ToolReply> {
  const result = await client.callTool({ name: "call_api", arguments: args });
  return result as unknown as ToolReply;
}

function textOf(result: ToolReply): string {
  return result.content.map((item) => item.text ?? "").join("");
}

beforeEach(async () => {
  captured = undefined;
  http = createHttpServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      captured = {
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      reply(req.url ?? "", res);
    });
  });

  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  const { port } = http.address() as AddressInfo;
  const config = loadConfig({ EXO_BASE_URL: `http://127.0.0.1:${port}` });

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: "e2e-client", version: "0.0.0" });
  await Promise.all([
    client.connect(clientTransport),
    createServer(config).connect(serverTransport),
  ]);
});

afterEach(async () => {
  await client.close();
  http.closeAllConnections();
  await new Promise<void>((resolve) => http.close(() => resolve()));
});

describe("call_api 端到端", () => {
  it("GET 带 query 拼进 URL 并返回 body", async () => {
    const result = await callApi({
      method: "GET",
      path: "/api/user/list",
      query: { page: 1, keyword: "张" },
    });

    expect(result.isError).toBeUndefined();
    expect(captured?.method).toBe("GET");
    expect(captured?.url).toBe(`/api/user/list?page=1&keyword=${encodeURIComponent("张")}`);

    const text = textOf(result);
    expect(text).toContain("status: 200");
    expect(text).toContain("张三");
  });

  it("POST 带 JSON body 时自动加 Content-Type", async () => {
    const result = await callApi({ method: "POST", path: "/api/user", body: { name: "李四" } });

    expect(result.isError).toBeUndefined();
    expect(captured?.headers["content-type"]).toBe("application/json");
    expect(JSON.parse(captured?.body ?? "")).toEqual({ name: "李四" });
  });

  it("body 传 JSON 字符串也能正常发送", async () => {
    await callApi({ method: "PUT", path: "/api/user", body: '{"name":"王五"}' });

    expect(captured?.method).toBe("PUT");
    expect(JSON.parse(captured?.body ?? "")).toEqual({ name: "王五" });
  });

  it("401 响应体里的 token 已打码", async () => {
    const result = await callApi({ method: "GET", path: "/api/secret" });

    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("401");
    expect(text).toContain("[REDACTED]");
    expect(text).not.toContain("SECRET-TOKEN-VALUE");
  });

  it("绝对 URL / 路径穿越 / 缺方法都被拒绝且不发请求", async () => {
    const badPaths = [
      "http://evil.example/api",
      "//evil.example/api",
      "/api/../admin",
      "/api\\evil",
      "api/user/list",
    ];

    for (const path of badPaths) {
      const result = await callApi({ method: "GET", path });
      expect(result.isError, path).toBe(true);
    }

    const badMethod = await callApi({ method: "TRACE", path: "/api/user/list" });
    expect(badMethod.isError).toBe(true);
    expect(captured).toBeUndefined();
  });
});
