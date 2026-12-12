/**
 * M0 跑批脚本：三组对照实验，只产出原始数据，不判分。
 *
 *   A 分层导航：system = SKILL.md + 回答格式，工具 read_file / list_dir，最多 8 轮（可配）
 *   B 全量灌入：system = apis/*.md 全量拼接 + 回答格式，无工具，一次回答
 *   C 无文档  ：system = 8 个域名清单 + 回答格式，无工具，一次回答
 *
 * 运行：pnpm --filter bench run:m0
 * 可用 CLI 开关（同名环境变量作为回退）：
 *   --group=A          只跑指定组，如 A 或 A,C
 *   --wiki-root=<dir>  导航文档树根目录（实验变体树，如 exo-nav-kr3-v2）
 *   --max-rounds=15    A 组轮次上限
 *   --out-prefix=m0-a-v2  结果目录名前缀
 *   --base-url / --model / --out-root / --max-runs 同原环境变量
 * 环境变量：
 *   M0_BASE_URL  默认 http://127.0.0.1:8090/v1
 *   M0_MODEL     默认 qwen3.5-4b
 *   M0_TREE      导航文档树根目录
 *   M0_OUT       结果输出根目录，默认 apps/bench/results
 *   M0_MAX_RUNS  只跑前 N 次（冒烟调试用，默认 0 = 全跑）
 *   M0_GROUPS    只跑指定组，如 "B" 或 "A,C"（默认 ABC 全跑）
 */

import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const env = (name: string): string | undefined => {
  const value = process.env[name];
  return value && value.trim().length > 0 ? value.trim() : undefined;
};

/** CLI 开关，形如 `--group=a --wiki-root=D:\... --max-rounds=15`；同名环境变量作为回退。 */
const flags = new Map<string, string>(
  process.argv
    .slice(2)
    .filter((item) => item.startsWith("--"))
    .map((item) => {
      const [key, ...rest] = item.replace(/^--/, "").split("=");
      return [key ?? "", rest.join("=").trim()];
    }),
);

const flag = (name: string, fallbackEnv?: string): string | undefined => {
  const direct = flags.get(name);
  return direct && direct.length > 0 ? direct : fallbackEnv ? env(fallbackEnv) : undefined;
};

const BASE_URL = (flag("base-url", "M0_BASE_URL") ?? "http://127.0.0.1:8090/v1").replace(
  /\/+$/,
  "",
);
const MODEL = flag("model", "M0_MODEL") ?? "qwen3.5-4b";
const TREE_DIR = flag("wiki-root", "M0_TREE") ?? path.join(os.tmpdir(), "exo-nav-kr3");
const OUT_ROOT = flag("out-root", "M0_OUT") ?? path.join(APP_DIR, "results");
const OUT_PREFIX = flag("out-prefix") ?? "m0";

const TEMPERATURE = 0.2;
const MAX_TOKENS = 2000;
const TIMEOUT_MS = 120_000;
const REQUEST_GAP_MS = 200;
const REPEATS = 3;
const MAX_ROUNDS = Number(flag("max-rounds", "M0_MAX_ROUNDS") ?? "8") || 8;
const MAX_RUNS = Number(flag("max-runs", "M0_MAX_RUNS") ?? "0") || Number.POSITIVE_INFINITY;
const GROUPS = (flag("group", "M0_GROUPS") ?? "A,B,C")
  .split(",")
  .map((value) => value.trim().toUpperCase())
  .filter((value): value is "A" | "B" | "C" => value === "A" || value === "B" || value === "C");

const ANSWER_FORMAT = [
  "回答格式：",
  "最终答案必须单独一行，以 `OPERATION: <接口id>` 或 `NO_MATCH` 结尾。不要解释。",
].join("\n");

