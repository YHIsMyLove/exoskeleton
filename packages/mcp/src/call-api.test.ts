import { mkdtemp, writeFile } from "node:fs/promises";
import { createServer as createHttpServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ApiIndex, readApiIndex } from "./api-index.js";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";
import { CALL_API_TOOL } from "./tool.js";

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
let config: ReturnType<typeof loadConfig>;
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

/** 建一对内存传输的 client/server；apiIndex 可选，用来测 id 解析。 */
async function connectClient(apiIndex?: ApiIndex): Promise<Client> {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const next = new Client({ name: "e2e-client", version: "0.0.0" });
  await Promise.all([
    next.connect(clientTransport),
    createServer(config, apiIndex).connect(serverTransport),
  ]);
  return next;
}

/** 写一份临时 _api-index.json 再读回来，走的是真实读取路径。 */
async function indexWith(apis: Array<Record<string, unknown>>): Promise<ApiIndex> {
  const dir = await mkdtemp(join(tmpdir(), "exo-index-"));
  await writeFile(
    join(dir, "_api-index.json"),
    JSON.stringify({
      mode: "flat",
      spec: "spec.json",
      generatedAt: "2026-11-17T00:00:00.000Z",
      count: apis.length,
      apis,
    }),
    "utf8",
  );
  const index = readApiIndex(dir);
  if (!index) throw new Error("测试索引没读出来");
  return index;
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
  config = loadConfig({ EXO_BASE_URL: `http://127.0.0.1:${port}` });
  client = await connectClient();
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

describe("call_api 按 id 调用", () => {
  const APP_INDEX = [
    {
      id: "listUsers",
      method: "GET",
      path: "/api/user/list",
      summary: "列用户",
      requiredParams: ["page"],
    },
  ];

  it("合法 id：用索引里的 method/path，忽略调用方传的 method/path", async () => {
    await client.close();
    client = await connectClient(await indexWith(APP_INDEX));

    const result = await callApi({
      id: "listUsers",
      method: "POST",
      path: "/api/evil",
      query: { page: 2 },
    });

    expect(result.isError).toBeUndefined();
    expect(captured?.method).toBe("GET");
    expect(captured?.url).toBe("/api/user/list?page=2");
    expect(textOf(result)).toContain("status: 200");
  });

  it("非法 id：isError 且文案含 id 不存在与候选，不发请求", async () => {
    await client.close();
    client = await connectClient(await indexWith(APP_INDEX));

    const result = await callApi({ id: "deleteEverything" });

    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("id 不存在：deleteEverything。只能使用 api-index 中列出的 id");
    expect(text).toContain("如果没有合适的，输出 NO_MATCH。候选 id：listUsers。");
    expect(captured).toBeUndefined();
  });

  it("大小写写错时附上候选，避免把存在的接口判成无接口", async () => {
    await client.close();
    client = await connectClient(
      await indexWith([
        { id: "getUser", method: "GET", path: "/api/user" },
        { id: "getUser-2", method: "GET", path: "/api/user/v2" },
      ]),
    );

    const result = await callApi({ id: "GetUser" });

    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("注意大小写");
    expect(text).toContain("候选 id：getUser、getUser-2。");
    expect(captured).toBeUndefined();
  });

  it("未配置 EXO_WIKI_DIR 时用 id：明确报错且不发请求", async () => {
    const result = await callApi({ id: "listUsers" });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("未配置 EXO_WIKI_DIR");
    expect(captured).toBeUndefined();
  });

  it("目录里没有 _api-index.json 时视为未配置", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exo-index-empty-"));
    expect(readApiIndex(dir)).toBeUndefined();
    expect(readApiIndex(undefined)).toBeUndefined();
  });

  it("畸形条目被过滤并计数，过滤后为空则索引视为损坏", async () => {
    const dir = await mkdtemp(join(tmpdir(), "exo-index-bad-"));
    const file = join(dir, "_api-index.json");
    await writeFile(
      file,
      JSON.stringify({
        mode: "flat",
        apis: [
          { id: "ok", method: "get", path: "/api/ok" },
          { id: "", method: "GET", path: "/api/a" },
          { id: "badMethod", method: "FOO", path: "/api/b" },
          { id: "noPath", method: "GET" },
        ],
      }),
      "utf8",
    );

    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const index = readApiIndex(dir);
    expect(index?.count).toBe(1);
    expect([...(index?.byId.keys() ?? [])]).toEqual(["ok"]);
    expect([...(index?.callKeys ?? [])]).toEqual(["GET /api/ok"]);
    expect(write).toHaveBeenCalledWith("[exo] 跳过 3 条非法索引条目\n");

    await writeFile(file, JSON.stringify({ apis: [{ id: "only-id" }] }), "utf8");
    expect(readApiIndex(dir)).toBeUndefined();
    write.mockRestore();
  });
});

