/**
 * M0 判分脚本：对某一轮 A 组结果 + 首轮基线（A/B）用同一套规则判分，产出 summary.md。
 *
 * 判分规则（固定，不改）：
 *   - 后缀包含匹配：模型输出 id 去掉 proxy_tasks_operation_ / proxy_tasks_raster_ / proxy_tasks_image_
 *     前缀后，以 gold 中某个 id 结尾即算命中。
 *   - 严格命中 = primary；宽松命中 = primary ∪ acceptable。
 *   - verdict=PARTIAL 的条目单独成组，不进严格/宽松分母。
 *   - 幻觉 = verdict=NO_MATCH 的条目却给出具体 id。
 *   - finalAnswer 为空且跑满轮次 = 无答案；finalAnswer 为空但提前结束 = 未解析格式。
 *
 * 运行：pnpm --filter bench exec tsx src/m0-score.ts --run=results/m0-a-v2-xxx
 */

import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RESULTS_DIR = path.join(APP_DIR, "results");

const flags = new Map<string, string>(
  process.argv
    .slice(2)
    .filter((item) => item.startsWith("--"))
    .map((item) => {
      const [key, ...rest] = item.replace(/^--/, "").split("=");
      return [key ?? "", rest.join("=").trim()];
    }),
);

// ---------------------------------------------------------------- 类型

type GroupKey = "A" | "B" | "C";

interface RunRecord {
  queryId: number;
  query: string;
  group: GroupKey;
  repeat: number;
  rounds: number;
  promptTokens: number;
  finalAnswer: string | null;
  error?: string;
}

interface Gold {
  queryId: number;
  primary: string;
  acceptable: string[];
  verdict: "OK" | "PARTIAL" | "NO_MATCH";
}

type Answer =
  | { kind: "id"; id: string }
  | { kind: "no_match" }
  | { kind: "none" }
  | { kind: "error"; message: string };

const PREFIXES = ["proxy_tasks_operation_", "proxy_tasks_raster_", "proxy_tasks_image_"];

const GOLDS: Gold[] = [
  {
    queryId: 1,
    primary: "ImageTaskResultQuery",
    acceptable: ["StatusQuery", "WaterConservancySeepageDetectionTask"],
    verdict: "PARTIAL",
  },
  {
    queryId: 2,
    primary: "WaterConservancySeepageDetectionTask",
    acceptable: ["WaterConservancyGushingDetectionTask", "ImageTaskResultQuery"],
    verdict: "OK",
  },
  { queryId: 3, primary: "WaterConservancyGushingDetectionTask", acceptable: [], verdict: "OK" },
  {
    queryId: 4,
    primary: "ImageTaskResultQuery",
    acceptable: ["StatusQuery", "RiverIllegalDumpingDetectionTask"],
    verdict: "OK",
  },
  {
    queryId: 5,
    primary: "ImageTaskStatusQuery",
    acceptable: ["ImageTaskResultQuery", "RiverOtherIssuesDetectionTask"],
    verdict: "PARTIAL",
  },
  {
    queryId: 6,
    primary: "RiverIllegalMiningDetectionTask",
    acceptable: ["RiverIllegalDumpingDetectionTask"],
    verdict: "OK",
  },
  {
    queryId: 7,
    primary: "ImageTaskResultQuery",
    acceptable: ["UrbanWasteDetectionTask", "IllegalConstructionDetectionTask"],
    verdict: "PARTIAL",
  },
  {
    queryId: 8,
    primary: "UrbanWasteDetectionTask",
    acceptable: ["SmartReporting"],
    verdict: "PARTIAL",
  },
  {
    queryId: 9,
    primary: "ImageTaskResultQuery",
    acceptable: ["FireSmokeImageDetectionTask", "ImageTaskStatusQuery"],
    verdict: "PARTIAL",
  },
  { queryId: 10, primary: "NO_MATCH", acceptable: [], verdict: "NO_MATCH" },
  {
    queryId: 11,
    primary: "ImageTaskResultQuery",
    acceptable: ["NonAgriculturalDetectionTask"],
    verdict: "PARTIAL",
  },
  { queryId: 12, primary: "NonAgriculturalDetectionTask", acceptable: [], verdict: "OK" },
  { queryId: 13, primary: "NO_MATCH", acceptable: [], verdict: "NO_MATCH" },
  { queryId: 14, primary: "NO_MATCH", acceptable: ["ImageTaskResultQuery"], verdict: "NO_MATCH" },
  { queryId: 15, primary: "NO_MATCH", acceptable: ["ObjectDetectionSubmit"], verdict: "NO_MATCH" },
  {
    queryId: 16,
    primary: "ImageTaskStatusQuery",
    acceptable: ["ImageTaskResultQuery"],
    verdict: "OK",
  },
  { queryId: 17, primary: "NO_MATCH", acceptable: [], verdict: "NO_MATCH" },
  { queryId: 18, primary: "NO_MATCH", acceptable: [], verdict: "NO_MATCH" },
  { queryId: 19, primary: "NO_MATCH", acceptable: [], verdict: "NO_MATCH" },
  { queryId: 20, primary: "NO_MATCH", acceptable: [], verdict: "NO_MATCH" },
];

