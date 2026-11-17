import { readFileSync } from "node:fs";
import { join } from "node:path";

/** 生成器产物里的一行，只取调用需要的字段。 */
export interface ApiIndexEntry {
  id: string;
  method: string;
  path: string;
  /** path 里的 {xxx} 占位符名；旧产物没有这个字段，替换逻辑按 path 本身取，不依赖它。 */
  pathParams?: string[];
  summary?: string;
  requiredParams?: string[];
}

export interface ApiIndex {
  mode: string;
  count: number;
  byId: Map<string, ApiIndexEntry>;
  /** 无 id 直调的白名单键：`METHOD path`，method 已大写。 */
  callKeys: Set<string>;
}

const INDEX_FILE = "_api-index.json";
const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);

/** 畸形条目不进索引：id/method/path 任一不对，就宁可判「id 不存在」也不拿错路径发请求。 */
function isUsableEntry(value: unknown): value is ApiIndexEntry {
  if (typeof value !== "object" || value === null) return false;
  const { id, method, path } = value as Record<string, unknown>;
  return (
    typeof id === "string" &&
    id !== "" &&
    typeof method === "string" &&
    METHODS.has(method.toUpperCase()) &&
    typeof path === "string" &&
    path !== ""
  );
}

/**
 * 读生成物目录里的 _api-index.json。
 * 未配置目录、读不到、或过滤后一条合法条目都不剩时返回 undefined（fail-closed，id 参数随之不可用）。
 */
export function readApiIndex(dir: string | undefined): ApiIndex | undefined {
  if (!dir) return undefined;
  try {
    const raw = JSON.parse(readFileSync(join(dir, INDEX_FILE), "utf8")) as {
      mode?: unknown;
      apis?: unknown;
    };
    const rawApis = Array.isArray(raw.apis) ? raw.apis : [];
    const apis = rawApis.filter(isUsableEntry);
    const skipped = rawApis.length - apis.length;
    if (skipped > 0) process.stderr.write(`[exo] 跳过 ${skipped} 条非法索引条目\n`);
    if (apis.length === 0) return undefined;
    return {
      mode: typeof raw.mode === "string" ? raw.mode : "unknown",
      count: apis.length,
      byId: new Map(apis.map((api) => [api.id, api])),
      callKeys: new Set(apis.map((api) => `${api.method.toUpperCase()} ${api.path}`)),
    };
  } catch {
    return undefined;
  }
}
