/**
 * 真实链路冒烟：MCP client(std io) -> packages/mcp/dist/index.js -> 真实 HTTP -> mock API -> 回程。
 *
 * 运行：pnpm --filter @exoskeleton/bench exec tsx src/smoke.ts
 * 产物：apps/bench/results/smoke-<timestamp>/report.md
 *
 * 不含模型、不含 opencode；mock 与本脚本同进程，跑完即退出。
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { LEAK_SECRET, type MockApi, startMockApi } from "./mock-api.js";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_DIR = path.resolve(APP_DIR, "..", "..");
const MCP_ENTRY = path.join(REPO_DIR, "packages", "mcp", "dist", "index.js");

/** 假 token：只在本进程内使用，绝不写进报告 */
const FAKE_TOKEN = "smoke-token-not-a-real-secret";
const TIMEOUT_MS = 1500;
const SLOW_BUDGET_MS = 5000;

interface ToolText {
  isError: boolean;
  text: string;
}

interface CaseResult {
  id: string;
  title: string;
  input: string;
  expect: string;
  actual: string;
  pass: boolean;
  assertions: { label: string; pass: boolean; detail: string }[];
  raw: string;
}

const results: CaseResult[] = [];
const observations: string[] = [];

function toToolText(raw: unknown): ToolText {
  const value = raw as { content?: { type: string; text?: string }[]; isError?: unknown };
  const text = (value.content ?? [])
    .filter((item) => item.type === "text")
    .map((item) => item.text ?? "")
    .join("\n");
  return { isError: value.isError === true, text };
}

/** 成功返回形如 "status: 200\n<json>\n\nheaders:\n..."；错误返回形如 "HTTP 401: <json>\n\nheaders:..." */
function bodyOf(text: string): { status?: number; body: string; json?: unknown } {
  const headerSplit = text.split("\n\nheaders:");
  const head = headerSplit[0] ?? text;

  const success = /^status: (\d{3})\n([\s\S]*)$/.exec(head);
  if (success) {
    const body = success[2] ?? "";
    return { status: Number(success[1]), body, json: tryJson(body) };
  }

  const failure = /^HTTP (\d{3}): ([\s\S]*)$/.exec(head);
  if (failure) {
    const body = failure[2] ?? "";
    return { status: Number(failure[1]), body, json: tryJson(body) };
  }

  return { body: text };
}

function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function clip(text: string, max = 320): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function cell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

type ToolCaller = (args: Record<string, unknown>) => Promise<ToolText>;

function makeCaseRecorder(call: ToolCaller) {
  return async (spec: {
    id: string;
    title: string;
    input: string;
    expect: string;
    args: Record<string, unknown>;
    check: (ctx: { result: ToolText; parsed: ReturnType<typeof bodyOf>; ms: number }) => {
      label: string;
      pass: boolean;
      detail: string;
    }[];
    summarize: (ctx: { result: ToolText; parsed: ReturnType<typeof bodyOf>; ms: number }) => string;
  }): Promise<CaseResult> => {
    const started = performance.now();
    const result = await call(spec.args);
    const ms = Math.round(performance.now() - started);
    const parsed = bodyOf(result.text);

    const assertions = spec.check({ result, parsed, ms });
    const pass = assertions.every((item) => item.pass);

    console.log(`\n──────── ${spec.id} ${spec.title} ────────`);
    console.log(`输入: ${spec.input}`);
    console.log(`耗时: ${ms}ms  isError=${result.isError}`);
    console.log("返回原文:");
    console.log(result.text);

    const entry: CaseResult = {
      id: spec.id,
      title: spec.title,
      input: spec.input,
      expect: spec.expect,
      actual: spec.summarize({ result, parsed, ms }),
      pass,
      assertions,
      raw: result.text,
    };
    results.push(entry);
    return entry;
  };
}

