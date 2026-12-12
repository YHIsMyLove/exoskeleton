import { startSpikeServer } from "./server.js";

const port = Number(process.env.EXO_AGUI_PORT ?? 4099);
const host = process.env.EXO_AGUI_HOST ?? "127.0.0.1";

const server = await startSpikeServer({
  port,
  host,
  specPath: process.env.EXO_AGUI_SPEC,
  auditFile: process.env.EXO_AGUI_AUDIT,
});

console.log(`[agui-spike] http://${host}:${server.port}/agui`);
console.log(`[agui-spike] health http://${host}:${server.port}/health`);
console.log(`[agui-spike] audit  http://${host}:${server.port}/audit`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void server.close().then(() => process.exit(0));
  });
}
