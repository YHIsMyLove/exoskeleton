# map-chat-server · 对话操作地图的后端

单进程持有一个共享的 opencode server，把事件流转成浏览器 SSE。模型走 本机的 `local-qwen/qwen3.5-4b`，
工具只有一个经 MCP 注入的 `exo-cap`（`call_capability`）。与一期的 `chat-server` 只差配置：
MCP 换成 `packages/capability-mcp`、wiki 换成能力 wiki、SYSTEM_PROMPT 换读序与工具名。

## 启动

```bash
pnpm --filter @exoskeleton/map-chat-server dev     # http://127.0.0.1:4098
```

`predev` / `prestart` 会先跑 `gen`：用 `packages/capability-core` 把 `apps/map/capabilities.json`
生成为 `.cap-wiki/`（运行时目录，已 gitignore）。先 `pnpm -r build` 保证 dist 存在（gen 调 cli.js）。

## 配置（全在 `src/opencode.ts`）

| 项 | 值 |
| --- | --- |
| MCP | `packages/capability-mcp/dist/index.js`，env `EXO_CAPABILITY_INDEX=.cap-wiki/_capability-index.json`、`EXO_WS_PORT=8099` |
| WIKI_DIR | `apps/map-chat-server/.cap-wiki` |
| SYSTEM_PROMPT | 写明 wiki 绝对路径 + 读序 SKILL→index→domains→apis + 工具名 `call_capability` |
| provider | `local-qwen/qwen3.5-4b`，`chat_template_kwargs.enable_thinking=false` |
| 端口 / CORS | 4098 / 只放行 `localhost:5176` 与 `127.0.0.1:5176` |

## HTTP API

`POST /api/chat`、`GET /api/events?sessionId=`、`GET /api/health`（`ready` 看 `mcp["exo-cap"]`），
事件形状与一期 `chat-server` 完全相同（`delta` / `tool` / `status` / `done` / `error`）。

## 两个必须保留的绕行

1. `spawn("opencode")` 会命中 PATH 前部的旧 V2 CLI，启动前前置 v1.19.3 本体目录。
2. 全局 `opencode.json` 的 V2 `permissions` 让 v1.19.3 校验失败，用 `XDG_CONFIG_HOME` 指向 `.xdg/` 隔离。

细节见 `integration/smoke/sdk-probe/README.md`。