// ---------------------------------------------------------------- 判分

function stripPrefix(id: string): string {
  let out = id.trim();
  for (const prefix of PREFIXES) {
    if (out.startsWith(prefix)) out = out.slice(prefix.length);
  }
  return out;
}

function parseAnswer(record: RunRecord): Answer {
  if (record.error) return { kind: "error", message: record.error };
  if (record.finalAnswer === null) return { kind: "none" };
  const text = record.finalAnswer.trim();
  const operation = /^OPERATION:\s*[`"'“]?([A-Za-z0-9_\-.]+)/.exec(text);
  if (operation?.[1]) {
    const id = operation[1];
    if (/^NO_MATCH$/i.test(id)) return { kind: "no_match" };
    return { kind: "id", id };
  }
  if (/NO_MATCH/i.test(text)) return { kind: "no_match" };
  if (/^[A-Za-z0-9_\-.]+$/.test(text)) return { kind: "id", id: text };
  return { kind: "none" };
}

function hitsGold(answer: Answer, goldId: string): boolean {
  if (answer.kind !== "id") return false;
  return stripPrefix(answer.id).endsWith(goldId);
}

function isStrict(answer: Answer, gold: Gold): boolean {
  if (gold.verdict === "NO_MATCH") return answer.kind === "no_match";
  return hitsGold(answer, gold.primary);
}

function isLoose(answer: Answer, gold: Gold): boolean {
  if (answer.kind === "no_match") return gold.verdict === "NO_MATCH";
  return hitsGold(answer, gold.primary) || gold.acceptable.some((id) => hitsGold(answer, id));
}

function isHallucination(answer: Answer, gold: Gold): boolean {
  return gold.verdict === "NO_MATCH" && answer.kind === "id";
}

const goldOf = (queryId: number): Gold => {
  const gold = GOLDS.find((item) => item.queryId === queryId);
  if (!gold) throw new Error(`缺少 gold: q${queryId}`);
  return gold;
};

// ---------------------------------------------------------------- 统计

interface Tally {
  runs: number;
  evaluatedRuns: number;
  strict: number;
  loose: number;
  noAnswer: number;
  unparsed: number;
  errors: number;
  hallucinations: number;
  hallucinationRuns: number;
  promptSum: number;
}

function tally(records: RunRecord[], maxRounds: number): Tally {
  const result: Tally = {
    runs: records.length,
    evaluatedRuns: 0,
    strict: 0,
    loose: 0,
    noAnswer: 0,
    unparsed: 0,
    errors: 0,
    hallucinations: 0,
    hallucinationRuns: 0,
    promptSum: 0,
  };
  for (const record of records) {
    const gold = goldOf(record.queryId);
    const answer = parseAnswer(record);
    result.promptSum += record.promptTokens;
    if (answer.kind === "error") result.errors += 1;
    if (answer.kind === "none") {
      if (record.rounds >= maxRounds) result.noAnswer += 1;
      else result.unparsed += 1;
    }
    if (gold.verdict !== "PARTIAL") {
      result.evaluatedRuns += 1;
      if (isStrict(answer, gold)) result.strict += 1;
      if (isLoose(answer, gold)) result.loose += 1;
    }
    if (gold.verdict === "NO_MATCH") {
      result.hallucinationRuns += 1;
      if (isHallucination(answer, gold)) result.hallucinations += 1;
    }
  }
  return result;
}

const pct = (value: number, total: number): string =>
  total === 0 ? "—" : `${((value / total) * 100).toFixed(1)}%`;

const ratio = (value: number, total: number): string => `${value}/${total} (${pct(value, total)})`;

const mean = (sum: number, count: number): number => (count === 0 ? 0 : Math.round(sum / count));

const fmt = (value: number): string => value.toLocaleString("en-US");

const cell = (value: string): string => value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

// ---------------------------------------------------------------- 读数

async function readRecords(dir: string): Promise<RunRecord[]> {
  const raw = await readFile(path.join(dir, "runs.json"), "utf8");
  return JSON.parse(raw) as RunRecord[];
}

async function readMaxRounds(dir: string): Promise<number> {
  try {
    const meta = JSON.parse(await readFile(path.join(dir, "meta.json"), "utf8")) as {
      config?: { maxRoundsGroupA?: number };
    };
    return meta.config?.maxRoundsGroupA ?? 8;
  } catch {
    return 8;
  }
}

async function latestRunDir(prefix: string): Promise<string> {
  const entries = await readdir(RESULTS_DIR, { withFileTypes: true });
  const candidates = entries
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))
    .map((entry) => entry.name)
    .sort();
  const last = candidates.at(-1);
  if (!last) throw new Error(`results 里找不到 ${prefix}* 目录`);
  return path.join(RESULTS_DIR, last);
}

// ---------------------------------------------------------------- 主流程

function answerText(answer: Answer): string {
  if (answer.kind === "id") return `OPERATION: ${answer.id}`;
  if (answer.kind === "no_match") return "NO_MATCH";
  if (answer.kind === "error") return "ERR";
  return "（无）";
}

function verdictText(records: RunRecord[]): string {
  const gold = goldOf(records[0]?.queryId ?? 1);
  let strict = 0;
  let loose = 0;
  let hallucination = 0;
  for (const record of records) {
    const answer = parseAnswer(record);
    if (isStrict(answer, gold)) strict += 1;
    if (isLoose(answer, gold)) loose += 1;
    if (isHallucination(answer, gold)) hallucination += 1;
  }
  const base = `${gold.verdict === "PARTIAL" ? "PARTIAL｜" : ""}严格 ${strict}/${records.length} · 宽松 ${loose}/${records.length}`;
  return hallucination > 0 ? `${base} · 幻觉 ${hallucination}` : base;
}

async function main(): Promise<void> {
  const runArg = flags.get("run");
  const runDir = runArg ? path.resolve(APP_DIR, runArg) : await latestRunDir("m0-a-v2-");
  const baselineArg = flags.get("baseline");
  const baselineDir = baselineArg
    ? path.resolve(APP_DIR, baselineArg)
    : path.join(RESULTS_DIR, "m0-20261117-1314");

  const runRecords = await readRecords(runDir);
  const runMaxRounds = await readMaxRounds(runDir);
  const baseRecords = await readRecords(baselineDir);
  const baseMaxRounds = await readMaxRounds(baselineDir);

  if (path.resolve(runDir) === path.resolve(baselineDir)) {
    throw new Error(
      "--run 不能指向基线目录：判分会覆盖基线原始 summary.md。只对基线开 --dry-run 查看。",
    );
  }

  const aNow = runRecords.filter((record) => record.group === "A");
  const aBase = baseRecords.filter((record) => record.group === "A");
  const bBase = baseRecords.filter((record) => record.group === "B");
  if (aNow.length === 0) throw new Error(`${runDir} 里没有 A 组记录`);

  const now = tally(aNow, runMaxRounds);
  const before = tally(aBase, baseMaxRounds);
  const bGroup = tally(bBase, 1);

  // -------------------------------------------------- 逐条表

  const order = [...new Set(aNow.map((record) => record.queryId))].sort((a, b) => a - b);
  const lines: string[] = [
    "# M0 A 组 v2（分层导航修正）判分汇总",
    "",
    `- 本轮数据：\`${path.relative(APP_DIR, runDir)}\`（A 组轮次上限 ${runMaxRounds}）`,
    `- 首轮基线：\`${path.relative(APP_DIR, baselineDir)}\`（A 组轮次上限 ${baseMaxRounds}）`,
    "- 判分：输出 id 去 `proxy_tasks_operation_/raster_/image_` 前缀后，以 gold id 结尾即命中；严格 = primary，宽松 = primary ∪ acceptable；PARTIAL 条目不进严格/宽松分母。",
    "",
    "## 逐条对比",
    "",
    "| # | query | 首轮答案 | 本轮答案(3次) | 轮数 | prompt tokens | 判定 |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];

  for (const queryId of order) {
    const picks = (records: RunRecord[]) =>
      records.filter((record) => record.queryId === queryId).sort((a, b) => a.repeat - b.repeat);
    const nowBucket = picks(aNow);
    const baseBucket = picks(aBase);
    const query = nowBucket[0]?.query ?? baseBucket[0]?.query ?? "";
    lines.push(
      `| ${queryId} | ${cell(query)} | ${cell(baseBucket.map((r) => answerText(parseAnswer(r))).join(" / "))} | ${cell(
        nowBucket.map((r) => answerText(parseAnswer(r))).join(" / "),
      )} | ${cell(nowBucket.map((r) => String(r.rounds)).join(" / "))} | ${cell(
        nowBucket.map((r) => String(r.promptTokens)).join(" / "),
      )} | ${cell(verdictText(nowBucket))} |`,
    );
  }

  // -------------------------------------------------- 对比表

  const hallucinationPrefix = (value: Tally): string =>
    `${value.hallucinations}/${value.hallucinationRuns} (${pct(value.hallucinations, value.hallucinationRuns)})`;

  lines.push("");
  lines.push("## 对比表（同一套规则重算）");
  lines.push("");
  lines.push("| 指标 | A 首轮 | A 本轮 | B 组（1 轮全量） |");
  lines.push("| --- | --- | --- | --- |");
  lines.push(
    `| 严格 top-1 | ${ratio(before.strict, before.evaluatedRuns)} | ${ratio(now.strict, now.evaluatedRuns)} | ${ratio(bGroup.strict, bGroup.evaluatedRuns)} |`,
  );
  lines.push(
    `| 宽松 top-3 | ${ratio(before.loose, before.evaluatedRuns)} | ${ratio(now.loose, now.evaluatedRuns)} | ${ratio(bGroup.loose, bGroup.evaluatedRuns)} |`,
  );
  lines.push(
    `| 无答案(跑满轮次) | ${ratio(before.noAnswer, before.runs)} | ${ratio(now.noAnswer, now.runs)} | ${ratio(bGroup.noAnswer, bGroup.runs)} |`,
  );
  lines.push(
    `| 未解析格式 | ${ratio(before.unparsed, before.runs)} | ${ratio(now.unparsed, now.runs)} | ${ratio(bGroup.unparsed, bGroup.runs)} |`,
  );
  lines.push(
    `| 请求失败 | ${ratio(before.errors, before.runs)} | ${ratio(now.errors, now.runs)} | ${ratio(bGroup.errors, bGroup.runs)} |`,
  );
  lines.push(
    `| 幻觉(应 NO_MATCH 却给 id) | ${hallucinationPrefix(before)} | ${hallucinationPrefix(now)} | ${hallucinationPrefix(bGroup)} |`,
  );
  lines.push(
    `| 平均 prompt | ${fmt(mean(before.promptSum, before.runs))} | ${fmt(mean(now.promptSum, now.runs))} | ${fmt(
      mean(bGroup.promptSum, bGroup.runs),
    )} |`,
  );
  lines.push("");
  lines.push(
    `- 严格/宽松分母 = 非 PARTIAL 条目 ${now.evaluatedRuns} 次运行；PARTIAL 条目（1/5/7/8/9/11）见逐条表的「PARTIAL｜」行。`,
  );
  lines.push("- A 组平均 prompt 为多轮累加值，B 组为单轮值，口径不可直接相减。");
  lines.push("- 注：B 组 q13/q8 输出 `OPERATION: NO_MATCH`，已按 NO_MATCH 归一，不计入幻觉。");

  const summaryPath = path.join(runDir, "summary.md");
  if (flags.get("dry-run")) {
    process.stdout.write(`\n[score] dry-run，未写 ${summaryPath}\n`);
    return;
  }
  await writeFile(summaryPath, `${lines.join("\n")}\n`, "utf8");
  process.stdout.write(`${lines.join("\n")}\n\n[score] 写出 ${summaryPath}\n`);
}

await main();
