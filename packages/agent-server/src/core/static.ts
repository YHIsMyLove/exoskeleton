/**
 * 单目录静态托管：从 tools/static-server.mjs 抽出的可 import 版本。
 * 只做「读文件 + MIME + 防穿越」，不负责 listen；gateway 与旧静态服务共用同一套规则。
 */
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

/** 只读 + 防穿越：解析后必须仍落在 root 内，越界返回 null。 */
export function resolveInside(root: string, urlPath: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath.split("?")[0]);
  } catch {
    return null;
  }
  // root 可能来自 env（含正斜杠），比较前必须与 path.resolve 的结果同一形态
  const base = path.resolve(root);
  const target = path.resolve(base, `.${decoded}`);
  if (target !== base && !target.startsWith(base + path.sep)) return null;
  return target;
}

export interface StaticOptions {
  /** 构建产物根目录（含 index.html）。 */
  root: string;
  /** 挂载前缀，例如 "/map"；省略表示挂在 "/"。 */
  mountPath?: string;
}

export type StaticHandler = (req: IncomingMessage, res: ServerResponse) => boolean;

/** 命中即写响应并返回 true；未命中（只可能是 mountPath 不匹配）返回 false。 */
export function createStaticHandler(options: StaticOptions): StaticHandler {
  const root = path.resolve(options.root);
  const mount = options.mountPath?.replace(/\/+$/, "") ?? "";

  return (req, res) => {
    const pathname = (req.url ?? "/").split("?")[0];
    if (mount && pathname !== mount && !pathname.startsWith(`${mount}/`)) return false;
    const relative = mount ? pathname.slice(mount.length) || "/" : pathname;

    let file = resolveInside(root, relative);
    if (!file) {
      res.writeHead(403, { "content-type": "text/plain; charset=utf-8" }).end("forbidden");
      return true;
    }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory())
      file = path.join(file, "index.html");
    if (!fs.existsSync(file)) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("404");
      return true;
    }
    const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    res.writeHead(200, {
      "content-type": type,
      // config.js 是运行时开关，禁止缓存，改完刷新就生效
      "cache-control": path.basename(file) === "config.js" ? "no-store" : "no-cache",
    });
    fs.createReadStream(file).pipe(res);
    return true;
  };
}