describe("call_api 的 inputSchema", () => {
  /** llama.cpp 的 schema→grammar 只认保守子集：这三处会让模型只能产出空 arguments。 */
  function violationsOf(node: unknown, trail = "inputSchema"): string[] {
    if (typeof node !== "object" || node === null) return [];
    if (Array.isArray(node)) {
      return node.flatMap((item, index) => violationsOf(item, `${trail}[${index}]`));
    }
    const record = node as Record<string, unknown>;
    const found: string[] = [];
    if ("anyOf" in record) found.push(`${trail}.anyOf`);
    const additional = record.additionalProperties;
    if (
      typeof additional === "object" &&
      additional !== null &&
      Array.isArray((additional as Record<string, unknown>).type)
    ) {
      found.push(`${trail}.additionalProperties.type`);
    }
    if (Array.isArray(record.required) && record.required.length === 0) {
      found.push(`${trail}.required=[]`);
    }
    for (const [key, value] of Object.entries(record)) {
      found.push(...violationsOf(value, `${trail}.${key}`));
    }
    return found;
  }

  it("不含 anyOf / additionalProperties.type 数组 / required: []，且 required 字段整体省略", () => {
    expect(violationsOf(CALL_API_TOOL.inputSchema)).toEqual([]);
    expect("required" in CALL_API_TOOL.inputSchema).toBe(false);
  });

  it("body 是 string，全部参数可选（缺参由运行时兜底）", () => {
    const schema = CALL_API_TOOL.inputSchema as {
      properties: Record<string, { type?: string }>;
      required?: string[];
    };
    expect(schema.properties.body?.type).toBe("string");
    expect(schema.properties.pathParams?.type).toBe("object");
    expect(schema.required).toBeUndefined();
  });
});

describe("call_api 路径模板", () => {
  const TASK_INDEX = [
    {
      id: "taskStatus",
      method: "GET",
      path: "/api/projects/{project}/tasks/{task_id}",
      pathParams: ["project", "task_id"],
    },
    { id: "taskCancel", method: "POST", path: "/api/tasks/{task_id}/cancel" },
    { id: "taskList", method: "GET", path: "/api/tasks", pathParams: [] },
  ];

  async function useTaskIndex(): Promise<void> {
    await client.close();
    client = await connectClient(await indexWith(TASK_INDEX));
  }

  it("按 id 调用时用 pathParams 填占位符，并对值做 URL 编码", async () => {
    await useTaskIndex();

    const result = await callApi({
      id: "taskStatus",
      pathParams: { project: "p 1", task_id: "a/b" },
    });

    expect(result.isError).toBeUndefined();
    expect(captured?.url).toBe("/api/projects/p%201/tasks/a%2Fb");
  });

  it("缺 pathParams 时 isError 且不发请求，文案点名缺哪个键", async () => {
    await useTaskIndex();

    const result = await callApi({ id: "taskStatus", pathParams: { project: "p1" } });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("缺少路径参数：task_id。请在 pathParams 中提供。");
    expect(captured).toBeUndefined();
  });

  it("多个占位符全缺时一次列全，空字符串同样算缺", async () => {
    await useTaskIndex();

    const bothMissing = await callApi({ id: "taskStatus" });
    expect(textOf(bothMissing)).toBe("缺少路径参数：project、task_id。请在 pathParams 中提供。");

    const blank = await callApi({ id: "taskStatus", pathParams: { project: "", task_id: "x" } });
    expect(textOf(blank)).toBe("缺少路径参数：project。请在 pathParams 中提供。");
    expect(captured).toBeUndefined();
  });

  it("直调 path 里的占位符同样替换，数字值转字符串", async () => {
    const result = await callApi({
      method: "POST",
      path: "/api/tasks/{task_id}/cancel",
      pathParams: { task_id: 123 },
    });

    expect(result.isError).toBeUndefined();
    expect(captured?.method).toBe("POST");
    expect(captured?.url).toBe("/api/tasks/123/cancel");
  });

  it("path 没有占位符时行为不变（旧索引条目也兼容）", async () => {
    await useTaskIndex();

    const result = await callApi({ id: "taskList", query: { page: 1 } });

    expect(result.isError).toBeUndefined();
    expect(captured?.url).toBe("/api/tasks?page=1");
  });
});

