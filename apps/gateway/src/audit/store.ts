/**
 * M3 审计落盘：按 UTC 日期分文件、90 天保留、按窗口查询。
 * 记录结构由 @exoskeleton/capability-mcp 的 audit.ts 唯一定义，这里只负责文件。
 */
import fs from "node:fs";
import path from "node:path";
import type { AuditRecord, AuditSink } from "@exoskeleton/capability-mcp";

export const DEFAULT_AUDIT_DIR = ".audit";
export const DEFAULT_RETENTION_DAYS = 90;
export const RETENTION_SWEEP_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_AUDIT_LIMIT = 200;
export const MAX_AUDIT_LIMIT = 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
const FILE_PATTERN = /^audit-(\d{4}-\d{2}-\d{2})\.jsonl$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** EXO_AUDIT_DIR，默认仓库根 .audit/（相对当前工作目录解析）。 */
export function auditDirOf(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.EXO_AUDIT_DIR?.trim();
  return path.resolve(raw === undefined || raw === "" ? DEFAULT_AUDIT_DIR : raw);
}

/** EXO_AUDIT_RETENTION_DAYS，默认 90；非法值回落默认，不允许 0 或负数。 */
export function retentionDaysOf(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.EXO_AUDIT_RETENTION_DAYS?.trim();
  if (raw === undefined || raw === "") return DEFAULT_RETENTION_DAYS;
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_RETENTION_DAYS;
}

/** 文件名的日期键：统一 UTC（跨时区部署不会因本地时区把文件分错天）。 */
export function utcDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function auditFilePath(dir: string, date: Date): string {
  return path.join(dir, `audit-${utcDateKey(date)}.jsonl`);
}

export interface DailyAuditSinkOptions {
  dir: string;
  /** 默认 true：同时写 stderr 便于 journal 收集；stderr 失败忽略。 */
  mirrorStderr?: boolean;
  now?: () => Date;
}

/**
 * 按记录自身的 at 选日文件（不是写入时刻），跨零点/补写都落到正确日期。
 * 写失败直接抛错，由工具层按 level 决定 fail-open/closed。
 */
export function createDailyAuditSink(options: DailyAuditSinkOptions): AuditSink {
  const now = options.now ?? (() => new Date());
  return (record) => {
    const parsed = Date.parse(record.at);
    const at = Number.isNaN(parsed) ? now() : new Date(parsed);
    const line = `${JSON.stringify(record)}\n`;
    if (options.mirrorStderr !== false) {
      try {
        process.stderr.write(`[exo-audit] ${line}`);
      } catch {
        // stderr 写不了不能反向影响审计主路径
      }
    }
    fs.mkdirSync(options.dir, { recursive: true });
    fs.appendFileSync(auditFilePath(options.dir, at), line, "utf8");
  };
}

export interface PruneOptions {
  retentionDays: number;
  now?: () => Date;
}

/** 删除日期早于「今天 − retentionDays 天」的日文件；只动 audit-YYYY-MM-DD.jsonl。 */
export function pruneAuditFiles(dir: string, options: PruneOptions): string[] {
  if (!fs.existsSync(dir)) return [];
  const now = (options.now ?? (() => new Date()))();
  const cutoffKey = utcDateKey(new Date(now.getTime() - options.retentionDays * DAY_MS));
  const deleted: string[] = [];
  for (const name of fs.readdirSync(dir)) {
    const match = FILE_PATTERN.exec(name);
    if (!match) continue;
    const key = match[1];
    if (key === undefined || key >= cutoffKey) continue;
    fs.rmSync(path.join(dir, name), { force: true });
    deleted.push(name);
  }
  return deleted;
}

export interface RetentionOptions extends PruneOptions {
  dir: string;
  intervalMs?: number;
  onError?: (error: unknown) => void;
}

/**
 * 启动时先扫一遍，之后每 24h 扫一次（unref，不吊住进程）。
 * 返回 stop：宿主关闭时清定时器。
 */
export function startAuditRetention(options: RetentionOptions): () => void {
  const sweep = (): void => {
    try {
      const deleted = pruneAuditFiles(options.dir, options);
      if (deleted.length > 0) {
        console.log(`[gateway] 审计清理：删除 ${deleted.length} 个过期日文件`);
      }
    } catch (error: unknown) {
      options.onError?.(error);
    }
  };
  sweep();
  const timer = setInterval(sweep, options.intervalMs ?? RETENTION_SWEEP_MS);
  timer.unref();
  return () => clearInterval(timer);
}

