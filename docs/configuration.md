# 配置说明

优先级：**进程环境变量 > `.env.local` / `.env`（从仓库根或离线包根自动读取）> `exo.config.json` > 内置默认值**。

## 1. 模型与 opencode（必填）

在仓库根复制 `.env.example` 为 `.env.local`，按自己的 OpenAI 兼容服务填写：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `EXO_BASE_URL` | `http://127.0.0.1:9000/v1` | OpenAI 兼容接口根地址，通常以 `/v1` 结尾 |
| `EXO_MODEL` | `your-model` | 模型 ID（由你的服务决定） |
| `EXO_API_KEY` | 空 | 模型服务令牌；留空会启动告警且请求鉴权失败 |
| `EXO_PROVIDER_ID` | `openai` | opencode 内部的 provider id |
| `EXO_REASONING_EFFORT` | `none` | 可选，传给兼容服务的 `reasoning_effort`；留空不发送 |
| `EXO_DISABLE_THINKING` | `0` | 设为 `1` 时发送 `chat_template_kwargs.enable_thinking=false` |
| `EXO_OPENCODE_BIN_DIR` | 空（走 PATH） | opencode-ai 1.19.x 的 `bin` 目录 |
| `EXO_OPENCODE_MIN_VERSION` | `1.19.3` | 低于此版本拒绝启动；v2 也会被拒绝 |
| `EXO_SYSTEM_PROMPT_FILE` | `apps/map-chat-server/system-prompt.md` | 外置系统提示词模板（含 `{{CATALOG}}`） |

## 2. 服务与端口

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `EXO_PORT` | `4097` | 唯一对外端口 |
| `EXO_HOST` | `127.0.0.1` | 监听地址；非回环必须配置 API Key |
| `EXO_SERVER_API_KEY` | 空 | 对外监听时 `/api/*` 的 `X-API-Key` 校验密钥 |
| `EXO_WS_HOST` / `EXO_WS_ORIGINS` | 复用 `EXO_HOST` / 仅本机回环 | 能力桥 WS 监听与 Origin 白名单 |
| `EXO_WEB_CHAT_DIR` / `EXO_WEB_MAP_DIR` | `apps/demo/dist` | Demo 静态产物目录 |
| `EXO_CORS_ORIGINS` | 本机开发端口 | 旧 `/api/*` 允许的 CORS 来源 |

## 3. 安全、审计与能力

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `EXO_AGUI` | 开 | 设为 `0/false/off` 关闭 `/agui*` |
| `EXO_REGISTRY_MODE` | `descriptor` | `legacy` 只读旧式单份 spec |
| `EXO_REGISTRY_FILES` / `EXO_REGISTRY_DIRS` | `exo.config.json` 中配置 | 额外 descriptor 文件或目录 |
| `EXO_REGISTRY_RELOAD` | 关 | 设为 `1` 开放本机 `POST /api/registry/reload`（opencode 白名单仍需重启才完整生效） |
| `EXO_POLICY_MODE` | `v2` | `legacy` 退回按 `kind` 判定 |
| `EXO_RATE_LIMIT_PER_MIN` | 120 | 能力调用限流（0 = 关闭） |
| `EXO_CONFIRM_TTL_MS` | 8000 | 旧 `/api/confirm` token TTL |
| `EXO_AUDIT_DIR` | `.audit` | 审计 JSONL 目录 |
| `EXO_AUDIT_RETENTION_DAYS` | 90 | 审计保留天数 |
| `EXO_AUDIT_FAIL_OPEN` | 关 | 设为 `1` 时审计写失败不阻断调用（仅紧急恢复） |
| `EXO_MCP_AGGREGATE_CONFIG` | 空 | 外部 stdio MCP 聚合配置 JSON 路径（如天地图） |
| `TIANDITU_API_KEY` | 空 | 天地图 MCP 工具的 API Key |

## 4. 语音（实时语音 loop）

浏览器固定连网关 `/voice` WebSocket（EXO Voice Protocol），底层语音实现通过服务端 adapter 接入；当前提供千问 adapter（批量 ASR/TTS），后续接豆包/自建实时模型只需新增 adapter，不改前端协议。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `EXO_VOICE_PROVIDER` | `qwen` | 服务端语音 adapter；当前实现 `qwen` |
| `DASHSCOPE_API_KEY` / `QWEN_VOICE_API_KEY` | 空 | 语音服务密钥；留空时 `/voice` 的 `session.ready.configured=false`，页面禁用语音按钮 |
| `DASHSCOPE_BASE_URL` / `EXO_VOICE_BASE_URL` | `https://dashscope.aliyuncs.com` | 千问默认端点根地址 |
| `EXO_VOICE_ASR_URL` / `EXO_VOICE_TTS_URL` | 空（走 DashScope） | 自建 ASR/TTS 服务完整端点 URL |
| `EXO_VOICE_ASR_MODEL` / `EXO_VOICE_TTS_MODEL` / `EXO_VOICE_TTS_VOICE` | `qwen3-asr-flash` / `qwen3-tts-flash` / `Cherry` | 语音模型与音色 |

语音交互规则：任务执行中普通说话进入队列不打断；明确说“停下/取消/别说了”或点“打断”才取消当前任务、清队列并停播；TTS 播报时用户一开口即停播报并进入聆听。旧 `/api/voice/*` 接口仍保留可用。

## 5. `exo.config.json`

仓库根配置文件包含 `gateway`（端口/静态目录）、`registry`（descriptor 文件列表）、`capabilities`（specFile / wikiDir）、`opencode`（binDir / dataDir / configDir）等。环境变量可覆盖其中的主要字段。
