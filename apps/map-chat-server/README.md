# map-chat-server · 对话操作地图的后端

单进程持有一个共享的 opencode server，把事件流转成浏览器 SSE。模型走本地 Qwen 服务的 `local-qwen/qwen3.5-4b`，
工具只有一个经 MCP 注入的 `exo-cap`（`call_capability`）。与一期的 `chat-server` 只差配置：
MCP 换成 `packages/capability-mcp`、wiki 换成能力 wiki、SYSTEM_PROMPT 换读序与工具名。

## 启动

```bash
pnpm --filter @exoskeleton/map-chat-server dev     # http://127.0.0.1:4098
```

`predev` / `prestart` 会先跑 `gen`：用 `packages/capability-core` 把 `apps/map/capabilities.json`
生成为 `.cap-wiki/`（运行时目录，已 gitignore）。先 `pnpm -r build` 保证 dist 存在（gen 调 cli.js）。

## 一致性校验

```bash
pnpm check:capabilities   # 仓库根；已接入 pnpm test
```

校验真源 JSON ↔ 生成的 wiki ↔ system prompt 能力目录 ↔ `window.exoMap` 注册；漏项、多余、重复、改名残留都会失败并打印文件与 id。`apps/cesium-map` 的独立真源也在同一命令里校验（待实现清单见 `src/check-capabilities.ts` 的 `CESIUM_PENDING`）。

## 配置（全在 `src/opencode.ts`）

| 项 | 值 |
| --- | --- |
| MCP | 默认**进程内托管**：本进程起 bridge（`EXO_WS_PORT=8099`）+ runtime + `StreamableHTTPServerTransport`（无状态，**每请求一套 server+transport**），opencode 以 `type:"remote"` 连 127.0.0.1 随机端口；`EXO_MCP_INPROC=0` 退回 `dist/index.js` 子进程老路，本轮原话经 `EXO_TURN_CONTEXT_FILE` 传给子进程 |
| WIKI_DIR | `apps/map-chat-server/.cap-wiki`（`EXO_WIKI_DIR`） |
| SYSTEM_PROMPT | 外置文件：默认 `apps/map-chat-server/system-prompt.md`，用 `EXO_SYSTEM_PROMPT_FILE` 可指向外部路径（如 `/opt/exoskeleton-chat/system-prompt.md`）；每次 `/api/chat` 现读，不参与打包/编译，改文件即时生效；`{{CATALOG}}` 替换为当前能力索引目录 |
| provider | `local-qwen/qwen3.5-4b`，`chat_template_kwargs.enable_thinking=false` |
| 模型地址 | `EXO_BASE_URL`，默认 `http://127.0.0.1:8090/v1` |
| 监听 / CORS | `EXO_HOST`（默认 `127.0.0.1`）、`EXO_SERVER_PORT`（默认 4098）/ `EXO_CORS_ORIGINS`（默认 5176 + 5177 的 localhost 与 127.0.0.1 四个） |
| opencode bin | `EXO_OPENCODE_BIN_DIR`，默认**空**（靠 PATH）；Windows 演示机设为 opencode v1.19.3 的 `bin` 目录（`…/opencode-ai/bin`） |

> 地址也可以写进仓库根（离线包为包根）的 `.env.local`，进程启动时自动读取；该文件已 gitignore，模板见根目录 `.env.example`。

> `EXO_HOST=0.0.0.0` 才能局域网访问。此时必须配置 `EXO_SERVER_API_KEY`（或回落 `EXO_API_KEY`），
> 否则进程拒绝启动；所有 `/api/*` 请求需带 `X-API-Key: <密钥>`。本机 `127.0.0.1` 行为不变、无需密钥。
> 浏览器前端不内置密钥，局域网演示请走反向代理或调用方显式加头。
>
> 能力桥 WS 跟随 `EXO_HOST` 监听：非本机监听同样强制令牌（握手用 `?token=<密钥>`），并校验 Origin
> （默认只放行本机回环来源，外部页面用 `EXO_WS_ORIGINS` 显式配置）；本机同源页面免令牌。

## HTTP API

`POST /api/chat`、`GET /api/events?sessionId=`、`GET /api/health`（`ready` 看 `mcp["exo-cap"]`），
事件形状与一期 `chat-server` 完全相同（`delta` / `tool` / `status` / `done` / `error`）。

## 语音能力（通义千问）

由 `@exoskeleton/voice-qwen` 提供，Key 只读服务端环境变量，不写进浏览器：

| 路由 | 说明 |
| --- | --- |
| `GET /api/voice/health` | `{provider:"qwen", configured, asrModel, ttsModel, voice, baseUrl}`（不含 Key） |
| `POST /api/voice/asr` | body `{audio: dataURI \| URL, language?, enableItn?}` → `{ok, text, requestId?}`，请求体上限 20MB |
| `POST /api/voice/tts` | body `{text, voice?, languageType?}` → 音频二进制（`audio/wav` 等） |

环境变量：`DASHSCOPE_API_KEY`（必填）、`DASHSCOPE_BASE_URL`（默认 `https://dashscope.aliyuncs.com`）、
`EXO_VOICE_ASR_MODEL`（默认 `qwen3-asr-flash`）、`EXO_VOICE_TTS_MODEL`（默认 `qwen3-tts-flash`）、
`EXO_VOICE_TTS_VOICE`（默认 `Cherry`）、`EXO_VOICE_TIMEOUT_MS`（默认 60000）。
未配置 Key 时 `/api/voice/asr|tts` 返回 503 `VOICE_NOT_CONFIGURED`，`/api/health` 的 `voice.configured=false`。

`POST /api/confirm`：body `{token, params?}`，必须带 `X-Confirm-Session: <sessionId>`；
**token 与触发它的会话绑定**——只有那个会话的头能确认，换会话一律 403。
token 一次性：执行后立即从登记表删除，重放同一个 token 得到 404。
`params` 必须与确认时**逐字一致**：runtime 用 `paramsHash` 校验，不一致返回 `INVALID_TOKEN`。
状态机：缺 token 400 → 缺头 400 → token 未知 404 → 会话不符 403 → 200 返回 `{ok, code, message}`（runtime 的 `CallToolResult` 已折平）。

## 依赖版本锁

`@modelcontextprotocol/sdk` 与 `capability-mcp` 同版本锁死（1.29.0，不带 `^`）：升级必须两边一起升，否则传输层协议对不上。

## 两个必须保留的绕行

1. `spawn("opencode")` 会命中 PATH 前部的旧 V2 CLI，启动前前置 v1.19.3 本体目录。
2. 全局 `opencode.json` 的 V2 `permissions` 让 v1.19.3 校验失败，用 `XDG_CONFIG_HOME` 指向 `.xdg/` 隔离。

细节见 `integration/smoke/sdk-probe/README.md`。
