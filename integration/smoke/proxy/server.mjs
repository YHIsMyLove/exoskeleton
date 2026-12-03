// 观察用反向代理：把 opencode 的模型请求原样转发到 UPSTREAM（默认本机 8090），并把请求体落到 jsonl
// 目的：确认 opencode 到底有没有把 chat_template_kwargs / tools 发出去
import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const PORT = 18090;
const UPSTREAM = process.env.UPSTREAM ?? "http://127.0.0.1:8090";
const LOG = path.join(import.meta.dirname, "..", "logs", "model-requests.jsonl");
const LOG_RESP = path.join(import.meta.dirname, "..", "logs", "model-responses.jsonl");
const LOG_FULL = path.join(import.meta.dirname, "..", "logs", "tools-schema.jsonl");
const INJECT = process.env.INJECT_THINKING === "1";

const server = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", async () => {
    let raw = Buffer.concat(chunks).toString("utf8");
    let body = raw;
    try {
      if (raw) {
        const parsed = JSON.parse(raw);
        const summary = {
          t: new Date().toISOString(),
          path: req.url,
          model: parsed.model,
          stream: parsed.stream,
          toolCount: Array.isArray(parsed.tools) ? parsed.tools.length : 0,
          toolNames: (parsed.tools ?? []).map((t) => t?.function?.name),
          toolsFull: fs.existsSync(LOG_FULL) ? undefined : (parsed.tools ?? []),
          chat_template_kwargs: parsed.chat_template_kwargs ?? null,
          enable_thinking: parsed.enable_thinking ?? null,
          messages: (parsed.messages ?? []).map((m) => ({
            role: m.role,
            len: typeof m.content === "string" ? m.content.length : JSON.stringify(m.content ?? "").length,
            head: (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "")).slice(0, 300),
            tool_calls: m.tool_calls ?? undefined,
          })),
        };
        fs.appendFileSync(LOG, JSON.stringify(summary) + "\n");
        fs.appendFileSync(LOG, JSON.stringify({ t: summary.t, fullBodyBytes: raw.length }) + "\n");
        if (INJECT && !parsed.chat_template_kwargs) {
          parsed.chat_template_kwargs = { enable_thinking: false };
          body = JSON.stringify(parsed);
        }
      }
    } catch (e) {
      fs.appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), parseError: String(e), raw: raw.slice(0, 500) }) + "\n");
    }

    const upstream = new URL(req.url, UPSTREAM);
    const headers = { ...req.headers, host: upstream.host };
    delete headers["content-length"];
    const proxyReq = http.request(
      upstream,
      { method: req.method, headers },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        let acc = "";
        up.on("data", (chunk) => {
          acc += chunk.toString("utf8");
          res.write(chunk);
        });
        up.on("end", () => {
          res.end();
          fs.appendFileSync(LOG_RESP, JSON.stringify({ t: new Date().toISOString(), path: req.url, raw: acc.slice(0, 12000) }) + "\n");
        });
      },
    );
    proxyReq.on("error", (e) => {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String(e) }));
    });
    proxyReq.end(body);
  });
});

server.listen(PORT, "127.0.0.1", () => console.log(`[proxy] 127.0.0.1:${PORT} -> ${UPSTREAM} inject=${INJECT}`));

