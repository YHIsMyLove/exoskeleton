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
| `EXO_LEGACY_API` | 关 | 旧对话接口 `/api/chat` / `/api/events` / `/api/confirm`；设为 `1/true` 开启（也可在 `exo.config.json` 用 `server.legacyApi: true`）。默认关闭时不启动常驻事件流，前端统一走 `/agui` |
| `EXO_REGISTRY_MODE` | `descriptor` | `legacy` 只读旧式单份 spec；也可在 `exo.config.json` 用 `registry.mode` 配置，env 优先 |
| `EXO_REGISTRY_FILES` / `EXO_REGISTRY_DIRS` | `exo.config.json` 中配置 | 额外 descriptor 文件或目录 |
| `EXO_REGISTRY_RELOAD` | 关 | 设为 `1` 开放本机 `POST /api/registry/reload`（opencode 白名单仍需重启才完整生效） |
| `EXO_POLICY_MODE` | `v2` | `legacy` 退回按 `kind` 判定 |
| `EXO_RATE_LIMIT_PER_MINUTE` | 60 | 主链每会话每分钟能力调用上限（0 = 关闭）；默认只启用这一套限流 |
| `EXO_RATE_LIMIT_PER_MIN` | 0（关） | 可选的第二套按能力 id 限流；默认关闭，显式设置为正数才启用（0 = 不限） |
| `EXO_CONFIRM_TTL_MS` | 120000 | 能力确认 token TTL（一次性，默认 120s，足够人工阅读并点击确认） |
| `EXO_TURN_GATE` | `off` | 本轮检索白名单闸门；默认关闭，索引内能力均可调用（只读直通、写操作仍需确认）；设为 `search` 才按用户原话关键词收紧 |
| `EXO_AUDIT_DIR` | `.audit` | 网关审计 JSONL 目录（按 UTC 日切） |
| `EXO_AUDIT_RETENTION_DAYS` | 90 | 审计保留天数 |
| `EXO_AUDIT_LOG` | 空 | 仅独立运行 `capability-mcp` 时的旧式单文件审计路径；留空写 stderr（单端口网关不使用） |
| `EXO_AUDIT_FAIL_OPEN` | 关 | 设为 `1` 时审计写失败不阻断调用（仅紧急恢复） |
| `EXO_MCP_AGGREGATE_CONFIG` | 空 | 外部 stdio MCP 聚合配置 JSON 路径（如天地图）；离线包根有 `mcp-aggregate.example.json`） |
| `TIANDITU_API_KEY` | 空 | 天地图 MCP 工具的 API Key |
| `EXO_TDT_TK` | 空 | Demo 三维底图（天地图影像 `img_w` + 注记 `cia_w`）的浏览器端 Key；网关响应 `/config.js` 时注入 `window.__EXO_CONFIG__.tiandituTk`，不入库；缺省时回退内置网格底图 |

## 4. 语音（实时语音 loop）

浏览器固定连网关 `/voice` WebSocket（EXO Voice Protocol），底层语音实现由 `@exoskeleton/voice-runtime` 按外部环境变量解析，**网关不直接装配任何具体语音厂商**——与大模型接入方式一致：provider / 端点 / 模型 / 密钥全部来自外部配置。当前内置 `qwen`（含 `dashscope` 别名）provider，也可通过 `EXO_VOICE_ADAPTER_MODULE` 或 `registerVoiceAdapter()` 注入任意实现，不改前端协议与 `/voice` 编排。详见 `packages/voice-runtime/README.md`。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `EXO_VOICE_PROVIDER` | `qwen` | 已注册 provider id（`qwen` / `dashscope`） |
| `EXO_VOICE_ADAPTER_MODULE` | 空 | 外部 adapter 模块路径或 npm 包名（导出 `createVoiceAdapter(env)`）；设置后优先于 provider |
| `EXO_VOICE_API_KEY` | 空 | 语音服务密钥（兼容 `DASHSCOPE_API_KEY` / `QWEN_VOICE_API_KEY` / `QWEN_API_KEY`）；留空时 `/voice` 的 `session.ready.configured=false`，页面禁用语音按钮 |
| `EXO_VOICE_BASE_URL` | `https://dashscope.aliyuncs.com` | 端点根地址（兼容 `DASHSCOPE_BASE_URL`） |
| `EXO_VOICE_ASR_URL` / `EXO_VOICE_TTS_URL` | 空（按 baseUrl 推导） | 自建或任意 OpenAI 兼容 ASR/TTS 完整端点 |
| `EXO_VOICE_ASR_MODEL` / `EXO_VOICE_TTS_MODEL` / `EXO_VOICE_TTS_VOICE` | `qwen3-asr-flash` / `qwen3-tts-flash` / `Cherry` | 语音模型与音色 |
| `EXO_VOICE_TIMEOUT_MS` | `60000` | 单次语音请求超时 |
| `EXO_VOICE_ASR_REALTIME` | `1`（开） | 设为 `0` 关闭 Qwen-ASR-Realtime 流式转写，退回整段转写（也无 `asr.partial` 实时字幕） |
| `EXO_VOICE_ASR_REALTIME_MODEL` | `qwen3-asr-flash-realtime` | 流式识别模型 |
| `EXO_VOICE_ASR_REALTIME_URL` | 按 `EXO_VOICE_BASE_URL` 推导 | 覆盖实时转写 WebSocket 地址（`ws(s)://<host>/api-ws/v1/realtime`） |

