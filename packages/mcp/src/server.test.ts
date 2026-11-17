import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";

describe("tools/list", () => {
  it("只暴露 1 个 call_api，6 个参数，id 与 method+path 二选一", async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.0.0" });
    const config = loadConfig({ EXO_BASE_URL: "http://127.0.0.1:1" });

    await Promise.all([
      client.connect(clientTransport),
      createServer(config).connect(serverTransport),
    ]);

    const { tools } = await client.listTools();
    expect(tools).toHaveLength(1);

    const tool = tools[0];
    expect(tool.name).toBe("call_api");
    expect(Object.keys(tool.inputSchema.properties ?? {})).toEqual([
      "id",
      "method",
      "path",
      "query",
      "body",
      "headers",
    ]);
    expect(tool.inputSchema.required).toEqual([]);
    expect(tool.inputSchema.anyOf).toEqual([
      { required: ["id"] },
      { required: ["method", "path"] },
    ]);
    expect(tool.inputSchema.properties?.method).toMatchObject({
      type: "string",
      enum: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    });

    await client.close();
  });
});
