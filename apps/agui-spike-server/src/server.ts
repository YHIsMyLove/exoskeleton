import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadSpec } from "@exoskeleton/capability-spec";
import { runAgent, type AgentDeps } from "./agent.js";
import { createApprovalStore } from "./approvals.js";
import { createAuditLog } from "./audit.js";
import { createMapState } from "./map-state.js";
import type { RunAgentInput } from "./types.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const BODY_LIMIT = 1024 * 1024;

export type SpikeServerOptions = {
  specPath?: string;
  auditFile?: string;
  delayMs?: number;
  host?: string;
  port?: number;
};

export type SpikeServer = {
  deps: AgentDeps;
  port: number;
  close: () => Promise<void>;
};

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (chunk: Buffer) => {
      data += chunk.toString("utf8");
      if (data.length > BODY_LIMIT) reject(new Error("请求体过大"));
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

function cors(res: http.ServerResponse): void {
  // 本地 spike：允许任意来源直连；生产由 CopilotKit Runtime 同源反代。
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-headers", "content-type, accept");
  res.setHeader("access-control-allow-methods", "GET, POST, OPTIONS");
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function streamRun(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  input: RunAgentInput,
  deps: AgentDeps,
): Promise<void> {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  let closed = false;
  req.on("close", () => {
    closed = true;
  });
  try {
    for await (const event of runAgent(input, deps)) {
      if (closed || res.destroyed) return;
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    }
    res.end();
  } catch (error) {
    if (closed || res.destroyed) return;
    const message = error instanceof Error ? error.message : String(error);
    res.write(`data: ${JSON.stringify({ type: "RUN_ERROR", message, code: "SPIKE_ERROR" })}\n\n`);
    res.end();
  }
}

export async function startSpikeServer(options: SpikeServerOptions = {}): Promise<SpikeServer> {
  const specPath = options.specPath ?? path.join(ROOT, "apps/map/capabilities.json");
  const loaded = loadSpec(specPath);
  if (!loaded.ok) throw new Error(`能力清单加载失败：\n${loaded.errors.join("\n")}`);

  const deps: AgentDeps = {
    spec: loaded.spec,
    state: createMapState(),
    approvals: createApprovalStore(),
    audit: createAuditLog(
      options.auditFile ?? path.join(ROOT, "apps/agui-spike-server/.audit/audit.jsonl"),
    ),
    delayMs: options.delayMs ?? 12,
  };

  const server = http.createServer(async (req, res) => {
    cors(res);
    if (req.method === "OPTIONS") {
      res.writeHead(204).end();
      return;
    }

    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
    try {
      if (url.pathname === "/health" && req.method === "GET") {
        json(res, 200, {
          ok: true,
          capabilities: deps.spec.capabilities.length,
          pendingApprovals: deps.approvals.size(),
        });
        return;
      }
      if (url.pathname === "/audit" && req.method === "GET") {
        json(res, 200, { entries: deps.audit.list() });
        return;
      }
      if (url.pathname === "/state" && req.method === "GET") {
        json(res, 200, deps.state);
        return;
      }
      if (url.pathname === "/agui" && req.method === "POST") {
        let input: RunAgentInput;
        try {
          input = JSON.parse((await readBody(req)) || "{}") as RunAgentInput;
        } catch {
          json(res, 400, { error: "请求体不是合法 JSON" });
          return;
        }
        await streamRun(req, res, input, deps);
        return;
      }
      json(res, 404, { error: "未知路由" });
    } catch (error) {
      json(res, 500, { error: error instanceof Error ? error.message : String(error) });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 4099, options.host ?? "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : (options.port ?? 4099);

  return {
    deps,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}
