#!/usr/bin/env node
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { generate } from "./generate.js";

const { values } = parseArgs({ options: { spec: { type: "string" }, out: { type: "string" } } });

if (!values.spec || !values.out) {
  console.error("用法：gen --spec <capabilities.json> --out <输出目录>");
  process.exit(1);
}

const opts = { spec: resolve(values.spec), out: resolve(values.out) };
try {
  const result = await generate(opts.spec, opts.out);
  console.log(
    `生成 ${result.domainCount} 个域 / ${result.capabilityCount} 个能力 → ${opts.out}（SKILL ${result.skillBytes} 字节）`,
  );
} catch (error: unknown) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
