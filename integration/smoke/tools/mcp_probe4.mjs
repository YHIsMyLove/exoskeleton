// 终验：候选 id 文案 + 耗时 + 向后兼容（真实 dist，非 shim）
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const MOCK_LOG = path.join(ROOT, "integration/smoke/logs/mock-requests.jsonl");
const count = () => (fs.existsSync(MOCK_LOG) ? fs.readFileSync(MOCK_LOG, "utf8").trim().split("\n").filter(Boolean).length : 0);

const proc = spawn("node", [path.join(ROOT, "packages/mcp/dist/index.js")], {
  env: {
    ...process.env,
    EXO_BASE_URL: "http://127.0.0.1:18081",
    EXO_WIKI_DIR: path.join(ROOT, "integration/smoke/artifacts/flat"),
  },
  stdio: ["pipe", "pipe", "pipe"],
});

let buf = "";
const pending = new Map();
proc.stdout.on("data", (c) => {
  buf += c.toString();
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
  }
});
proc.stderr.on("data", (c) => process.stderr.write("[mcp] " + c.toString()));

const rpc = (id, method, params) =>
  new Promise((resolve) => {
    pending.set(id, resolve);
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
const call = (id, args) => rpc(id, "tools/call", { name: "call_api", arguments: args });

await rpc(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "probe", version: "0" } });
proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

const cases = [
  ["②a 臆造 id", { id: "image_task_status_query" }],
  ["②b 臆造 path（无 id）", { method: "GET", path: "/api/image/task/status/query" }],
  ["③a 白名单内无 id", { method: "GET", path: "/gaeaAI/AI/tasks/operation/ImageTaskStatusQuery/{task_id}", pathParams: { task_id: "abc123" } }],
  ["③b 带 id", { id: "proxy_tasks_operation_ImageTaskStatusQuery", pathParams: { task_id: "abc123" } }],
];

for (const [label, args] of cases) {
  const before = count();
  const t0 = Date.now();
  const res = await call(label, args);
  const ms = Date.now() - t0;
  const text = res.result?.content?.[0]?.text ?? JSON.stringify(res);
  console.log(`\n### ${label}`);
  console.log("arguments:", JSON.stringify(args, null, 0));
  console.log(`isError: ${res.result?.isError ?? false} | 耗时: ${ms}ms | mock 增量: ${count() - before}`);
  console.log("文案:", text.slice(0, 320).replace(/\n/g, "\\n"));
}

proc.kill();
