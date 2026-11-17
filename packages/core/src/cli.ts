#!/usr/bin/env node
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { type GenerateMode, generate } from "./generate.js";

const MODES: readonly GenerateMode[] = ["auto", "flat", "tree"];

const { values } = parseArgs({
  options: {
    spec: { type: "string" },
    out: { type: "string" },
    mode: { type: "string" },
  },
});

if (!values.spec || !values.out) {
  console.error(
    "用法：gen --spec <openapi.json|openapi.yaml> --out <输出目录> [--mode auto|flat|tree]",
  );
  process.exit(1);
}

const mode = (values.mode ?? "auto") as GenerateMode;
if (!MODES.includes(mode)) {
  console.error(`--mode 只能是 ${MODES.join(" | ")}`);
  process.exit(1);
}

const outDir = resolve(values.out);
try {
  const result = await generate(resolve(values.spec), outDir, { mode });
  console.log(
    `[${result.mode}] 生成 ${result.domainCount} 个域 / ${result.apiCount} 个接口 → ${outDir}`,
  );
  // 300 接口也放行，只把产物大小报出来，让调用方自己判断
  if (result.sizeBytes !== undefined) {
    console.log(`flat 产物 ${result.sizeBytes} 字节（api-index.md ${result.apiIndexBytes} 字节）`);
  }
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
