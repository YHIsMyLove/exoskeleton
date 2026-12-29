#!/usr/bin/env node
/**
 * @exoskeleton/cli：主命令 `add ui`（`init` 为保留别名）。
 * 只做一件事：把 Vue 展示层脚手架复制到用户目录，并打印依赖安装命令。
 */
import { HELP, parseArgs } from "./args.js";
import {
  detectPackageManager,
  installCommand,
  planScaffold,
  readVersion,
  writeScaffold,
} from "./scaffold.js";

function printLines(lines: string[]): void {
  process.stdout.write(`${lines.join("\n")}\n`);
}

function main(argv: string[]): number {
  const parsed = parseArgs(argv);
  if (parsed.kind === "help") {
    process.stdout.write(HELP);
    return 0;
  }
  if (parsed.kind === "error") {
    process.stderr.write(`${parsed.message}\n\n${HELP}`);
    return 2;
  }

  const { options } = parsed;
  const plan = planScaffold({
    cwd: process.cwd(),
    dir: options.dir,
    version: readVersion(),
  });
  const pm = detectPackageManager(process.cwd());
  const paths = plan.files.map((file) => `  ${file.relative}`);

  if (options.dryRun) {
    printLines([
      `将写入 ${plan.files.length} 个文件（--dry-run，不落盘）：`,
      ...paths,
      `安装依赖：${installCommand(pm)}`,
    ]);
    return 0;
  }

  if (plan.conflicts.length > 0 && !options.force) {
    process.stderr.write(
      `${["目标文件已存在，未写入（确认覆盖请加 --force）：", ...plan.conflicts.map((file) => `  ${file}`)].join("\n")}\n`,
    );
    return 1;
  }

  writeScaffold(plan.files);
  printLines([
    `已写入 ${plan.files.length} 个文件：`,
    ...paths,
    `安装依赖：${installCommand(pm)}`,
    "下一步：在页面里引入该目录下的 ExoAssistant.vue；换肤只改 theme.css 的 CSS 变量。",
  ]);
  return 0;
}

process.exitCode = main(process.argv.slice(2));