export interface AuditQuery {
  /** YYYY-MM-DD 或 ISO 时间戳；缺省 = 保留窗口起点。 */
  from?: string;
  /** YYYY-MM-DD 或 ISO 时间戳；缺省 = 现在。 */
  to?: string;
  /** 默认 200，上限 1000；返回最近 limit 条（升序）。 */
  limit?: number;
}

export interface AuditQueryResult {
  records: AuditRecord[];
  from: string;
  to: string;
  limit: number;
  /** true 表示窗口内还有更早的记录未返回。 */
  truncated: boolean;
  scannedFiles: number;
}

function parseBoundary(raw: string, edge: "start" | "end"): number {
  const text = raw.trim();
  const value = DATE_ONLY.test(text)
    ? Date.parse(`${text}T${edge === "start" ? "00:00:00.000" : "23:59:59.999"}Z`)
    : Date.parse(text);
  if (Number.isNaN(value)) throw new Error(`时间不是合法的 YYYY-MM-DD 或 ISO 时间戳：${raw}`);
  return value;
}

function recordAt(record: AuditRecord): number {
  const parsed = Date.parse(record.at);
  return Number.isNaN(parsed) ? Number.NEGATIVE_INFINITY : parsed;
}

/**
 * 只读当前保留窗口：from 早于保留起点会被夹到起点，不读已过期文件。
 * 返回按 at 升序的最近 limit 条，truncated 标记更早的记录是否被裁掉。
 */
export function readAudit(
  dir: string,
  query: AuditQuery = {},
  options: PruneOptions = { retentionDays: DEFAULT_RETENTION_DAYS },
): AuditQueryResult {
  const now = (options.now ?? (() => new Date()))();
  const earliestKey = utcDateKey(new Date(now.getTime() - options.retentionDays * DAY_MS));
  const fromMs = Math.max(
    query.from === undefined ? Number.NEGATIVE_INFINITY : parseBoundary(query.from, "start"),
    Date.parse(`${earliestKey}T00:00:00.000Z`),
  );
  const toMs = query.to === undefined ? now.getTime() : parseBoundary(query.to, "end");
  if (fromMs > toMs) throw new Error("from 晚于 to");
  const limit = Math.min(
    MAX_AUDIT_LIMIT,
    Math.max(1, Number.isInteger(query.limit) ? (query.limit as number) : DEFAULT_AUDIT_LIMIT),
  );

  if (!fs.existsSync(dir)) {
    return {
      records: [],
      from: new Date(fromMs).toISOString(),
      to: new Date(toMs).toISOString(),
      limit,
      truncated: false,
      scannedFiles: 0,
    };
  }

  const fromKey = utcDateKey(new Date(fromMs));
  const toKey = utcDateKey(new Date(toMs));
  const files = fs
    .readdirSync(dir)
    .map((name) => ({ name, key: FILE_PATTERN.exec(name)?.[1] }))
    .filter((item): item is { name: string; key: string } => item.key !== undefined)
    .filter((item) => item.key >= fromKey && item.key <= toKey)
    .sort((a, b) => a.key.localeCompare(b.key));

  const matched: AuditRecord[] = [];
  for (const file of files) {
    const text = fs.readFileSync(path.join(dir, file.name), "utf8");
    for (const line of text.split("\n")) {
      if (line.trim() === "") continue;
      let record: AuditRecord;
      try {
        record = JSON.parse(line) as AuditRecord;
      } catch {
        // 半行/损坏行跳过，不能让一条坏记录拖垮整个查询
        continue;
      }
      const at = recordAt(record);
      if (at < fromMs || at > toMs) continue;
      matched.push(record);
    }
  }
  matched.sort((a, b) => recordAt(a) - recordAt(b));

  return {
    records: matched.length > limit ? matched.slice(-limit) : matched,
    from: new Date(fromMs).toISOString(),
    to: new Date(toMs).toISOString(),
    limit,
    truncated: matched.length > limit,
    scannedFiles: files.length,
  };
}
