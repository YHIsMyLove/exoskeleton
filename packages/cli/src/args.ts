/**
 * 参数解析：无第三方依赖，便于 pnpm dlx 直接跑。
 * 主命令 `add ui`；`init` 是同义别名（保留旧入口，不在文档主推）。
 */
export interface AddUiOptions {
  command: "add-ui" | "init";
  framework: "vue";
  dir: string;
  dryRun: boolean;
  force: boolean;
}

export type ParseResult =
  | { kind: "help" }
  | { kind: "run"; options: AddUiOptions }
  | { kind: "error"; message: string };

const DEFAULT_DIR = "src/exo-ui";

function takeValue(argv: string[], index: number, flag: string): { value: string; next: number } {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new Error(`${flag} 需要一个值`);
  }
  return { value, next: index + 2 };
}

export function parseArgs(argv: string[]): ParseResult {
  const [first, second, ...rest] = argv;
  if (first === undefined || first === "--help" || first === "-h") return { kind: "help" };
  if (first === "add" && second === "--help") return { kind: "help" };
  if (first === "add" && second !== "ui") {
    return { kind: "error", message: "只支持 `add ui`" };
  }
  if (first !== "add" && first !== "init") {
    return { kind: "error", message: `未知命令：${first}` };
  }

  const flags = first === "add" ? rest : [second, ...rest].filter((item) => item !== undefined);
  let framework = "vue";
  let dir = DEFAULT_DIR;
  let dryRun = false;
  let force = false;

  for (let index = 0; index < flags.length; ) {
    const flag = flags[index] as string;
    if (flag === "--dry-run") {
      dryRun = true;
      index += 1;
      continue;
    }
    if (flag === "--force") {
      force = true;
      index += 1;
      continue;
    }
    if (flag === "--framework" || flag === "--dir") {
      try {
        const taken = takeValue(flags, index, flag);
        if (flag === "--framework") framework = taken.value;
        else dir = taken.value;
        index = taken.next;
      } catch (error) {
        return { kind: "error", message: error instanceof Error ? error.message : String(error) };
      }
      continue;
    }
    if (flag === "--help" || flag === "-h") return { kind: "help" };
    return { kind: "error", message: `未知参数：${flag}` };
  }

  if (framework !== "vue") {
    return {
      kind: "error",
      message:
        framework === "angular"
          ? "Angular 未验证，本期不交付 ui-angular；请使用 --framework vue"
          : `未支持的框架：${framework}（当前只交付 vue）`,
    };
  }
  if (dir.trim() === "") return { kind: "error", message: "--dir 不能为空" };

  return {
    kind: "run",
    options: { command: first === "add" ? "add-ui" : "init", framework: "vue", dir, dryRun, force },
  };
}

export const HELP = `用法：
  exo add ui [--framework vue] [--dir <目录>] [--dry-run] [--force]

说明：
  把 ExoAssistant 自研外壳脚手架复制到你的项目；核心逻辑来自 @exoskeleton/ui-vue（CopilotKit 内盒）。
  同目录已有同名文件时默认停下；--force 才覆盖。--dry-run 只列文件，不写盘。
  Angular 未验证，本期不交付。

示例：
  pnpm dlx @exoskeleton/cli add ui --framework vue --dir src/exo-ui
  pnpm dlx @exoskeleton/cli add ui --framework vue --dir src/exo-ui --dry-run
`;
