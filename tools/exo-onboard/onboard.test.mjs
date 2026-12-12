import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import ts from "typescript";
import { buildSpec, renderBridge } from "./onboard.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
const FIXTURE = join(ROOT, "examples/onboard-openapi");
const SPEC_DIST = join(ROOT, "packages/capability-spec/dist/index.js");
const CORE_DIST = join(ROOT, "packages/capability-core/dist/index.js");

const loadFixture = async () => JSON.parse(await readFile(join(FIXTURE, "openapi.json"), "utf8"));

test("OpenAPI → 草稿：id/kind/参数/枚举与 TODO 统计", async () => {
  const { spec, stats } = buildSpec(await loadFixture());
  const byId = new Map(spec.capabilities.map((cap) => [cap.id, cap]));

  assert.equal(spec.name, "工单服务");
  assert.equal(spec.capabilities.length, 5);
  assert.equal(byId.get("get_ticket")?.kind, "readonly");
  assert.equal(byId.get("delete_ticket")?.kind, "destructive");
  assert.equal(byId.get("create_ticket")?.kind, "mutation");

  const id = byId.get("get_ticket")?.params.find((param) => param.name === "id");
  assert.deepEqual(id, { name: "id", type: "number", required: true, description: "工单 id" });

  const priority = byId.get("create_ticket")?.params.find((param) => param.name === "priority");
  assert.deepEqual(priority?.enum, ["low", "normal", "high"]);

  const labels = byId.get("create_ticket")?.params.find((param) => param.name === "labels");
  assert.equal(labels?.type, "string");
  assert.match(labels?.description ?? "", /^TODO: OpenAPI 类型 array/);

  assert.ok(stats.total > 0);
  assert.ok(stats.todo > 0, "样例故意缺描述，必须留下 TODO");
  assert.equal(stats.todo, stats.todos.length);
  assert.ok(stats.inferredRatio > 0 && stats.inferredRatio < 1);
});

test("bridge 模板是合法 TS，且能力接口与草稿 id 一致", async () => {
  const { spec, routes, baseUrl } = buildSpec(await loadFixture());
  const bridge = renderBridge({ app: "onboard-openapi", spec, routes, baseUrl, source: FIXTURE });

  const { diagnostics } = ts.transpileModule(bridge, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    reportDiagnostics: true,
  });
  assert.deepEqual(
    (diagnostics ?? []).map((diagnostic) => diagnostic.messageText),
    [],
  );
  assert.match(bridge, /type: "hello"/);
  assert.match(bridge, /export function connectBridge/);

  // 与 check-capabilities 的 extractInterfaceKeys 同口径：从接口字段提取 id。
  const block = /interface OnboardCapabilities \{([\s\S]*?)\n\}/.exec(bridge)?.[1] ?? "";
  const ids = [...block.matchAll(/^\s*([a-z][a-z0-9_]*)\??\s*:/gm)].map((match) => match[1]);
  assert.deepEqual(
    ids,
    spec.capabilities.map((capability) => capability.id),
  );
});

test("草稿能过 capability-spec 校验并由 capability-core 生成 wiki", async () => {
  const { spec } = buildSpec(await loadFixture());
  const { validateSpec } = await import(pathToFileURL(SPEC_DIST).href);
  const { generate } = await import(pathToFileURL(CORE_DIST).href);

  const checked = validateSpec(spec);
  assert.deepEqual(checked.errors, []);

  const dir = await mkdtemp(join(tmpdir(), "exo-onboard-test-"));
  try {
    const specFile = join(dir, "capabilities.json");
    await writeFile(specFile, JSON.stringify(spec), "utf8");
    const result = await generate(specFile, join(dir, "wiki"));
    assert.equal(result.capabilityCount, spec.capabilities.length);
    assert.ok(result.domainCount >= 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CLI 端到端：生成三份产物并自检通过", async () => {
  const dir = await mkdtemp(join(tmpdir(), "exo-onboard-cli-"));
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [
      join(HERE, "index.mjs"),
      FIXTURE,
      "--out",
      dir,
    ]);
    assert.match(stdout, /结构校验：通过/);
    assert.match(stdout, /下游生成：通过/);

    const report = JSON.parse(await readFile(join(dir, "onboard-report.json"), "utf8"));
    assert.equal(report.capabilities, 5);
    assert.equal(report.fields.todo, report.fields.todos.length);
    const draft = JSON.parse(await readFile(join(dir, "capabilities.json"), "utf8"));
    assert.equal(draft.capabilities.length, 5);
    assert.match(await readFile(join(dir, "bridge.ts"), "utf8"), /connectBridge/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
