# 部署说明

## 1. 目标形态

一个 `exo-gateway` 进程、一个监听端口（默认 `4097`），同时服务：

| 路径 | 内容 |
| --- | --- |
| `/` | 统一 Demo 静态页（`apps/demo/dist`，对应生产包 `web/demo`） |
| `/api/*` | 健康检查、语音（`/api/voice/*`）、审计/注册表；旧对话接口 `/api/chat|events|confirm` 默认关闭（`EXO_LEGACY_API=1` 开启） |
| `/agui/*` | CopilotKit AG-UI（`EXO_AGUI=0` 时整段 404） |
| `/bridge` | 能力桥 WebSocket（普通 HTTP 访问返回 426） |
| `/api/audit`、`/api/registry*` | 审计查询 / 注册表（仅本机回环） |

opencode 作为受管子进程由 gateway 监督；MCP host 只绑定 `127.0.0.1` 临时端口。

## 2. 前置条件

- Node.js >= 22；pnpm 11.25.0
- **opencode-ai 1.19.x**：运行时校验 `EXO_OPENCODE_MIN_VERSION`（默认 `1.19.3`），`>= 2.0.0` 会拒绝启动
  - 安装示例：`npm i opencode-ai@1.19.3 --prefix C:\exo\oc1193`
  - 将 `exo.config.json` 的 `opencode.binDir` 或环境变量 `EXO_OPENCODE_BIN_DIR` 指向 `...\opencode-ai\bin`
- 任意 OpenAI 兼容模型服务：在 `.env.local` 填写 `EXO_BASE_URL` / `EXO_MODEL` / `EXO_API_KEY`
- 可选：天地图 Key（`TIANDITU_API_KEY`）、语音服务 Key（`DASHSCOPE_API_KEY`）

## 3. 本地运行

```powershell
corepack enable
pnpm install
Copy-Item .env.example .env.local   # 填入你的模型地址 / 模型 / 密钥，以及 EXO_OPENCODE_BIN_DIR
pnpm build
pnpm start                          # 或双击 start.bat
```

启动后访问 `http://127.0.0.1:4097/`。首次启动会生成能力 wiki 并等待 `/api/health` 就绪（默认超时 120s，可用 `EXO_START_TIMEOUT_MS` 调整）。

## 4. 主要开关

| 开关 | 默认 | 作用 |
| --- | --- | --- |
| `EXO_PORT` / `EXO_HOST` | `4097` / `127.0.0.1` | 唯一对外端口与监听地址 |
| `EXO_SERVER_API_KEY` | 空 | 非回环监听时 `/api/*` 必须的 `X-API-Key`（未配置则拒绝启动） |
| `EXO_AGUI` | 开 | `0/false/off` 关闭 `/agui*` |
| `EXO_LEGACY_API` | 关 | `1/true` 开启旧对话接口 `/api/chat|events|confirm`（回滚/调试用） |
| `EXO_REGISTRY_MODE` | `descriptor` | `legacy` 只读旧单 spec；也可由 `exo.config.json` 的 `registry.mode` 指定 |
| `EXO_REGISTRY_RELOAD` | 关 | `1` 开放本机 `POST /api/registry/reload`（默认关） |
| `EXO_POLICY_MODE` | `v2` | `legacy` 退回按 `kind` 判定 |
| `EXO_AUDIT_DIR` | `.audit` | 审计 JSONL 目录 |
| `EXO_AUDIT_RETENTION_DAYS` | `90` | 审计保留天数 |
| `EXO_AUDIT_FAIL_OPEN` | 关（fail-closed） | `1` 审计写失败不阻断调用（仅紧急恢复） |
| `EXO_RATE_LIMIT_PER_MINUTE` | 60 | 主链每会话每分钟能力调用上限（0 = 关闭） |
| `EXO_RATE_LIMIT_PER_MIN` | 0（关） | 可选的第二套按能力 id 限流，默认关闭，显式设置才启用（0 = 不限） |

更多配置见 [configuration.md](./configuration.md)。

## 5. 审计

- 唯一落点：`<EXO_AUDIT_DIR>/audit-YYYY-MM-DD.jsonl`（UTC 日期），一行一条 `AuditRecord`。
- 脱敏：`input.params` 递归脱敏，用户原话截断 500 字符；审批 token 只存 SHA-256。
- 默认保留 90 天，启动时与每 24 小时清理过期日文件。
- 查询：`GET /api/audit?from=YYYY-MM-DD&to=YYYY-MM-DD&limit=200`（仅本机回环，最多 1000 条）。