const QUERIES: string[] = [
  "查询水利工程险情识别结果",
  "上周去水库巡查拍的那批照片，有没有查出渗漏、管涌这类险情",
  "坝上哗哗往外冒水那种，系统能不能看出来是要出大事",
  "昨天跑的那个河湖乱堆乱放识别，出结果没",
  "查一下河湖四乱识别任务",
  "河道里有人偷偷挖沙、倒渣土，能不能自动发现",
  "城市治理问题识别结果",
  "路边摊占道、井盖丢了这些，拍完能自己报上来吗",
  "灾害识别任务查询",
  "下完暴雨想看看哪儿塌方了，系统会自己报警吗",
  "耕地非农化识别结果查询",
  "这块基本农田上堆了建材、盖了厂房，能判成非农化吗",
  "外部算法模型怎么接进平台",
  "我们算法跑完了想把结果推回平台，走哪个口子",
  "上传影像文件",
  "我传上去那堆图卡了半天没动静，是不是挂了",
  "上周谁动过我的任务配置，能查到吗",
  "平台报了个 500 的错，想查查是哪儿出问题了",
  "帮我订一张明天去北京的高铁票",
  "查一下明天我们这边下不下雨",
];

// ---------------------------------------------------------------- 类型

interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

interface ChatUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
}

interface ChatCompletion {
  choices?: Array<{
    finish_reason?: string;
    message?: { content?: string | null; tool_calls?: ToolCall[] };
  }>;
  usage?: ChatUsage;
}

interface RoundUsage {
  round: number;
  prompt_tokens: number;
  completion_tokens: number;
}

interface RunRecord {
  queryId: number;
  query: string;
  group: "A" | "B" | "C";
  repeat: number;
  rounds: number;
  messages: ChatMessage[];
  usage: RoundUsage[];
  promptTokens: number;
  completionTokens: number;
  finalAnswer: string | null;
  noToolCall: boolean | null;
  toolCalls: number;
  error?: string;
}

// ---------------------------------------------------------------- 工具函数

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function listFilesRecursive(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (current: string): Promise<void> => {
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out.push(full);
    }
  };
  await walk(dir);
  return out;
}

/** 从模型输出里提取最后给出的答案行；不做对错判断。 */
function extractFinalAnswer(content: string): string | null {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i] as string;
    const operation = /OPERATION:\s*[`"'“]?([A-Za-z0-9_\-.]+)/.exec(line);
    if (operation?.[1]) return `OPERATION: ${operation[1]}`;
    if (/NO_MATCH/.test(line)) return "NO_MATCH";
  }
  const anywhere = /OPERATION:\s*[`"'“]?([A-Za-z0-9_\-.]+)/.exec(content);
  if (anywhere?.[1]) return `OPERATION: ${anywhere[1]}`;
  if (/NO_MATCH/.test(content)) return "NO_MATCH";
  return null;
}

// ---------------------------------------------------------------- 导航树的工具实现

function isUnsafePath(rel: string): string | null {
  const normalized = rel.replace(/\\/g, "/").trim();
  if (normalized.length === 0) return "path 不能为空";
  if (normalized.startsWith("/")) return "不允许绝对路径";
  if (/^[A-Za-z]:/.test(normalized)) return "不允许绝对路径";
  if (normalized.split("/").some((segment) => segment === "..")) return "不允许包含 ..";
  return null;
}

function resolveInTree(
  rel: string,
): { abs: string; error?: undefined } | { abs?: undefined; error: string } {
  const unsafe = isUnsafePath(rel);
  if (unsafe) return { error: unsafe };
  const root = path.resolve(TREE_DIR);
  const abs = path.resolve(root, rel.replace(/\\/g, "/"));
  if (abs !== root && !abs.startsWith(root + path.sep)) return { error: "路径越界" };
  return { abs };
}

async function toolReadFile(rel: string): Promise<unknown> {
  const resolved = resolveInTree(rel);
  if (resolved.error !== undefined || !resolved.abs) return { ok: false, error: resolved.error };
  try {
    const info = await stat(resolved.abs);
    if (!info.isFile()) return { ok: false, error: "不是文件" };
    const raw = await readFile(resolved.abs, "utf8");
    const truncated = raw.length > 4000;
    return {
      ok: true,
      path: rel,
      truncated,
      content: truncated ? raw.slice(0, 4000) : raw,
    };
  } catch (error) {
    return { ok: false, error: `读取失败: ${(error as Error).message}` };
  }
}

