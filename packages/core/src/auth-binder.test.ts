import { describe, expect, it, vi } from "vitest";
import type { AuthConfig, HttpRequestConfig } from "./auth-binder.js";
import { applyAuth, InlineSecretError, resolveSecret } from "./auth-binder.js";

const mockRequest: HttpRequestConfig = {
  url: "https://api.example.com/data",
  method: "GET",
  headers: {
    "Content-Type": "application/json",
  },
  timeoutMs: 5000,
};

describe("applyAuth", () => {
  it("adds Bearer token for bearer auth type", () => {
    const auth: AuthConfig = { type: "bearer", secretRef: "MY_TOKEN" };
    const tokenResolver = (ref: string) => (ref === "MY_TOKEN" ? "tok_123" : undefined);

    const result = applyAuth(mockRequest, auth, tokenResolver);

    expect(result.headers.Authorization).toBe("Bearer tok_123");
  });

  it("adds API key header for api-key auth type", () => {
    const auth: AuthConfig = { type: "api-key", secretRef: "MY_API_KEY" };
    const tokenResolver = (ref: string) => (ref === "MY_API_KEY" ? "key_456" : undefined);

    const result = applyAuth(mockRequest, auth, tokenResolver);

    expect(result.headers["X-API-Key"]).toBe("key_456");
  });

  it("adds Bearer token for oauth2 auth type", () => {
    const auth: AuthConfig = { type: "oauth2", secretRef: "OAUTH_TOKEN" };
    const tokenResolver = (ref: string) => (ref === "OAUTH_TOKEN" ? "oauth_789" : undefined);

    const result = applyAuth(mockRequest, auth, tokenResolver);

    expect(result.headers.Authorization).toBe("Bearer oauth_789");
  });

  it("does not modify headers for none auth type", () => {
    const auth: AuthConfig = { type: "none", secretRef: "" };
    const tokenResolver = () => undefined;

    const result = applyAuth(mockRequest, auth, tokenResolver);

    expect(result.headers).toEqual(mockRequest.headers);
  });

  it("returns original request when token not found", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const auth: AuthConfig = { type: "bearer", secretRef: "MISSING_TOKEN" };
    const tokenResolver = () => undefined;

    const result = applyAuth(mockRequest, auth, tokenResolver);

    expect(result).toBe(mockRequest);
    // 拼错 secretRef 时不能静默裸调用：只报警不打值，也不抛
    expect(spy).toHaveBeenCalledWith("[auth] secretRef not found: MISSING_TOKEN");
    spy.mockRestore();
  });

  it("does not warn when auth type is none", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    applyAuth(mockRequest, { type: "none", secretRef: "ANY" }, () => undefined);

    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("preserves other request properties", () => {
    const auth: AuthConfig = { type: "bearer", secretRef: "MY_TOKEN" };
    const tokenResolver = () => "tok_123";

    const result = applyAuth(mockRequest, auth, tokenResolver);

    expect(result.url).toBe(mockRequest.url);
    expect(result.method).toBe(mockRequest.method);
    expect(result.timeoutMs).toBe(mockRequest.timeoutMs);
  });

  it("injects token into configured query parameters", () => {
    const auth: AuthConfig = {
      type: "bearer",
      secretRef: "MY_TOKEN",
      tokenQueryParams: ["access_token"],
    };
    const tokenResolver = (ref: string) => (ref === "MY_TOKEN" ? "tok_123" : undefined);

    const result = applyAuth(mockRequest, auth, tokenResolver);

    expect(result.queryParams?.access_token).toBe("tok_123");
  });

  it("does not inject query params for api-key auth type", () => {
    const auth: AuthConfig = {
      type: "api-key",
      secretRef: "MY_API_KEY",
      tokenQueryParams: ["access_token"],
    };
    const tokenResolver = (ref: string) => (ref === "MY_API_KEY" ? "key_456" : undefined);

    const result = applyAuth(mockRequest, auth, tokenResolver);

    expect(result.queryParams?.access_token).toBeUndefined();
  });

  it("does not mutate original request headers", () => {
    const auth: AuthConfig = { type: "bearer", secretRef: "MY_TOKEN" };
    const tokenResolver = () => "tok_123";
    const originalHeaders = { ...mockRequest.headers };

    applyAuth(mockRequest, auth, tokenResolver);

    expect(mockRequest.headers).toEqual(originalHeaders);
  });
});

describe("resolveSecret", () => {
  it("returns value from env object", () => {
    const env = { MY_KEY: "value_from_env" };
    const result = resolveSecret(env, "MY_KEY");

    expect(result).toBe("value_from_env");
  });

  it("returns undefined for missing key in env", () => {
    const env = {};
    const result = resolveSecret(env, "MISSING_KEY");

    expect(result).toBeUndefined();
  });

  it("prefers env over process.env", () => {
    const env = { MY_KEY: "from_env" };
    process.env.MY_KEY = "from_process_env";

    const result = resolveSecret(env, "MY_KEY");

    expect(result).toBe("from_env");

    delete process.env.MY_KEY;
  });

  it("rejects a literal credential by default", () => {
    expect(() => resolveSecret({}, "sk-live-abc123")).toThrow(InlineSecretError);
    expect(() => resolveSecret({}, "eyJhbGciOiJIUzI1NiJ9.payload.sig")).toThrow(/allowLiteral/);
  });

  it("uses a literal credential only when allowLiteral is on", () => {
    expect(resolveSecret({}, "sk-live-abc123", { allowLiteral: true })).toBe("sk-live-abc123");
  });

  it("returns undefined for a plain missing name", () => {
    expect(resolveSecret({}, "MY_MISSING_KEY")).toBeUndefined();
  });
});
