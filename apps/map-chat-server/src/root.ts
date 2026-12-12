import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** 包根标记：源码树与离线包根都有 exo.config.json；pnpm-workspace.yaml 兜底。 */
const MARKERS = ["exo.config.json", "pnpm-workspace.yaml"];
const MAX_DEPTH = 8;

/**
 * 解析包根（源码树 = 仓库根；离线包 = 解压目录）。
 *
 * 不能只按 `../../..` 推算：gateway 通过包名导入本包时，模块位于
 * `node_modules/@exoskeleton/map-chat-server/dist`，固定层级会指到 `node_modules`。
 * 因此从模块目录向上找包根标记；找不到再回退旧行为（源码树布局）。
 */
export function resolvePackageRoot(moduleUrl: string): string {
  const start = path.dirname(fileURLToPath(moduleUrl));
  let dir = start;
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    if (MARKERS.some((marker) => fs.existsSync(path.join(dir, marker)))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(start, "../../..");
}
