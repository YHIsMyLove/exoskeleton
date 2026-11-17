import { describe, expect, it } from "vitest";
import { handleResponse } from "./response-handler.js";

describe("handleResponse", () => {
  it("returns error for non-2xx status", () => {
    const response = { status: 404, body: { error: "Not found" } };
    const result = handleResponse(response, { maxOutputBytes: 1024 });

    expect(result.type).toBe("text");
    expect(result).toHaveProperty("isError", true);
    expect((result as any).text).toContain("404");
    expect((result as any).text).toContain("Not found");
  });

  it("returns error for 500 status", () => {
    const response = { status: 500, body: "Internal server error" };
    const result = handleResponse(response, { maxOutputBytes: 1024 });

    expect(result.type).toBe("text");
    expect(result).toHaveProperty("isError", true);
    expect((result as any).text).toContain("500");
    expect((result as any).text).toContain("Internal server error");
  });

  it("returns success for 2xx status", () => {
    const response = { status: 200, body: { data: "success" } };
    const result = handleResponse(response, { maxOutputBytes: 1024 });

    expect(result.type).toBe("text");
    expect(result).not.toHaveProperty("isError");
    expect(JSON.parse((result as any).text)).toEqual({ data: "success" });
  });

  it("uses responseSelector to extract nested data", () => {
    const response = {
      status: 200,
      body: {
        data: {
          users: [
            { id: 1, name: "Alice" },
            { id: 2, name: "Bob" },
          ],
        },
      },
    };
    const result = handleResponse(response, {
      maxOutputBytes: 1024,
      responseSelector: "data.users",
    });

    expect(result.type).toBe("text");
    const parsed = JSON.parse((result as any).text);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].name).toBe("Alice");
  });

  it("redacts specified paths", () => {
    const response = {
      status: 200,
      body: {
        user: {
          id: 1,
          name: "Alice",
          password: "secret123",
          email: "alice@example.com",
        },
      },
    };
    const result = handleResponse(response, {
      maxOutputBytes: 1024,
      redactPaths: ["password", "email"],
    });

    expect(result.type).toBe("text");
    const parsed = JSON.parse((result as any).text);
    expect(parsed.user.password).toBe("[REDACTED]");
    expect(parsed.user.email).toBe("[REDACTED]");
    expect(parsed.user.name).toBe("Alice");
  });

  it("redacts nested objects", () => {
    const response = {
      status: 200,
      body: {
        user: {
          profile: {
            name: "Alice",
            secret: "hidden",
          },
        },
      },
    };
    const result = handleResponse(response, {
      maxOutputBytes: 1024,
      redactPaths: ["secret"],
    });

    expect(result.type).toBe("text");
    const parsed = JSON.parse((result as any).text);
    expect(parsed.user.profile.secret).toBe("[REDACTED]");
    expect(parsed.user.profile.name).toBe("Alice");
  });

  it("truncates large responses", () => {
    const largeBody = { data: "x".repeat(2000) };
    const response = { status: 200, body: largeBody };
    const result = handleResponse(response, { maxOutputBytes: 100 });

    expect(result.type).toBe("text");
    const parsed = JSON.parse((result as any).text);
    expect(parsed._truncated).toBe(true);
    expect(parsed._originalSize).toBeGreaterThan(100);
  });

  it("truncates without splitting multi-byte characters", () => {
    const largeBody = { data: "界".repeat(500) };
    const response = { status: 200, body: largeBody };
    const result = handleResponse(response, { maxOutputBytes: 100 });

    const parsed = JSON.parse((result as any).text);
    expect(parsed._truncated).toBe(true);

    const bytes = new TextEncoder().encode(parsed._content as string);
    expect(bytes.length).toBeLessThanOrEqual(100);

    // The truncated content must decode cleanly (no partial multi-byte char)
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    expect(decoded).not.toContain("\uFFFD");
  });

  it("truncates without splitting surrogate pairs", () => {
    const largeBody = { data: "😀".repeat(500) };
    const response = { status: 200, body: largeBody };
    const result = handleResponse(response, { maxOutputBytes: 100 });

    const parsed = JSON.parse((result as any).text);
    expect(parsed._truncated).toBe(true);

    const bytes = new TextEncoder().encode(parsed._content as string);
    expect(bytes.length).toBeLessThanOrEqual(100);
    const decoded = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    expect(decoded).not.toContain("\uFFFD");
  });

  it("does not truncate small responses", () => {
    const smallBody = { data: "small" };
    const response = { status: 200, body: smallBody };
    const result = handleResponse(response, { maxOutputBytes: 1024 });

    expect(result.type).toBe("text");
    const parsed = JSON.parse((result as any).text);
    expect(parsed).toEqual({ data: "small" });
    expect(parsed._truncated).toBeUndefined();
  });

  it("handles string body", () => {
    const response = { status: 200, body: "plain text" };
    const result = handleResponse(response, { maxOutputBytes: 1024 });

    expect(result.type).toBe("text");
    expect((result as any).text).toBe("plain text");
  });

  it("handles null body", () => {
    const response = { status: 200, body: null };
    const result = handleResponse(response, { maxOutputBytes: 1024 });

    expect(result.type).toBe("text");
    expect((result as any).text).toBe("null");
  });

  it("handles undefined body", () => {
    const response = { status: 200, body: undefined };
    const result = handleResponse(response, { maxOutputBytes: 1024 });

    expect(result.type).toBe("text");
    expect((result as any).text).toBe("undefined");
  });

  it("applies responseSelector before redaction", () => {
    const response = {
      status: 200,
      body: {
        data: {
          user: {
            name: "Alice",
            password: "secret",
          },
        },
      },
    };
    const result = handleResponse(response, {
      maxOutputBytes: 1024,
      responseSelector: "data",
      redactPaths: ["password"],
    });

    expect(result.type).toBe("text");
    const parsed = JSON.parse((result as any).text);
    expect(parsed.user.password).toBe("[REDACTED]");
    expect(parsed.user.name).toBe("Alice");
  });

  it("redacts secrets in non-2xx bodies (P0)", () => {
    const result = handleResponse(
      { status: 401, body: { message: "token expired", token: "s3cr3t-token" } },
      { maxOutputBytes: 1024, redactPaths: ["token"] },
    );

    expect("isError" in result && result.isError).toBe(true);
    expect(result.text).toContain("401");
    expect(result.text).toContain("[REDACTED]");
    expect(result.text).not.toContain("s3cr3t-token");
  });

  it("truncates non-2xx bodies to maxOutputBytes (P0)", () => {
    const result = handleResponse(
      { status: 500, body: { data: "x".repeat(2000) } },
      { maxOutputBytes: 100 },
    );

    expect("isError" in result && result.isError).toBe(true);
    expect(result.text).toContain("_truncated");
    expect(result.text).not.toContain("x".repeat(500));
  });

  it("redacts sensitive response headers", () => {
    const result = handleResponse(
      {
        status: 200,
        body: { ok: true },
        headers: { "set-cookie": "sid=abc123", "x-trace": "trace-1" },
      },
      { maxOutputBytes: 1024 },
    );

    expect(result.text).toContain("set-cookie: [REDACTED]");
    expect(result.text).toContain("x-trace: trace-1");
    expect(result.text).not.toContain("sid=abc123");
  });

  it("redacts headers on the error branch too", () => {
    const result = handleResponse(
      {
        status: 403,
        body: { message: "forbidden" },
        headers: { authorization: "Bearer leaked", "x-request-id": "r-9" },
      },
      { maxOutputBytes: 1024 },
    );

    expect(result.text).toContain("authorization: [REDACTED]");
    expect(result.text).toContain("x-request-id: r-9");
    expect(result.text).not.toContain("Bearer leaked");
  });

  it("redacts x-token / x-access-token / x-auth-token", () => {
    const result = handleResponse(
      {
        status: 200,
        body: { ok: true },
        headers: { "x-token": "LEAK-1", "x-access-token": "LEAK-2", "x-auth-token": "LEAK-3" },
      },
      { maxOutputBytes: 1024 },
    );

    expect(result.text).toContain("x-token: [REDACTED]");
    expect(result.text).toContain("x-access-token: [REDACTED]");
    expect(result.text).toContain("x-auth-token: [REDACTED]");
    expect(result.text).not.toContain("LEAK");
  });

  it("keeps the text unchanged when no headers are supplied", () => {
    const result = handleResponse({ status: 200, body: { id: 1 } }, { maxOutputBytes: 1024 });
    expect(result.text).not.toContain("headers:");
  });
});
