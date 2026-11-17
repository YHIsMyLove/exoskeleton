import SwaggerParser from "@apidevtools/swagger-parser";
import type { OpenAPI } from "openapi-types";

export interface OpenApiOperation {
  operationId: string;
  method: string;
  path: string;
  summary?: string;
  description?: string;
  parameters: Array<{
    name: string;
    in: "query" | "path" | "header" | "cookie";
    required?: boolean;
    schema: unknown;
  }>;
  requestBody?: {
    required?: boolean;
    content: Record<string, { schema: unknown }>;
  };
  security?: Array<Record<string, string[]>>;
  tags?: string[];
  responses: Record<string, unknown>;
}

export interface OpenApiParseResult {
  title?: string;
  version?: string;
  baseUrl: string;
  /** Base URL derived from the document itself (servers[0].url / host+basePath). */
  serverUrl?: string;
  operations: OpenApiOperation[];
  securitySchemes?: Record<string, unknown>;
}

/**
 * Extract a concrete server URL from an OpenAPI document:
 * - 3.x: `servers[0].url`, substituting `{var}` placeholders with their default values.
 * - 2.0: `schemes[0]://host` + `basePath`.
 * Returns undefined when the document carries no server information.
 */
export function deriveServerUrl(doc: Record<string, unknown>): string | undefined {
  const servers = doc.servers as
    | Array<{ url?: string; variables?: Record<string, { default?: string }> }>
    | undefined;
  if (Array.isArray(servers) && servers.length > 0) {
    const raw = servers[0]?.url;
    if (typeof raw !== "string" || raw.length === 0) return undefined;
    const variables = servers[0]?.variables ?? {};
    return raw.replace(/\{([^}]+)\}/g, (_, name: string) => {
      const def = variables[name]?.default;
      return typeof def === "string" ? def : "";
    });
  }
  // Swagger 2.0 fallback: schemes + host + basePath
  const host = doc.host as string | undefined;
  if (typeof host === "string" && host.length > 0) {
    const schemes = doc.schemes as string[] | undefined;
    const scheme = Array.isArray(schemes) && schemes.length > 0 ? schemes[0] : "https";
    const basePath = doc.basePath as string | undefined;
    return `${scheme}://${host}${basePath && basePath !== "/" ? basePath : ""}`;
  }
  return undefined;
}

export async function parseOpenApiSpec(
  spec: unknown,
  baseUrl: string,
): Promise<OpenApiParseResult> {
  // Dereference resolves all $ref pointers (including external references) and
  // validates the document against the OpenAPI specification.
  // NOTE: SwaggerParser.dereference mutates the input document in place. Circular
  // $ref chains (e.g. self-referencing tree schemas) leave cyclic object graphs
  // behind, which crash JSON.stringify when the caller persists the spec. Clone
  // first so the caller's document stays untouched and JSON-safe.
  const resolved = await SwaggerParser.dereference(structuredClone(spec) as OpenAPI.Document);
  const doc = resolved as unknown as Record<string, unknown>;

  const info = doc.info as Record<string, unknown> | undefined;
  const paths = doc.paths as Record<string, Record<string, unknown>> | undefined;

  const operations: OpenApiOperation[] = [];

  if (paths) {
    for (const [path, methods] of Object.entries(paths)) {
      for (const [method, operation] of Object.entries(methods)) {
        if (!["get", "post", "put", "patch", "delete"].includes(method)) continue;

        const op = operation as Record<string, unknown>;
        operations.push({
          operationId:
            (op.operationId as string) ?? `${method}_${path.replace(/[^a-zA-Z0-9]/g, "_")}`,
          method: method.toUpperCase(),
          path,
          summary: op.summary as string | undefined,
          description: op.description as string | undefined,
          parameters: (op.parameters as OpenApiOperation["parameters"]) ?? [],
          requestBody: op.requestBody as OpenApiOperation["requestBody"] | undefined,
          security: op.security as OpenApiOperation["security"] | undefined,
          tags: op.tags as string[] | undefined,
          responses: (op.responses as Record<string, unknown>) ?? {},
        });
      }
    }
  }

  const securitySchemes = (doc.components as Record<string, unknown> | undefined)
    ?.securitySchemes as Record<string, unknown> | undefined;

  return {
    title: (info?.title as string) ?? "Untitled API",
    version: (info?.version as string) ?? "0.0.0",
    baseUrl,
    serverUrl: deriveServerUrl(doc),
    operations,
    securitySchemes,
  };
}

export function findOperationById(
  result: OpenApiParseResult,
  operationId: string,
): OpenApiOperation | undefined {
  return result.operations.find((op) => op.operationId === operationId);
}

export function filterOperationsByTag(result: OpenApiParseResult, tag: string): OpenApiOperation[] {
  return result.operations.filter((op) => op.tags?.includes(tag));
}
