/**
 * 工具/文档视图：同一份 RegistryEntry 的纯投影。
 * 这里不读文件、不持清单；参数与 required 全部来自 toJsonSchema，
 * 保证 OpenAI tools / MCP tools / OpenAPI 三处永远一致。
 */
import type { RegistryEntry } from "./registry.js";

export interface JsonSchemaProperty {
  type: "string" | "number" | "boolean";
  description?: string;
  enum?: string[];
}

export interface JsonObjectSchema {
  type: "object";
  properties: Record<string, JsonSchemaProperty>;
  required: string[];
  additionalProperties: false;
}

export interface OpenAiTool {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: JsonObjectSchema;
  };
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: JsonObjectSchema;
}

export interface OpenApiOperation {
  operationId: string;
  summary: string;
  description: string;
  requestBody: {
    required: true;
    content: { "application/json": { schema: JsonObjectSchema } };
  };
}

/** 参数 → JSON Schema；required 只认显式 true，与 catalog 的「(必填)」口径一致。 */
export function toJsonSchema(entry: RegistryEntry): JsonObjectSchema {
  const properties: Record<string, JsonSchemaProperty> = {};
  const required: string[] = [];
  for (const param of entry.params) {
    properties[param.name] = {
      type: param.type,
      ...(param.description === undefined ? {} : { description: param.description }),
      ...(param.enum === undefined ? {} : { enum: param.enum }),
    };
    if (param.required === true) required.push(param.name);
  }
  return { type: "object", properties, required, additionalProperties: false };
}

function descriptionOf(entry: RegistryEntry): string {
  const when = entry.whenToUse.trim();
  return when === "" ? entry.description : `${entry.description} 适用：${when}`;
}

export function toOpenAiTool(entry: RegistryEntry): OpenAiTool {
  return {
    type: "function",
    function: {
      name: entry.key,
      description: descriptionOf(entry),
      parameters: toJsonSchema(entry),
    },
  };
}

export function toMcpTool(entry: RegistryEntry): McpTool {
  return {
    name: entry.key,
    description: descriptionOf(entry),
    inputSchema: toJsonSchema(entry),
  };
}

export function toOpenApiOperation(entry: RegistryEntry): OpenApiOperation {
  return {
    operationId: entry.key,
    summary: entry.name,
    description: descriptionOf(entry),
    requestBody: {
      required: true,
      content: { "application/json": { schema: toJsonSchema(entry) } },
    },
  };
}
