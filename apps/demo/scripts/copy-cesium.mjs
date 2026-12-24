// 把 Cesium 运行所需静态资源复制到 public/cesium（已 gitignore）。
// Cesium 静态资源走本地相对路径，不依赖外网 CDN。
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "public", "cesium");

let src;
try {
  src = path.join(path.dirname(require.resolve("cesium/package.json")), "Build", "Cesium");
} catch {
  console.warn("[demo] 未找到 cesium 包，跳过静态资源复制");
  process.exit(0);
}
if (!existsSync(src)) {
  console.warn(`[demo] 未找到 Cesium 构建目录：${src}`);
  process.exit(0);
}
mkdirSync(out, { recursive: true });
for (const dir of ["Workers", "ThirdParty", "Assets", "Widgets"]) {
  const from = path.join(src, dir);
  if (existsSync(from)) cpSync(from, path.join(out, dir), { recursive: true });
}
