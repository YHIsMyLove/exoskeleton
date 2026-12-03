# chat-server · 对话操作 newapi 的后端

单进程持有一个 **共享的 opencode server**（进程启动时 `createOpencode` 一次），把 opencode 的事件流按会话过滤后转成浏览器 SSE。模型走本地 Qwen 服务的 `qwen166/qwen3.5-4b`，工具只有一个经 MCP 注入的 `exo`（`call_api`）。

## 配置（环境变量）

地址没有内置默认值，启动前必须设置（或在仓库根 `cp .env.example .env.local` 后填写，进程会自动读取）：

| 变量 | 含义 |
| --- | --- |
| `QWEN_BASE_URL` | OpenAI 兼容模型服务根，如 `http://127.0.0.1:8090/v1` |
| `NEWAPI_BASE_URL` | newapi 后台地址，如 `http://127.0.0.1:9000` |
| `OPENCODE_BIN` | opencode v1.19.3 的 `bin` 目录（含 `opencode` 可执行文件），会前置到 PATH |

## 启动

```bash
# 依赖 packages/mcp/dist/index.js（先 pnpm -r build）
pnpm --filter @exoskeleton/chat-server dev     # 或 build 后 node dist/index.js
```

固定 `127.0.0.1:4097`；`CHAT_PORT` 可覆盖。

## HTTP API

| 方法与路径 | 说明 |
| --- | --- |
| `POST /api/chat` | body `{sessionId?, message, token?}`；无 sessionId 则新建会话。立即返回 `{sessionId}`，正文走 SSE |
| `GET /api/events?sessionId=` | SSE。事件：`delta`（正文增量）、`tool`（工具段落）、`status`、`done`、`error` |
| `GET /api/health` | `ready` 看 `mcp.exo` 是否 connected；非 ready 返回 503 |

CORS 只放行 `http://localhost:5174` / `http://127.0.0.1:5174`。

## 只读边界（本轮）

- `token` 只做**打码回显**（`sk-***345`），不写盘、不进日志、不注入 MCP，写操作未启用。
- `pricing` 等少数接口在 newapi 上本身要求鉴权，会返回 401——这是服务端配置，不是 bug。

## 两个必须保留的绕行

1. `spawn("opencode")` 会命中 PATH 前部的旧 V2 CLI，启动前用 `OPENCODE_BIN` 指向 opencode v1.19.3 的 `bin` 目录，服务会把它前置到 PATH。
2. 全局 `opencode.json` 的 V2 `permissions` 让 v1.19.3 校验失败，用 `XDG_CONFIG_HOME` 指向本目录 `.xdg/`（已在 `.gitignore` 忽略）隔离；注入配置里不使用 `permissions` 字段。

细节与实测记录见 `integration/smoke/sdk-probe/README.md`。