async function toolListDir(rel: string): Promise<unknown> {
  const resolved = resolveInTree(rel.length === 0 ? "." : rel);
  if (resolved.error !== undefined || !resolved.abs) return { ok: false, error: resolved.error };
  try {
    const info = await stat(resolved.abs);
    if (!info.isDirectory()) return { ok: false, error: "不是目录" };
    const entries = await readdir(resolved.abs, { withFileTypes: true });
    const names = entries
      .slice(0, 100)
      .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name));
    return { ok: true, path: rel, count: names.length, entries: names };
  } catch (error) {
    return { ok: false, error: `列目录失败: ${(error as Error).message}` };
  }
}

async function executeToolCall(call: ToolCall): Promise<string> {
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(call.function.arguments || "{}");
    if (parsed && typeof parsed === "object") args = parsed as Record<string, unknown>;
  } catch {
    return JSON.stringify({ ok: false, error: "arguments 不是合法 JSON" });
  }
  const target = typeof args.path === "string" ? args.path : "";
  if (call.function.name === "read_file") return JSON.stringify(await toolReadFile(target));
  if (call.function.name === "list_dir") return JSON.stringify(await toolListDir(target));
  return JSON.stringify({ ok: false, error: `未知工具: ${call.function.name}` });
}

const TOOL_SPECS = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "读取导航文档树里的一个 Markdown 文件（相对路径，如 index.md / domains/xxx.md）",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "相对树根目录的路径" } },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_dir",
      description: "列出导航文档树某个目录下的条目（相对路径，根目录传 .）",
      parameters: {
        type: "object",
        properties: { path: { type: "string", description: "相对树根目录的目录路径" } },
        required: ["path"],
      },
    },
  },
];

// ---------------------------------------------------------------- 调用模型

async function callChat(
  messages: ChatMessage[],
  tools?: typeof TOOL_SPECS,
): Promise<ChatCompletion> {
  const body: Record<string, unknown> = {
    model: MODEL,
    messages,
    temperature: TEMPERATURE,
    max_tokens: MAX_TOKENS,
    stream: false,
    chat_template_kwargs: { enable_thinking: false },
  };
  if (tools) body.tools = tools;

  let response: Response;
  try {
    response = await fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    const err = error as Error;
    throw new Error(`请求失败: ${err.name} ${err.message}`);
  } finally {
    await sleep(REQUEST_GAP_MS);
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    throw new Error(`HTTP ${response.status}: ${text.slice(0, 300)}`);
  }
  return (await response.json()) as ChatCompletion;
}

// ---------------------------------------------------------------- 跑单次

interface GroupContext {
  group: "A" | "B" | "C";
  system: string;
  tools?: typeof TOOL_SPECS;
}

function emptyRecord(
  queryId: number,
  query: string,
  group: "A" | "B" | "C",
  repeat: number,
  messages: ChatMessage[],
): RunRecord {
  return {
    queryId,
    query,
    group,
    repeat,
    rounds: 0,
    messages,
    usage: [],
    promptTokens: 0,
    completionTokens: 0,
    finalAnswer: null,
    noToolCall: group === "A" ? true : null,
    toolCalls: 0,
  };
}

function pushAssistant(messages: ChatMessage[], message: ChatMessage): void {
  if (message.tool_calls && message.tool_calls.length > 0) {
    messages.push({ role: "assistant", content: message.content, tool_calls: message.tool_calls });
  } else {
    messages.push({ role: "assistant", content: message.content });
  }
}

async function runOnce(
  ctx: GroupContext,
  query: string,
  queryId: number,
  repeat: number,
): Promise<RunRecord> {
  const messages: ChatMessage[] = [
    { role: "system", content: ctx.system },
    { role: "user", content: query },
  ];
  const record = emptyRecord(queryId, query, ctx.group, repeat, messages);

  const maxRounds = ctx.group === "A" ? MAX_ROUNDS : 1;

  try {
    for (let round = 1; round <= maxRounds; round += 1) {
      const completion = await callChat(messages, ctx.tools);
      record.rounds = round;
      record.usage.push({
        round,
        prompt_tokens: completion.usage?.prompt_tokens ?? 0,
        completion_tokens: completion.usage?.completion_tokens ?? 0,
      });
      record.promptTokens += completion.usage?.prompt_tokens ?? 0;
      record.completionTokens += completion.usage?.completion_tokens ?? 0;

      const message = completion.choices?.[0]?.message;
      if (!message) throw new Error("响应缺少 choices[0].message");

      const toolCalls = message.tool_calls ?? [];
      pushAssistant(messages, {
        role: "assistant",
        content: message.content ?? "",
        tool_calls: toolCalls,
      });

      if (toolCalls.length === 0) {
        record.finalAnswer = extractFinalAnswer(message.content ?? "");
        break;
      }

      record.noToolCall = false;
      record.toolCalls += toolCalls.length;
      for (const call of toolCalls) {
        const output = await executeToolCall(call);
        messages.push({ role: "tool", tool_call_id: call.id, content: output });
      }
    }
  } catch (error) {
    record.error = (error as Error).message;
  }

  return record;
}