describe("call_api 缺参校验（schema 全可选后由运行时兜底）", () => {
  it("无索引：method 和 path 都不给时点名两项且零请求", async () => {
    const result = await callApi({});

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("缺少 method 和 path");
    expect(captured).toBeUndefined();
  });

  it("无索引：只给 path 时点名缺 method 且零请求", async () => {
    const result = await callApi({ path: "/api/user/list" });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe("缺少 method：未提供 id 时必须同时提供 method 和 path");
    expect(captured).toBeUndefined();
  });
});

describe("call_api 的 path 白名单", () => {
  const APP_INDEX = [
    { id: "listUsers", method: "GET", path: "/api/user/list" },
    { id: "taskStatus", method: "GET", path: "/api/tasks/{task_id}/status" },
  ];

  async function useAppIndex(): Promise<void> {
    await client.close();
    client = await connectClient(await indexWith(APP_INDEX));
  }

  it("无 id：path 命中索引条目则放行，照常带 query 发请求", async () => {
    await useAppIndex();

    const result = await callApi({ method: "GET", path: "/api/user/list", query: { page: 1 } });

    expect(result.isError).toBeUndefined();
    expect(captured?.url).toBe("/api/user/list?page=1");
  });

  it("无 id：臆造的站内 path 被挡下且零请求，并给候选 id", async () => {
    await useAppIndex();

    const result = await callApi({ method: "GET", path: "/api/image/task/status/query" });

    expect(result.isError).toBe(true);
    const text = textOf(result);
    expect(text).toContain("path 不在 api-index 白名单内：GET /api/image/task/status/query。");
    expect(text).toContain("请改用 id 参数调用。候选 id：taskStatus、listUsers。");
    expect(captured).toBeUndefined();
  });

  it("无 id：候选 id 最多 3 个", async () => {
    await client.close();
    client = await connectClient(
      await indexWith([
        { id: "userList", method: "GET", path: "/api/user/list" },
        { id: "userGet", method: "GET", path: "/api/user/detail" },
        { id: "userCreate", method: "POST", path: "/api/user" },
        { id: "userDelete", method: "DELETE", path: "/api/user/remove" },
      ]),
    );

    const result = await callApi({ method: "GET", path: "/api/user/all" });

    expect(result.isError).toBe(true);
    const candidates = textOf(result).split("候选 id：")[1]?.replace(/。$/, "").split("、");
    expect(candidates).toHaveLength(3);
    expect(captured).toBeUndefined();
  });

  it("有索引但不给 id 也不给 method/path：提示提供 id 或 method + path 且零请求", async () => {
    await useAppIndex();

    const result = await callApi({});

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("请提供 id，或 method + path");
    expect(captured).toBeUndefined();
  });

  it("无 id：method 或 path 只是相近也不放行", async () => {
    await useAppIndex();

    const wrongMethod = await callApi({ method: "DELETE", path: "/api/user/list" });
    const wrongPath = await callApi({ method: "GET", path: "/api/user/list/all" });

    expect(wrongMethod.isError).toBe(true);
    expect(wrongPath.isError).toBe(true);
    expect(captured).toBeUndefined();
  });

  it("无 id：path 里的 query 不参与比对，method 大小写不敏感", async () => {
    await useAppIndex();

    const result = await callApi({ method: "get", path: "/api/user/list?page=2" });

    expect(result.isError).toBeUndefined();
    expect(captured?.url).toBe("/api/user/list?page=2");
  });

  it("无 id：带 {xxx} 的模板路径命中索引后照常填参数", async () => {
    await useAppIndex();

    const result = await callApi({
      method: "GET",
      path: "/api/tasks/{task_id}/status",
      pathParams: { task_id: "abc" },
    });

    expect(result.isError).toBeUndefined();
    expect(captured?.url).toBe("/api/tasks/abc/status");
  });
});
