import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeHttpRequest, HttpExecutorError, HttpTimeoutError } from "../http-executor.js";
import { handleResponse } from "../response-handler.js";

describe("executeHttpRequest", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("makes a successful GET request", async () => {
    const mockResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      json: () => Promise.resolve({ id: 1, name: "test" }),
    };
    vi.spyOn(global, "fetch").mockResolvedValue(mockResponse as Response);

    const result = await executeHttpRequest(
      {
        url: "https://api.example.com/users",
        method: "GET",
        headers: {},
        timeoutMs: 5000,
      },
      { type: "none", secretRef: "" },
      () => undefined,
    );

    expect(result.status).toBe(200);
    expect(result.body).toEqual({ id: 1, name: "test" });
  });

  it("makes a POST request with body", async () => {
    const mockResponse = {
      ok: true,
      status: 201,
      headers: new Headers({ "content-type": "application/json" }),
      json: () => Promise.resolve({ id: 2 }),
    };
    vi.spyOn(global, "fetch").mockResolvedValue(mockResponse as Response);

    const result = await executeHttpRequest(
      {
        url: "https://api.example.com/users",
        method: "POST",
        headers: {},
        body: { name: "new user" },
        timeoutMs: 5000,
      },
      { type: "none", secretRef: "" },
      () => undefined,
    );

    expect(result.status).toBe(201);
    expect(result.body).toEqual({ id: 2 });

    const fetchCall = vi.mocked(global.fetch).mock.calls[0];
    expect(fetchCall[1]?.method).toBe("POST");
    expect(fetchCall[1]?.body).toBe('{"name":"new user"}');
  });

  it("applies Bearer auth header", async () => {
    const mockResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      json: () => Promise.resolve({}),
    };
    vi.spyOn(global, "fetch").mockResolvedValue(mockResponse as Response);

    await executeHttpRequest(
      {
        url: "https://api.example.com/users",
        method: "GET",
        headers: {},
        timeoutMs: 5000,
      },
      { type: "bearer", secretRef: "API_KEY" },
      (ref) => (ref === "API_KEY" ? "test-token-123" : undefined),
    );

    const fetchCall = vi.mocked(global.fetch).mock.calls[0];
    const headers = fetchCall[1]?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer test-token-123");
  });

  it("applies API-Key auth header", async () => {
    const mockResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      json: () => Promise.resolve({}),
    };
    vi.spyOn(global, "fetch").mockResolvedValue(mockResponse as Response);

    await executeHttpRequest(
      {
        url: "https://api.example.com/users",
        method: "GET",
        headers: {},
        timeoutMs: 5000,
      },
      { type: "api-key", secretRef: "API_KEY" },
      (ref) => (ref === "API_KEY" ? "key-123" : undefined),
    );

    const fetchCall = vi.mocked(global.fetch).mock.calls[0];
    const headers = fetchCall[1]?.headers as Record<string, string>;
    expect(headers["X-API-Key"]).toBe("key-123");
  });

  it("throws HttpTimeoutError on timeout", async () => {
    vi.spyOn(global, "fetch").mockImplementation(() => {
      return new Promise((_, reject) => {
        setTimeout(() => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        }, 100);
      });
    });

    const promise = executeHttpRequest(
      {
        url: "https://api.example.com/slow",
        method: "GET",
        headers: {},
        timeoutMs: 50,
      },
      { type: "none", secretRef: "" },
      () => undefined,
    );

    vi.advanceTimersByTime(100);

    await expect(promise).rejects.toThrow(HttpTimeoutError);
  });

  it("throws HttpExecutorError on network failure", async () => {
    vi.spyOn(global, "fetch").mockRejectedValue(new Error("Network error"));

    await expect(
      executeHttpRequest(
        {
          url: "https://api.example.com/users",
          method: "GET",
          headers: {},
          timeoutMs: 5000,
        },
        { type: "none", secretRef: "" },
        () => undefined,
      ),
    ).rejects.toThrow(HttpExecutorError);
  });

  it("handles non-JSON responses", async () => {
    const mockResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "text/plain" }),
      text: () => Promise.resolve("plain text response"),
    };
    vi.spyOn(global, "fetch").mockResolvedValue(mockResponse as Response);

    const result = await executeHttpRequest(
      {
        url: "https://api.example.com/text",
        method: "GET",
        headers: {},
        timeoutMs: 5000,
      },
      { type: "none", secretRef: "" },
      () => undefined,
    );

    expect(result.body).toBe("plain text response");
  });

  it("passes query parameters", async () => {
    const mockResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      json: () => Promise.resolve([]),
    };
    vi.spyOn(global, "fetch").mockResolvedValue(mockResponse as Response);

    await executeHttpRequest(
      {
        url: "https://api.example.com/users",
        method: "GET",
        headers: {},
        queryParams: { limit: "10", offset: "20" },
        timeoutMs: 5000,
      },
      { type: "none", secretRef: "" },
      () => undefined,
    );

    const fetchCall = vi.mocked(global.fetch).mock.calls[0];
    const url = fetchCall[0] as string;
    expect(url).toContain("limit=10");
    expect(url).toContain("offset=20");
  });

  it("does not override a caller-supplied Content-Type", async () => {
    const mockResponse = {
      ok: true,
      status: 200,
      headers: new Headers({ "content-type": "application/json" }),
      json: () => Promise.resolve({}),
    };
    vi.spyOn(global, "fetch").mockResolvedValue(mockResponse as Response);

    await executeHttpRequest(
      {
        url: "https://api.example.com/upload",
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: { name: "x" },
        timeoutMs: 5000,
      },
      { type: "none", secretRef: "" },
      () => undefined,
    );

    const fetchCall = vi.mocked(global.fetch).mock.calls[0];
    const headers = fetchCall[1]?.headers as Record<string, string>;
    expect(headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(headers["Content-Type"]).toBeUndefined();
  });

  it("does not add Content-Type when the request has no body", async () => {
    const mockResponse = {
      ok: true,
      status: 204,
      headers: new Headers(),
      text: () => Promise.resolve(""),
    };
    vi.spyOn(global, "fetch").mockResolvedValue(mockResponse as Response);

    await executeHttpRequest(
      {
        url: "https://api.example.com/users/1",
        method: "DELETE",
        headers: { Accept: "application/json" },
        timeoutMs: 5000,
      },
      { type: "none", secretRef: "" },
      () => undefined,
    );

    const fetchCall = vi.mocked(global.fetch).mock.calls[0];
    const headers = fetchCall[1]?.headers as Record<string, string>;
    expect(Object.keys(headers).map((key) => key.toLowerCase())).not.toContain("content-type");
  });

  it("redacts credentials in the query string of error messages", async () => {
    vi.spyOn(global, "fetch").mockRejectedValue(new Error("boom"));

    await expect(
      executeHttpRequest(
        {
          url: "https://api.example.com/x?access_token=supersecret&page=2",
          method: "GET",
          headers: {},
          timeoutMs: 5000,
        },
        { type: "none", secretRef: "" },
        () => undefined,
      ),
    ).rejects.toThrow(/access_token=\*\*\*&page=2/);

    await expect(
      executeHttpRequest(
        {
          url: "https://api.example.com/x?access_token=supersecret",
          method: "GET",
          headers: {},
          timeoutMs: 5000,
        },
        { type: "none", secretRef: "" },
        () => undefined,
      ),
    ).rejects.not.toThrow(/supersecret/);
  });
});