## 6. 离线包与发布

- 打包脚本：`pwsh -File tools/pack-offline.ps1`（Windows x64）。
  - 需要 `node.exe`、`pnpm`，以及 `opencode-ai@1.19.3` 的 bin 目录（`-OpenCodeBinDir` 指定，默认 `runtime\opencode\bin`）。
  - 打包前会执行全仓测试与能力一致性校验，产物为 zip 及其 `.sha256`。
  - 包内已内置 Node、opencode 1.19.x、1 份能力真源（Cesium 20 条，含 `camera_fly_along_line` 沿线飞行）生成的 wiki、`apps/map-chat-server/system-prompt.md` 与可选聚合 MCP `@exoskeleton/tianditu-mcp`；目标机解压后把 `.env.example` 复制为 `.env.local` 填模型配置即可，系统提示词可直接改包内 `system-prompt.md`（或用 `EXO_SYSTEM_PROMPT_FILE` 指向外部文件）。
  - 三维底图天地图影像/注记：在 `.env.local` 配 `EXO_TDT_TK=<天地图浏览器端 Key>`，由网关响应 `/config.js` 时注入，不写入包内文件；未配置时 Demo 回退内置网格底图。
  - 启用天地图 MCP：把包根 `mcp-aggregate.example.json` 复制为 `mcp-aggregate.json`，在 `.env.local` 设 `EXO_MCP_AGGREGATE_CONFIG=mcp-aggregate.json` 与 `TIANDITU_API_KEY=...`；包内自带 `node_modules/@exoskeleton/tianditu-mcp/capabilities.json`，聚合器会据此把 6 条 `tdt_*` 工具并入目录与索引。
- 发布冒烟：`pwsh -File tools/smoke-offline.ps1 -Zip dist-offline\exoskeleton-demo-<日期>.zip`（CI 在 `release.yml` 中自动执行）。校验内容：zip 与 `.sha256` 一致、解压结构/关键文件齐全、随机空闲端口启动包内 gateway（`/` 200、`/api/health` ready=true、`/api/voice/health` 200、`/voice` 普通 HTTP 426、`/agui/threads` 200）、用包内 Node 跑天地图 MCP `initialize + tools/list`；`-KeepTemp` 可保留临时目录排查，default 超时 90s（`-TimeoutSec` 可调）。
- GitHub Release 由 `.github/workflows/release.yml` 在 `v*` tag 时创建；发布前请确认 CI 全绿（当前流程在打包后、发布前跑离线包冒烟）。

## 7. 已知限制

- 仅对 `main` 最新提交提供支持；旧版 Demo 与多端口启动模式已移除。
- registry 重载只更新网关侧索引/wiki，opencode 的工具白名单需重启网关才完整生效。
- 同一时刻只允许一个 Agent run 占用模型执行窗口，新 run 中止旧 run、不排队（最新优先）；opencode 1.19.3 的 MCP 回调不带 sessionID，这是保证工具上下文不串会话的硬约束。
- `/api/voice/*` 与 `/bridge` 不依赖 opencode；opencode 启动失败时仅对话类接口返回 503。
- CopilotKit 相关依赖锁定在预发布版本 `2.0.0-rc.84`，升级前需重跑对话与审批用例。
- 线程列表/清空按本地单用户放开（`threads: { access: "open" }`）；对外多用户部署前必须改为 `identifyUser` + owner 访问控制。
- opencode 仅支持 1.19.x：v2 `/api/event` 适配已删除；`EXO_OPENCODE_MIN_VERSION` 校验会拒绝 `>= 2.0.0`。
- Angular 未验证、不提供 `ui-angular` 包，仅支持 Vue 3。
- 语音声学链路未真机取证：无音频注入通道，真机仅验证麦克风授权与启停 UI 状态；语音编排逻辑由 `ui-vue` / `voice-core` 单测覆盖（2026-12-29/30 真机验收结论）。
- 停止/审批意图为词表匹配（须句首命中），口语化变体未穷举；模型偶发幻觉调用目录外能力（如 `tdt_poi_search`）→ denied 后自纠错，属提示词/目录范围问题，非阻断。
- 网关进程首个 run 冷启动约 260s（opencode 首推理，观察于 2026-12-29），`ExoAgent` 单 run 超时默认 120s，冷启动期间发起的长任务可能被误判超时（观察项，非阻断）。
