// 真实 dist + gen-auto wiki + 真实 newapi 的端到端协议探针
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

const proc = spawn("node", [path.join(ROOT, "packages/mcp/dist/index.js")], {
  env: {
    ...process.env,
    EXO_BASE_URL: process.env.NEWAPI_BASE_URL ?? "http://127.0.0.1:9000",
    EXO_WIKI_DIR: path.join(ROOT, "integration/fixtures/gen-auto"),
    EXO_AUTH_TYPE: "none",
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

await rpc(1, "initialize", { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "newapi-probe", version: "0" } });
proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

const cases = [
  ["A 按 id 调用（模型从 _api-index 找到 get__api_status）", { id: "get__api_status" }],
  ["B 无 id + 白名单 path（GET /api/status）", { method: "GET", path: "/api/status" }],
];

for (const [label, args] of cases) {
  const t0 = Date.now();
  const res = await call(label, args);
  const ms = Date.now() - t0;
  const text = res.result?.content?.[0]?.text ?? JSON.stringify(res);
  console.log(`\n### ${label}`);
  console.log("arguments:", JSON.stringify(args));
  console.log(`isError: ${res.result?.isError ?? false} | 耗时: ${ms}ms`);
  console.log("响应:", text.slice(0, 400).replace(/\n/g, "\\n"));
}

proc.kill();
