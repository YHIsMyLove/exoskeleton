import { describe, expect, it } from "vitest";
import { applyCors, createRouteTable, type HttpResponse, json, readJson } from "./http-shell.js";

function fakeResponse(): HttpResponse & {
  status?: number;
  body: string;
  headers: Record<string, string>;
} {
  const headers: Record<string, string> = {};
  const out = {
    body: "",
    headers,
    status: undefined as number | undefined,
    writeHead(status: number, h?: Record<string, string>) {
      out.status = status;
      if (h) Object.assign(headers, h);
    },
    end(chunk?: string) {
      out.body = chunk ?? "";
    },
    setHeader(name: string, value: string) {
      headers[name] = value;
    },
  };
  return out;
}

function fakeRequest(method: string, url: string, body?: string) {
  const listeners: Record<string, Array<(arg?: unknown) => void>> = {};
  return {
    method,
    url,
    headers: {} as Record<string, string | string[] | undefined>,
    on(event: string, listener: (arg?: unknown) => void) {
      const bucket = listeners[event] ?? [];
      bucket.push(listener);
      listeners[event] = bucket;
    },
    async flush() {
      if (body !== undefined) for (const l of listeners.data ?? []) l(body);
      for (const l of listeners.end ?? []) l();
    },
  };
}

describe("http-shell", () => {
  it("json 写出正确状态与 content-type", () => {
    const res = fakeResponse();
    json(res, 201, { ok: true });
    expect(res.status).toBe(201);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(JSON.parse(res.body)).toEqual({ ok: true });
  });

  it("CORS：命中白名单才写头", () => {
    const res = fakeResponse();
    const req = { method: "GET", url: "/", headers: { origin: "http://ok.test" } };
    applyCors(req as never, res, { origins: ["http://ok.test"] });
    expect(res.headers["access-control-allow-origin"]).toBe("http://ok.test");
    expect(res.headers.vary).toBe("origin");
  });

  it("CORS：不在白名单不写头（不能给任意来源放行）", () => {
    const res = fakeResponse();
    const req = { method: "GET", url: "/", headers: { origin: "http://evil.test" } };
    applyCors(req as never, res, { origins: ["http://ok.test"] });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("CORS：OPTIONS 返回 true 表示预检", () => {
    const res = fakeResponse();
    const req = { method: "OPTIONS", url: "/", headers: { origin: "http://ok.test" } };
    expect(applyCors(req as never, res, { origins: ["http://ok.test"] })).toBe(true);
    // 白名单为空时预检仍需应答（否则浏览器直接把请求判死），只是不写 CORS 头
    const res2 = fakeResponse();
    expect(applyCors(req as never, res2, { origins: [] })).toBe(true);
    expect(res2.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("CORS：非 OPTIONS 返回 false", () => {
    const res = fakeResponse();
    const req = { method: "GET", url: "/", headers: { origin: "http://ok.test" } };
    expect(applyCors(req as never, res, { origins: ["http://ok.test"] })).toBe(false);
  });

  it("readJson：空 body 当 {}，非法 JSON 抛错", async () => {
    const empty = fakeRequest("POST", "/");
    const p = readJson(empty as never);
    await empty.flush();
    await expect(p).resolves.toEqual({});

    const bad = fakeRequest("POST", "/", "{broken");
    const p2 = readJson(bad as never);
    await bad.flush();
    await expect(p2).rejects.toThrow();
  });

  it("readJson：超限抛错", async () => {
    const big = fakeRequest("POST", "/", "x".repeat(200));
    const p = readJson(big as never, 100);
    await big.flush();
    await expect(p).rejects.toThrow(/过大/);
  });

  it("路由：精确匹配方法 + 路径", async () => {
    const table = createRouteTable();
    let hit = "";
    table.get("/api/health", () => {
      hit = "get-health";
    });
    table.post("/api/chat", () => {
      hit = "post-chat";
    });

    const res = fakeResponse();
    expect(await table.dispatch(fakeRequest("GET", "/api/health") as never, res)).toBe(true);
    expect(hit).toBe("get-health");

    expect(await table.dispatch(fakeRequest("POST", "/api/chat") as never, res)).toBe(true);
    expect(hit).toBe("post-chat");
  });

  it("路由：未命中返回 false，方法不匹配也不命中", async () => {
    const table = createRouteTable();
    table.get("/api/health", () => {});
    const res = fakeResponse();
    expect(await table.dispatch(fakeRequest("GET", "/api/nope") as never, res)).toBe(false);
    expect(await table.dispatch(fakeRequest("POST", "/api/health") as never, res)).toBe(false);
  });

  it("路由：query 正确传给 handler", async () => {
    const table = createRouteTable();
    let sid = "";
    table.get("/api/events", (_req, _res, url) => {
      sid = url.searchParams.get("sessionId") ?? "";
    });
    await table.dispatch(
      fakeRequest("GET", "/api/events?sessionId=ses_1") as never,
      fakeResponse(),
    );
    expect(sid).toBe("ses_1");
  });
});
