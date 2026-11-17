import { describe, expect, it } from "vitest";
import { deriveServerUrl, parseOpenApiSpec } from "./openapi-parser.js";

describe("deriveServerUrl", () => {
  it("returns servers[0].url for OpenAPI 3.x documents", () => {
    expect(deriveServerUrl({ servers: [{ url: "https://api.example.com/v2" }] })).toBe(
      "https://api.example.com/v2",
    );
  });

  it("substitutes server variables with their default values", () => {
    const doc = {
      servers: [
        {
          url: "https://{env}.example.com/{version}",
          variables: { env: { default: "api" }, version: { default: "v1" } },
        },
      ],
    };
    expect(deriveServerUrl(doc)).toBe("https://api.example.com/v1");
  });

  it("returns undefined when no servers are declared", () => {
    expect(deriveServerUrl({ paths: {} })).toBeUndefined();
  });

  it("handles Swagger 2.0 host/schemes/basePath", () => {
    const doc = { host: "api.old.com", schemes: ["https"], basePath: "/v1" };
    expect(deriveServerUrl(doc)).toBe("https://api.old.com/v1");
  });

  it("defaults to https scheme in Swagger 2.0 when schemes are missing", () => {
    const doc = { host: "api.old.com" };
    expect(deriveServerUrl(doc)).toBe("https://api.old.com");
  });

  it("ignores non-http basePaths like '/ ' or empty", () => {
    expect(deriveServerUrl({ host: "api.old.com", basePath: "/" })).toBe("https://api.old.com");
  });

  it("drops variables without defaults (best-effort)", () => {
    const doc = {
      servers: [{ url: "https://{region}.example.com" }],
    };
    expect(deriveServerUrl(doc)).toBe("https://.example.com");
  });
});

describe("parseOpenApiSpec serverUrl passthrough", () => {
  it("exposes serverUrl derived from the document", async () => {
    const spec = {
      openapi: "3.0.0",
      info: { title: "T", version: "1.0.0" },
      servers: [{ url: "https://api.example.com" }],
      paths: {
        "/ping": {
          get: { operationId: "ping", responses: { "200": { description: "OK" } } },
        },
      },
    };
    const parsed = await parseOpenApiSpec(spec, "https://fallback.example.com");
    expect(parsed.serverUrl).toBe("https://api.example.com");
    expect(parsed.baseUrl).toBe("https://fallback.example.com");
  });

  it("keeps the caller's spec JSON-safe when the document has circular $refs", async () => {
    // Tree schema referencing itself: dereference creates a cyclic object graph
    // unless the parser clones the input before mutating it.
    const spec = {
      openapi: "3.0.0",
      info: { title: "Tree", version: "1.0.0" },
      paths: {
        "/tree": {
          get: {
            operationId: "getTree",
            responses: {
              "200": {
                description: "OK",
                content: {
                  "application/json": {
                    schema: { $ref: "#/components/schemas/TreeNode" },
                  },
                },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          TreeNode: {
            type: "object",
            properties: {
              value: { type: "string" },
              children: {
                type: "array",
                items: { $ref: "#/components/schemas/TreeNode" },
              },
            },
          },
        },
      },
    };
    const parsed = await parseOpenApiSpec(spec, "https://api.example.com");
    expect(parsed.operations).toHaveLength(1);
    // The caller's original document must remain acyclic (JSON.stringify safe).
    expect(() => JSON.stringify(spec)).not.toThrow();
  });
});
