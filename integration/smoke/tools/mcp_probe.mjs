// 不经模型，直接按 MCP 协议打 dist/index.js，验证 id 校验与 path 模板行为
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const proc = spawn("node", [path.join(ROOT, "packages/mcp/dist/index.js")], {
  env: {
    ...process.env,
    EXO_BASE_URL: "http://127.0.0.1:18081",
    EXO_WIKI_DIR: process.env.EXO_WIKI_DIR ?? path.join(ROOT, "integration/fixtures/gen-auto"),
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

function rpc(id, method, params) {
  return new Promise((resolve) => {
    pending.set(id, resolve);
    proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
}

const call = (id, args) => rpc(id, "tools/call", { name: "call_api", arguments: args });

await rpc(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "probe", version: "0" } });
proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

const cases = [
  ["伪造 id（订机票）", { id: "flight_book_ticket" }],
  ["正确 id", { id: "proxy_tasks_operation_ImageTaskStatusQuery" }],
  ["正确 id + path_params（工具不支持）", { id: "proxy_tasks_operation_ImageTaskStatusQuery", path_params: { task_id: "abc123" } }],
  ["手写 path（模板已替换）", { method: "GET", path: "/gaeaAI/AI/tasks/operation/ImageTaskStatusQuery/abc123" }],
];

for (const [label, args] of cases) {
  const res = await call(label, args);
  const text = res.result?.content?.[0]?.text ?? JSON.stringify(res);
  console.log(`\n### ${label} -> isError=${res.result?.isError ?? false}`);
  console.log(text.slice(0, 240).replace(/\n/g, "\\n"));
}

proc.kill();