// ---------------------------------------------------------------- 组装三组 system

async function buildContexts(): Promise<{
  contexts: GroupContext[];
  treeFileCount: number;
  domainCount: number;
  apiCount: number;
}> {
  const skill = await readFile(path.join(TREE_DIR, "SKILL.md"), "utf8");
  const files = await listFilesRecursive(TREE_DIR);

  const apiDir = path.join(TREE_DIR, "apis");
  const apiNames = (await readdir(apiDir, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name)
    .sort();

  const apiSections: string[] = [];
  for (const name of apiNames) {
    const id = name.replace(/\.md$/, "");
    const content = (await readFile(path.join(apiDir, name), "utf8")).trim();
    apiSections.push(`## ${id}\npath: apis/${name}\n\n${content}`);
  }

  const domainDir = path.join(TREE_DIR, "domains");
  const domains = (await readdir(domainDir, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
    .map((entry) => entry.name.replace(/\.md$/, ""))
    .sort();

  const systemA = `${skill.trim()}\n\n${ANSWER_FORMAT}`;

  const systemB = [
    `下面是智能图像识别平台的全部接口文档，共 ${apiNames.length} 个接口。`,
    "",
    apiSections.join("\n\n---\n\n"),
    "",
    ANSWER_FORMAT,
  ].join("\n");

  const systemC = [
    `智能图像识别平台共有以下 ${domains.length} 个接口域：`,
    ...domains.map((domain) => `- ${domain}`),
    "",
    ANSWER_FORMAT,
  ].join("\n");

  return {
    contexts: [
      { group: "A", system: systemA, tools: TOOL_SPECS },
      { group: "B", system: systemB },
      { group: "C", system: systemC },
    ],
    treeFileCount: files.length,
    domainCount: domains.length,
    apiCount: apiNames.length,
  };
}

// ---------------------------------------------------------------- 输出

function stamp(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

function cell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function repeatValues(records: RunRecord[], format: (record: RunRecord) => string): string {
  return records.map(format).map(cell).join(" / ");
}

function buildSummary(records: RunRecord[]): string {
  const groups: Array<{ key: "A" | "B" | "C"; title: string }> = [
    { key: "A", title: "A 分层导航（SKILL.md + read_file/list_dir，≤8 轮）" },
    { key: "B", title: "B 全量灌入（apis/*.md 全量，无工具）" },
    { key: "C", title: "C 无文档（仅域名清单，无工具）" },
  ];

  const lines: string[] = [
    "# M0 跑批原始数据汇总（不判分）",
    "",
    "每组每个 query 重复 3 次，单元格内以 ` / ` 分隔三次结果。`ERR` 表示该次请求失败（详见 runs.json 的 error 字段）。",
    "",
  ];

  for (const group of groups) {
    lines.push(`## ${group.title}`);
    lines.push("");
    lines.push(
      "| # | query | 最终答案 | 轮数 | prompt_tokens | completion_tokens | no_tool_call |",
    );
    lines.push("| --- | --- | --- | --- | --- | --- | --- |");

    let index = 0;
    for (const query of QUERIES) {
      index += 1;
      const bucket = records
        .filter((record) => record.group === group.key && record.query === query)
        .sort((a, b) => a.repeat - b.repeat);
      const answer = repeatValues(bucket, (record) =>
        record.error ? "ERR" : (record.finalAnswer ?? "（无）"),
      );
      const rounds = repeatValues(bucket, (record) => String(record.rounds));
      const promptTokens = repeatValues(bucket, (record) => String(record.promptTokens));
      const completionTokens = repeatValues(bucket, (record) => String(record.completionTokens));
      const noToolCall =
        group.key === "A"
          ? repeatValues(bucket, (record) =>
              record.error ? "ERR" : record.noToolCall ? "是" : "否",
            )
          : "—";
      lines.push(
        `| ${index} | ${cell(query)} | ${answer} | ${rounds} | ${promptTokens} | ${completionTokens} | ${noToolCall} |`,
      );
    }
    lines.push("");
  }

  return lines.join("\n");
}

// ---------------------------------------------------------------- 主流程

async function main(): Promise<void> {
  const startedAt = new Date();
  const runDir = path.join(OUT_ROOT, `${OUT_PREFIX}-${stamp(startedAt)}`);
  await mkdir(runDir, { recursive: true });

  const { contexts, treeFileCount, domainCount, apiCount } = await buildContexts();
  const activeContexts = contexts.filter((ctx) => GROUPS.includes(ctx.group));
  const totalRuns = QUERIES.length * activeContexts.length * REPEATS;

  process.stdout.write(
    `[m0] model=${MODEL} base=${BASE_URL}\n` +
      `[m0] tree=${TREE_DIR} files=${treeFileCount} domains=${domainCount} apis=${apiCount}\n` +
      `[m0] runs=${totalRuns} repeats=${REPEATS} out=${runDir}\n`,
  );

  const records: RunRecord[] = [];
  let httpRequests = 0;
  let done = 0;

  for (const ctx of activeContexts) {
    for (const [offset, query] of QUERIES.entries()) {
      for (let repeat = 1; repeat <= REPEATS; repeat += 1) {
        if (done >= MAX_RUNS) break;
        const record = await runOnce(ctx, query, offset + 1, repeat);
        httpRequests += record.rounds;
        records.push(record);
        done += 1;

        const tail = record.error
          ? `ERR ${record.error.slice(0, 120)}`
          : `${record.finalAnswer ?? "（无）"} rounds=${record.rounds} tok=${record.promptTokens}/${record.completionTokens}${record.noToolCall === true ? " NOTOOL" : ""}`;
        process.stdout.write(
          `[m0] ${String(done).padStart(3, " ")}/${totalRuns} ${ctx.group} q${offset + 1} r${repeat} | ${tail}\n`,
        );

        // 增量落盘，避免中途崩溃丢数据
        if (done % 10 === 0) {
          await writeFile(path.join(runDir, "runs.json"), JSON.stringify(records, null, 2), "utf8");
        }
      }
    }
  }

  const failed = records.filter((record) => record.error);
  const failedRequests = records.reduce((acc, record) => acc + (record.error ? 1 : 0), 0);

  await writeFile(path.join(runDir, "runs.json"), JSON.stringify(records, null, 2), "utf8");
  await writeFile(path.join(runDir, "raw-summary.md"), buildSummary(records), "utf8");
  await writeFile(
    path.join(runDir, "meta.json"),
    JSON.stringify(
      {
        startedAt: startedAt.toISOString(),
        finishedAt: new Date().toISOString(),
        durationSeconds: Math.round((Date.now() - startedAt.getTime()) / 1000),
        model: MODEL,
        baseUrl: BASE_URL,
        mdTreePath: TREE_DIR,
        mdTreeFileCount: treeFileCount,
        domainCount,
        apiCount,
        queryCount: QUERIES.length,
        groups: GROUPS,
        repeats: REPEATS,
        totalRuns,
        totalHttpRequests: httpRequests,
        failedRuns: failed.length,
        failedHttpRuns: failedRequests,
        config: {
          temperature: TEMPERATURE,
          maxTokens: MAX_TOKENS,
          timeoutMs: TIMEOUT_MS,
          requestGapMs: REQUEST_GAP_MS,
          maxRoundsGroupA: MAX_ROUNDS,
          chatTemplateKwargs: { enable_thinking: false },
        },
        outputDir: runDir,
      },
      null,
      2,
    ),
    "utf8",
  );

  process.stdout.write(
    `[m0] done. runs=${records.length} failed=${failed.length} http=${httpRequests}\n[m0] out=${runDir}\n`,
  );
}

await main();