async function main(): Promise<number> {
  const mock: MockApi = await startMockApi(18080);
  console.log(`mock API: ${mock.baseUrl}`);

  const childEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") childEnv[key] = value;
  }
  Object.assign(childEnv, {
    EXO_BASE_URL: mock.baseUrl,
    EXO_AUTH_TYPE: "bearer",
    EXO_AUTH_TOKEN: FAKE_TOKEN,
    EXO_TIMEOUT_MS: String(TIMEOUT_MS),
  });

  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [MCP_ENTRY],
    env: childEnv,
    stderr: "pipe",
  });

  let serverStderr = "";
  const stderrStream = transport.stderr;
  if (stderrStream) stderrStream.on("data", (chunk: Buffer) => (serverStderr += chunk.toString()));

  const client = new Client({ name: "exoskeleton-smoke", version: "0.0.0" });

  let exitCode = 0;
  try {
    await client.connect(transport);
    const call: ToolCaller = async (args) =>
      toToolText(await client.callTool({ name: "call_api", arguments: args }));
    const record = makeCaseRecorder(call);

    // ---- 0. 工具清单 ----
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    const listPass = names.length === 1 && names[0] === "call_api";
    console.log(`\n──────── L0 工具清单 ────────`);
    console.log(JSON.stringify(tools, null, 2));
    results.push({
      id: "L0",
      title: "工具清单只有 call_api",
      input: "MCP listTools()",
      expect: "工具名集合 = {call_api}（恰好 1 个）",
      actual: `工具数=${names.length}，names=${JSON.stringify(names)}`,
      pass: listPass,
      assertions: [
        { label: "只有 1 个工具", pass: names.length === 1, detail: `count=${names.length}` },
        { label: "名字是 call_api", pass: names[0] === "call_api", detail: `name=${names[0]}` },
      ],
      raw: JSON.stringify(tools, null, 2),
    });

    // ---- 1. GET 列表 + query ----
    const before1 = mock.records.length;
    await record({
      id: "C1",
      title: "GET /api/user/list 分页查询",
      input: '{"method":"GET","path":"/api/user/list","query":{"page":1,"size":10}}',
      expect: "非 isError；data.total=2、list 长度 2；mock 侧收到 page=1&size=10",
      args: { method: "GET", path: "/api/user/list", query: { page: 1, size: 10 } },
      check: ({ result, parsed }) => {
        const body = parsed.json as
          | { data?: { total?: number; list?: unknown[]; page?: string; size?: string } }
          | undefined;
        const hit = mock.records[before1];
        return [
          { label: "不是 isError", pass: !result.isError, detail: `isError=${result.isError}` },
          { label: "HTTP 200", pass: parsed.status === 200, detail: `status=${parsed.status}` },
          {
            label: "data.total = 2",
            pass: body?.data?.total === 2,
            detail: `total=${body?.data?.total}`,
          },
          {
            label: "data.list 长度 = 2",
            pass: Array.isArray(body?.data?.list) && body.data.list.length === 2,
            detail: `len=${Array.isArray(body?.data?.list) ? body.data.list.length : "n/a"}`,
          },
          {
            label: "mock 收到 page=1&size=10",
            pass: hit?.query.page === "1" && hit?.query.size === "10",
            detail: `mockQuery=${JSON.stringify(hit?.query ?? null)}`,
          },
        ];
      },
      summarize: ({ parsed }) => `status=${parsed.status} body=${clip(parsed.body, 200)}`,
    });

    // ---- 2. POST body 透传 ----
    const sentBody = {
      name: "张三",
      age: 30,
      tags: ["a", "b"],
      nested: { ok: true },
      中文键: "值",
    };
    const before2 = mock.records.length;
    await record({
      id: "C2",
      title: "POST /api/user/create body 透传",
      input: `{"method":"POST","path":"/api/user/create","body":${JSON.stringify(sentBody)}}`,
      expect: "非 isError；mock 回显 echo 与发送 body 深度相等；服务端收到的原文字段齐全",
      args: { method: "POST", path: "/api/user/create", body: sentBody },
      check: ({ result, parsed }) => {
        const body = parsed.json as { id?: number; echo?: unknown } | undefined;
        const hit = mock.records[before2];
        const mockParsed = tryJson(hit?.rawBody ?? "");
        return [
          { label: "不是 isError", pass: !result.isError, detail: `isError=${result.isError}` },
          { label: "id = 1001", pass: body?.id === 1001, detail: `id=${body?.id}` },
          {
            label: "回显 echo 与发送 body 一致",
            pass: deepEqual(body?.echo, sentBody),
            detail: `echo=${JSON.stringify(body?.echo)}`,
          },
          {
            label: "mock 收到相同 body",
            pass: deepEqual(mockParsed, sentBody),
            detail: `mockBody=${JSON.stringify(mockParsed)}`,
          },
          {
            label: "Content-Type: application/json",
            pass: (hit?.headers["content-type"] ?? "").toString().includes("application/json"),
            detail: `content-type=${String(hit?.headers["content-type"] ?? "")}`,
          },
        ];
      },
      summarize: ({ parsed }) => `status=${parsed.status} body=${clip(parsed.body, 200)}`,
    });

    // ---- 3. 鉴权头 ----
    const before3 = mock.records.length;
    await record({
      id: "C3",
      title: "GET /api/echo-auth 鉴权头透传",
      input: '{"method":"GET","path":"/api/echo-auth"}  (EXO_AUTH_TYPE=bearer)',
      expect: `mock 侧收到 Authorization = Bearer <token>`,
      args: { method: "GET", path: "/api/echo-auth" },
      check: ({ result, parsed }) => {
        const body = parsed.json as { data?: { authorization?: string | null } } | undefined;
        const hit = mock.records[before3];
        const mockAuth = String(hit?.headers.authorization ?? "");
        return [
          { label: "不是 isError", pass: !result.isError, detail: `isError=${result.isError}` },
          {
            label: "响应体回显 Bearer <token>",
            pass: body?.data?.authorization === `Bearer ${FAKE_TOKEN}`,
            detail: `echoAuth=${body?.data?.authorization ?? null}`,
          },
          {
            label: "mock 实收 Bearer <token>",
            pass: mockAuth === `Bearer ${FAKE_TOKEN}`,
            detail: `mockAuth=${mockAuth}`,
          },
          {
            label: "只有一个 Authorization 头（未重复/未覆盖）",
            pass: typeof hit?.headers.authorization === "string",
            detail: `valueType=${typeof hit?.headers.authorization}`,
          },
        ];
      },
      summarize: ({ parsed }) => `status=${parsed.status} body=${clip(parsed.body, 200)}`,
    });

    // ---- 4. 401 + 脱敏 ----
    await record({
      id: "C4",
      title: "GET /api/leak 401 响应脱敏",
      input: '{"method":"GET","path":"/api/leak"}',
      expect: `isError=true；HTTP 401；返回里不出现 ${LEAK_SECRET} 原文，token/access_token/api_key 被打码`,
      args: { method: "GET", path: "/api/leak" },
      check: ({ result, parsed }) => {
        const body = parsed.json as
          | { token?: string; data?: { access_token?: string; api_key?: string; reason?: string } }
          | undefined;
        return [
          { label: "isError = true", pass: result.isError, detail: `isError=${result.isError}` },
          { label: "HTTP 401", pass: parsed.status === 401, detail: `status=${parsed.status}` },
          {
            label: `不含 ${LEAK_SECRET} 原文`,
            pass: !result.text.includes(LEAK_SECRET),
            detail: `泄露=${result.text.includes(LEAK_SECRET)}`,
          },
          {
            label: "token 字段被打码",
            pass: body?.token === "[REDACTED]",
            detail: `token=${JSON.stringify(body?.token)}`,
          },
          {
            label: "access_token / api_key 被打码",
            pass: body?.data?.access_token === "[REDACTED]" && body?.data?.api_key === "[REDACTED]",
            detail: `access_token=${JSON.stringify(body?.data?.access_token)} api_key=${JSON.stringify(body?.data?.api_key)}`,
          },
          {
            label: "非敏感字段保留（reason=expired）",
            pass: body?.data?.reason === "expired",
            detail: `reason=${JSON.stringify(body?.data?.reason)}`,
          },
        ];
      },
      summarize: ({ parsed }) => `status=${parsed.status} body=${clip(parsed.body, 240)}`,
    });

    // ---- 5. 超时 ----
    const before5 = mock.records.length;
    await record({
      id: "C5",
      title: "GET /api/slow 超时",
      input: `{"method":"GET","path":"/api/slow"}  (EXO_TIMEOUT_MS=${TIMEOUT_MS})`,
      expect: `isError=true；耗时 < ${SLOW_BUDGET_MS}ms；提示超时；请求确实到达了服务端`,
      args: { method: "GET", path: "/api/slow" },
      check: ({ result, parsed, ms }) => [
        { label: "isError = true", pass: result.isError, detail: `isError=${result.isError}` },
        {
          label: `耗时 < ${SLOW_BUDGET_MS}ms`,
          pass: ms < SLOW_BUDGET_MS,
          detail: `elapsed=${ms}ms`,
        },
        {
          label: `耗时 ≈ ${TIMEOUT_MS}ms（未被更早/更晚掐断）`,
          pass: ms >= TIMEOUT_MS - 100 && ms < TIMEOUT_MS + 1500,
          detail: `elapsed=${ms}ms`,
        },
        {
          label: "错误文案指向超时",
          pass: /timed out|超时/i.test(parsed.body) || /timed out|超时/i.test(result.text),
          detail: `text=${clip(result.text, 160)}`,
        },
        {
          label: "服务端确实收到了请求",
          pass: mock.records.length > before5,
          detail: `mockHits+=${mock.records.length - before5}`,
        },
      ],
      summarize: ({ parsed, ms }) => `elapsed=${ms}ms text=${clip(parsed.body, 200)}`,
    });

    // ---- 6. 非法 path ----
    for (const [index, badPath] of ["http://evil.com/x", "../../etc/passwd"].entries()) {
      const before = mock.records.length;
      await record({
        id: `C6.${index + 1}`,
        title: `非法 path 被拒：${badPath}`,
        input: `{"method":"GET","path":"${badPath}"}`,
        expect: "isError=true；本地路径校验直接拒绝；mock 侧收不到任何请求",
        args: { method: "GET", path: badPath },
        check: ({ result }) => [
          { label: "isError = true", pass: result.isError, detail: `isError=${result.isError}` },
          {
            label: "有明确拒绝原因",
            pass: /path/i.test(result.text),
            detail: `text=${clip(result.text, 160)}`,
          },
          {
            label: "没有打到 mock",
            pass: mock.records.length === before,
            detail: `mockHits+=${mock.records.length - before}`,
          },
        ],
        summarize: ({ result }) => clip(result.text, 240),
      });
    }

    // ---- 附加：stderr 不含 token ----
    const stderrLeak = serverStderr.includes(FAKE_TOKEN);
    if (stderrLeak) observations.push("❌ MCP server stderr 出现了明文 token");
    else observations.push(`✅ MCP server stderr 未出现明文 token（${clip(serverStderr, 120)}）`);
    const startLog = /tools=1/.test(serverStderr);
    observations.push(
      startLog ? "✅ 启动日志声明 tools=1，与 listTools 一致" : "⚠️ 未捕获到 tools=1 启动日志",
    );
    exitCode = results.every((item) => item.pass) && !stderrLeak ? 0 : 1;
  } finally {
    await client.close().catch(() => undefined);
    await mock.close();
  }

  await writeReport({ baseUrl: mock.baseUrl, exitCode });
  return exitCode;
}