describe("handleResponse", () => {
  it("returns error for non-2xx status", () => {
    const result = handleResponse(
      { status: 404, body: { error: "not found" } },
      { maxOutputBytes: 1024 },
    );

    expect(result.type).toBe("text");
    expect("isError" in result && result.isError).toBe(true);
    expect(result.text).toContain("404");
  });

  it("returns formatted JSON for 2xx status", () => {
    const result = handleResponse(
      { status: 200, body: { id: 1, name: "test" } },
      { maxOutputBytes: 1024 },
    );

    expect(result.type).toBe("text");
    expect("isError" in result).toBe(false);
    expect(JSON.parse(result.text)).toEqual({ id: 1, name: "test" });
  });

  it("applies responseSelector", () => {
    const result = handleResponse(
      { status: 200, body: { data: { users: [{ id: 1 }] }, meta: {} } },
      {
        maxOutputBytes: 1024,
        responseSelector: "data.users",
      },
    );

    expect(JSON.parse(result.text)).toEqual([{ id: 1 }]);
  });

  it("applies redactPaths", () => {
    const result = handleResponse(
      { status: 200, body: { id: 1, password: "secret123", name: "test" } },
      {
        maxOutputBytes: 1024,
        redactPaths: ["password"],
      },
    );

    const parsed = JSON.parse(result.text);
    expect(parsed.password).toBe("[REDACTED]");
    expect(parsed.name).toBe("test");
  });

  it("truncates large responses", () => {
    const largeBody = { data: "x".repeat(2000) };
    const result = handleResponse({ status: 200, body: largeBody }, { maxOutputBytes: 100 });

    const parsed = JSON.parse(result.text);
    expect(parsed._truncated).toBe(true);
    expect(parsed._content.length).toBeLessThanOrEqual(100);
  });
});