**语音交互规则**：
- 本地静音断句 **450ms**（`useVoiceLoop` 的 `silenceMs`），收句后把整句一次性交给模型（不按 `asr.partial` 提前送模型，避免改口导致误执行）；`asr.partial` 只用于实时字幕。
- 流式 ASR（千问 Realtime WS）在说话期间持续返回 partial，断句 `finish` 后取最终文本；无文本/报错/超时自动回退到整段 `transcribe`。
- TTS 按句流水线播报：模型流式输出按句（`splitSpeechSentences`）切分，逐句 `tts.speak` 并预取下一句，当前句音频到达即播放；某句无音频/报错/超时（默认 15s）跳过继续；不改变音色语速。
- 任务执行中普通说话：**latest-wins，不排队**——开口即中止旧 run、立即执行新话，不保留任何待办；明确说“停下/取消/别说了”（须句首命中）或点“打断”取消当前 run、清待办并停播，句后带新命令（“停下，定位到北京”）先打断再执行剩余指令；TTS 播报时用户一开口即停播报（播报期 VAD 阈值 0.06 防回声）并进入聆听；打断/线程切换后，旧代际的迟到识别与旧回复不再播报。
- 等待审批（`awaiting-approval` 且有 pending 审批）时，语音说“确认”执行该审批、“取消”拒绝（先于打断意图判定）；进入等待审批时会主动播报审批内容与提示。
- `/api/voice/health|asr|tts` 与 `/voice` WS 均不依赖 opencode：即使模型进程未就绪，语音路由仍可用。

## 5. `exo.config.json`

仓库根配置文件包含 `gateway`（端口/静态目录）、`server`（port / host / corsOrigins / legacyApi）、`registry`（mode / files / dirs / reload）、`capabilities`（specFile / wikiDir）、`opencode`（binDir / dataDir / configDir）等。环境变量可覆盖其中的主要字段（包括 `registry.mode` 与 `server.legacyApi`）。

## 6. 运行期行为

- `EXO_LEGACY_API` 关闭时，`/api/chat` / `/api/events` / `/api/confirm` 返回 404（提示用 `EXO_LEGACY_API=1` 开启），且不启动 SSE Hub 与确认 token 登记两条常驻事件流；`/api/health` 与 `/api/voice/*` 保持可用。
- opencode 的 git 快照已关闭（`snapshot: false`）：减少每步 git 开销，避免并发调用时 `.git/index.lock` 冲突。
- 审批与并发：同一时刻只有一个 Agent run 占用模型执行窗口，新 run 中止旧 run、不排队（最新优先）；工具运行时默认对索引内能力开放，只读直通、写操作确认、破坏性回执，并用请求级上下文隔离审计归属；审批通过后把真实执行结果回写同一个 opencode 会话由模型总结，自动审批（跳过确认）在审计中标记为 `:auto`。
- 本地线程列表：`/agui/threads` 与 `/agui/threads/clear` 按本地单用户放开（`threads.access: "open"`），不再返回 403；若未来对外多用户部署，应改为 `identifyUser` 并保留 owner 访问控制。
- 外部 MCP 聚合：`.env.local` 设 `EXO_MCP_AGGREGATE_CONFIG=mcp-aggregate.json` 与 `TIANDITU_API_KEY`，并把离线包根的 `mcp-aggregate.example.json` 复制为 `mcp-aggregate.json`（`args` 的相对路径按启动目录解析；`capabilitiesFile` 可选、相对配置文件目录解析，用于把 MCP 工具以中文名称/说明/参数并入能力目录与 `call_capability` 索引）。