async function writeReport(ctx: { baseUrl: string; exitCode: number }): Promise<void> {
  const now = new Date();
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
  const dir = path.join(APP_DIR, "results", `smoke-${stamp}`);
  await mkdir(dir, { recursive: true });

  const passed = results.filter((item) => item.pass).length;
  const failed = results.length - passed;
  const verdict = failed === 0 ? "全部通过" : `${failed} 项失败`;

  const lines: string[] = [
    "# call_api MCP 真实链路冒烟报告",
    "",
    `- 时间：${now.toISOString()}`,
    `- 结论：**${verdict}**（${passed}/${results.length} 项通过）`,
    `- 链路：MCP client(stdio) → packages/mcp/dist/index.js → 真实 HTTP → mock API(${ctx.baseUrl}) → 回程`,
    `- 配置：EXO_AUTH_TYPE=bearer，EXO_AUTH_TOKEN=<假 token>，EXO_TIMEOUT_MS=${TIMEOUT_MS}`,
    `- 脚本退出码：${ctx.exitCode}（0=全通过）`,
    "- 断言口径：全部以「MCP 客户端拿到的返回」+「mock 服务端实际收到的请求」双向比对",
    "",
    "## 总表",
    "",
    "| # | 场景 | 输入 | 期望 | 实际 | 结果 |",
    "|---|---|---|---|---|---|",
  ];

  for (const item of results) {
    lines.push(
      `| ${item.id} | ${cell(item.title)} | ${cell(item.input)} | ${cell(item.expect)} | ${cell(item.actual)} | ${item.pass ? "✅ 通过" : "❌ 失败"} |`,
    );
  }

  lines.push("", "## 断言明细", "");
  for (const item of results) {
    lines.push(`### ${item.id} ${item.title} — ${item.pass ? "通过" : "失败"}`);
    lines.push("");
    lines.push("| 断言 | 结果 | 实测 |");
    lines.push("|---|---|---|");
    for (const assertion of item.assertions) {
      lines.push(
        `| ${cell(assertion.label)} | ${assertion.pass ? "✅" : "❌"} | ${cell(assertion.detail)} |`,
      );
    }
    lines.push("");
  }

  lines.push("## 附加观察", "");
  for (const observation of observations) lines.push(`- ${observation}`);

  lines.push("", "## 每次调用的完整返回", "");
  for (const item of results) {
    lines.push(`### ${item.id} ${item.title}`, "", "```text", item.raw, "```", "");
  }

  const reportPath = path.join(dir, "report.md");
  await writeFile(reportPath, `${lines.join("\n")}\n`, "utf8");

  console.log(`\n========== 汇总 ${passed}/${results.length} 通过，${verdict} ==========`);
  for (const item of results) console.log(`${item.pass ? "✅" : "❌"} ${item.id} ${item.title}`);
  for (const observation of observations) console.log(observation);
  console.log(`\nreport: ${reportPath}`);
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    console.error("冒烟脚本异常：", error);
    process.exit(1);
  });
