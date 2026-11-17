import { readFileSync } from "node:fs";
import { join } from "node:path";

/** 生成器产物里的一行，只取调用需要的字段。 */
export interface ApiIndexEntry {
  id: string;
  method: string;
  path: string;
  summary?: string;
  requiredParams?: string[];
}

export interface ApiIndex {
  mode: string;
  count: number;
  byId: Map<string, ApiIndexEntry>;
}

const INDEX_FILE = "_api-index.json";

/** 读生成物目录里的 _api-index.json；未配置目录或读不到时返回 undefined（id 参数随之不可用）。 */
export function readApiIndex(dir: string | undefined): ApiIndex | undefined {
  if (!dir) return undefined;
  try {
    const raw = JSON.parse(readFileSync(join(dir, INDEX_FILE), "utf8")) as {
      mode?: unknown;
      apis?: unknown;
    };
    const apis = Array.isArray(raw.apis) ? (raw.apis as ApiIndexEntry[]) : [];
    return {
      mode: typeof raw.mode === "string" ? raw.mode : "unknown",
      count: apis.length,
      byId: new Map(apis.map((api) => [api.id, api])),
    };
  } catch {
    return undefined;
  }
}
