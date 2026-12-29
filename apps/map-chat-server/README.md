# map-chat-server · 对话后端与 MCP host

单进程持有一个共享的 opencode server，把事件流转成浏览器 SSE；提供 `/api/*` 路由、进程内能力运行时（MCP host）与可选语音路由。通常由 `apps/gateway` 导入并挂载，不单独对外监听。

## 路由

- `POST /api/chat`（默认关闭，`EXO_LEGACY_API=1` 开启）：发送消息（`sessionId` + `message`），立即返回，正文与工具轨迹走 SSE。
- `GET /api/events?sessionId=`（默认关闭，同上）：SSE 事件流（`delta` / `tool` / `status` / `done` / `error`）。
- `GET /api/health`：就绪状态（opencode、MCP、语音配置）。
- `POST /api/confirm`（默认关闭，同上）：确认写/破坏性操作；需 `X-Confirm-Session`，token 一次性且与会话绑定，参数逐字一致。
- `GET /api/voice/health`、`POST /api/voice/asr`、`POST /api/voice/tts`：可选语音能力（独立于 opencode 挂载，未配置 Key 时返回 503 或 `configured=false`）。

## 模型配置

模型配置全部来自环境变量 / `.env.local`，按你的 OpenAI 兼容服务填写：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `EXO_BASE_URL` | `http://127.0.0.1:9000/v1` | 兼容接口根地址 |
| `EXO_MODEL` | `your-model` | 模型 ID |
| `EXO_API_KEY` | 空 | 模型令牌（必填；留空启动告警） |
| `EXO_PROVIDER_ID` | `openai` | provider id |
| `EXO_REASONING_EFFORT` | `none` | 可选 `reasoning_effort` |
| `EXO_OPENCODE_BIN_DIR` | 空（走 PATH） | opencode-ai 1.19.x 的 `bin` 目录 |

详细说明见仓库根 [docs/configuration.md](../../docs/configuration.md)。

## 能力与 wiki

- `loadSystemPrompt` / `buildSystemPrompt`：外置模板 `system-prompt.md`（可经 `EXO_SYSTEM_PROMPT_FILE` 覆盖），每轮对话现读；`{{CATALOG}}` 替换为当前能力目录（≤80 条全量平铺，>80 条按本轮原话 top-k 召回）。
- MCP host：默认进程内托管 bridge + runtime + MCP server，只绑 `127.0.0.1` 临时端口；`EXO_MCP_INPROC=0` 可退回 stdio 子进程模式。
- `EXO_MCP_AGGREGATE_CONFIG`：把外部 stdio MCP（如天地图）工具并入同一能力索引，模型仍只看到 `call_capability`。

## 一致性校验

```bash
pnpm check:capabilities
```

校验 `apps/demo/capabilities/cesium/capabilities.json` ↔ wiki ↔ system prompt 能力目录 ↔ 前端注册；漏项、多余、重复、改名残留都会失败并打印文件与 id。

## 依赖版本锁

`@modelcontextprotocol/sdk` 锁 `1.29.0`（不带 `^`），升级需与 `packages/capability-mcp` 同步。
