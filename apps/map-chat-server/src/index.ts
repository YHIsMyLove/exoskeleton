/**
 * 旧启动入口（EXO_LEGACY_LAUNCH=1 或直接 `pnpm start`）：
 * 单进程、旧端口（EXO_SERVER_PORT / server.port，默认 4098）+ 旧 WS 端口 8099。
 * 单端口模式走 apps/gateway，这里只保留回滚路径。
 */
import http from "node:http";
import { createChatApp } from "./app.js";
import { APP, readModel, startOpencode } from "./opencode.js";

const opencode = await startOpencode();
// 旧多端口壳只服务旧对话接口（前端与回滚路径），必须显式开启。
const app = await createChatApp(opencode, { legacyApi: true });
const server = http.createServer(app.handler);

server.listen(APP.serverPort, APP.host, () => {
  const model = readModel();
  console.log(`[map-chat-server] http://${APP.host}:${APP.serverPort}`);
  console.log(`[map-chat-server] opencode ${opencode.url} · ${model.providerID}/${model.modelID}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    console.log(`[map-chat-server] ${signal} 收到，关闭中`);
    // opencode 子进程不关就会变成孤儿继续占端口，必须和 HTTP server 一起收。
    server.close(() => process.exit(0));
    opencode.close();
  });
}
