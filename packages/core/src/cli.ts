#!/usr/bin/env node
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { generate } from "./generate.js";

const { values } = parseArgs({
  options: { spec: { type: "string" }, out: { type: "string" } },
});

if (!values.spec || !values.out) {
  console.error("用法：gen --spec <openapi.json|openapi.yaml> --out <输出目录>");
  process.exit(1);
}

const outDir = resolve(values.out);
const result = await generate(resolve(values.spec), outDir);
console.log(`生成 ${result.domainCount} 个域 / ${result.apiCount} 个接口 → ${outDir}`);
