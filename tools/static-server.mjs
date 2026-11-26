// 零依赖静态服务器：托管地图页与对话页两个 Vite 构建产物。
// 端口来自 exo.config.json 的 frontend.mapPort / frontend.chatPort。
import fs from "node:fs";
import http from "node:http";
import path from "node:path";

const MIME = {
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

/** 静态服务的「只读 + 防穿越」：解析后必须仍落在 root 内。 */
function resolveInside(root, urlPath) {
  const decoded = decodeURIComponent(urlPath.split("?")[0]);
  const target = path.resolve(root, `.${decoded}`);
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  return target;
}

export function startStaticServer({ root, port, host, label }) {
  if (!fs.existsSync(path.join(root, "index.html"))) {
    throw new Error(`${label} 构建产物缺失：${path.join(root, "index.html")}（先 pnpm build）`);
  }
  const server = http.createServer((req, res) => {
    let file = resolveInside(root, req.url ?? "/");
    if (!file) {
      res.writeHead(403).end("forbidden");
      return;
    }
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!fs.existsSync(file)) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("404");
      return;
    }
    const type = MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
    res.writeHead(200, {
      "content-type": type,
      // config.js 是运行时开关，禁止缓存，改完刷新就生效
      "cache-control": path.basename(file) === "config.js" ? "no-store" : "no-cache",
    });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      resolve({
        server,
        url: `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}/`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}
