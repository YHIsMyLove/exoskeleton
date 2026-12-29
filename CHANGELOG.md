# Changelog

本项目的所有重要变更都记录在此文件。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Added

- 流式语音识别：`VoiceAdapter` 增加可选 `streamTranscribe`，网关在 `input.speech_started` 建流并转发 `asr.partial` 实时字幕，`speech_ended` 取最终文本，失败/16s 级超时回退整段 `transcribe`；千问 provider 新增 Qwen-ASR-Realtime WebSocket 实现（`EXO_VOICE_ASR_REALTIME=0` 可关，`EXO_VOICE_ASR_REALTIME_MODEL` / `EXO_VOICE_ASR_REALTIME_URL` 可覆盖）。
- 语音审批：等待审批时说“确认”/“取消”直接批准或拒绝 pending 审批，进入等待审批时主动播报审批内容与语音提示；`ExoVoiceBar` 状态提示同步。
- TTS 按句流水线：`createSentenceSpeaker` 按句切分逐句合成/预取/播放，单句 15s 超时跳过；新增单元测试覆盖。
- Cesium 新增 `camera_fly_along_line` 沿线飞行（能力 19→20 条）：沿已加载折线几何（`geometryId`）或直接给的坐标串/GeoJSON LineString（`line`）匀速飞行，航向自动锁定航线前方，仅暴露 `speed`（米/秒，默认 60）与 `height`（米，默认 300）两个参数，可被 `camera_stop` 或其它相机操作中断；新增 `geometryLinePoints` 从 dataSource 提取折线坐标。
- 天地图 MCP `tdt_drive_plan` 在原有距离/耗时/分段指令外新增 `routeLine`（逐点坐标）与 `geojson`（可直接交给 `cesium__geometry_load` 画线的 LineString），用于画线并衔接沿线飞行。
- 天地图 MCP 新增 `tdt_admin_division` 行政区划 V2.0（工具总数 5→6）：按名称或 9 位行政区划编码查询，返回 `districts`（name/gb/level/levelName/center{lon,lat}/geojson/children 递归）、`suggestion` 候选词与 `featureCollection`；`childLevel` 0-3 控制下级层级，`extensions=true` 时把官方 WKT 边界解析成 GeoJSON Polygon/MultiPolygon（可直接交给 `cesium__geometry_load` 画边界）。同步 `capabilities.json` 与系统提示词。
- 离线包纳入可选聚合 MCP `@exoskeleton/tianditu-mcp` 与 `mcp-aggregate.example.json`；新增 `tools/smoke-offline.ps1` 并在 `release.yml` 打包后、发布前执行离线包冒烟（健康检查、`/voice` 426、`/agui/threads` 200、天地图 MCP `tools/list`）。

### Changed

- Demo 改为纯三维：移除 2D OpenLayers 页面、`exo-map.ts`、`capabilities/map` 真源与 `ol` 依赖；能力真源收敛为 1 份（Cesium 20 条），单来源后外部能力 id 去掉 `cesium__` 前缀（系统提示词同步为裸 id）。
- 三维底图接入天地图影像 `img_w` + 注记 `cia_w`（`apps/demo/src/cesium/tdt-layers.ts`）；浏览器端 Key 通过 `.env.local` 的 `EXO_TDT_TK` 配置，由网关响应 `/config.js` 时注入 `window.__EXO_CONFIG__.tiandituTk`（不入库），未配置时回退内置网格底图。
- 本地静音断句从 900ms 缩短到 450ms，减少收句等待；不按 `asr.partial` 提前提交模型（仅字幕）。
- 删除 `@exoskeleton/agent-server` 的 `opencode-v2` 适配及导出，只保留 opencode 1.19.x v1 适配。
- CopilotKit 运行时显式设置 `threads: { access: "open" }`，修复本地单用户下 `GET /agui/threads` / `POST /agui/threads/clear` 403（含真实 HTTP 测试）。
- 语音 provider 改为外部装配：网关与后端不再硬编码千问，统一由 `@exoskeleton/voice-runtime` 按 `EXO_VOICE_PROVIDER` / `EXO_VOICE_ADAPTER_MODULE` 等环境变量解析，支持从外部模块注入任意语音实现；`/voice` 与 `/api/voice/*` 共用同一 adapter。
- 删除过时的 `@exoskeleton/core` 与 `@exoskeleton/mcp`（旧 OpenAPI → `call_api` 链路，无应用引用）。
- 旧对话接口 `/api/chat` / `/api/events` / `/api/confirm` 默认关闭（返回 404），默认不再启动 SSE Hub 与确认 token 登记两条常驻事件流；回滚或调试可设 `EXO_LEGACY_API=1`（或 `exo.config.json` 的 `server.legacyApi: true`）。前端统一走 `/agui`。
- `/api/voice/*` 抽为独立的 `voice-http` 路由并直接挂到 gateway，opencode 未就绪时仍可用；`/bridge`（MCP host）生命周期归 gateway，opencode 启动失败或关闭不再连带关闭外部传入的 `mcpHost`。
- 审批通过（`/agui` resume）后把真实执行结果回写同一个 opencode 会话，由模型基于结果流式总结；前端检测到模型总结后不再本地重复拼接审批结果气泡。
- 自动审批（跳过确认）在审计中写入 actor `:auto` 与“自动确认”摘要，与人点审批区分。
- `EXO_RATE_LIMIT_PER_MIN`（按能力 id 的第二套限流）默认改为关闭（0），默认只跑 `EXO_RATE_LIMIT_PER_MINUTE` 会话级限流；显式配置时仍按会话隔离桶。
- `registry.mode` 支持从 `exo.config.json` 读取（env 优先）；`tools/start.mjs` 去掉只认单份 spec 的 wiki 预生成，统一由 gateway 的 registry 生成。
- opencode 配置增加 `snapshot: false`，减少每步 git 快照开销并避免并发调用时 `index.lock` 冲突。
- `loadAppConfig()` 解析结果缓存；`opencode.ts` 去掉 import 期副作用（模型/密钥/进程内 MCP 开关改为运行时读取，移除会在加载时读提示词文件的 `SYSTEM_PROMPT` 常量）。

### Fixed

- 修复 TTS 按句播放时 `tts.done` 先于/无 `tts.audio` 被误判为不可用的问题（按 `audioSeen` 集合判断）；审批提示与被打断的半截回复不再自动播报（`suppressedAssistantIds`）。
- 修复工具运行时跨会话串号：`ToolRuntime` 用 `AsyncLocalStorage` 隔离单次调用上下文（本轮用户原话白名单、审计 `sessionId`/`threadId`、限流桶键），`ExoAgent` 用跨 `clone()` 共享的 FIFO `RunGate` 串行化活跃 run；`PendingConfirm` 绑定签发时的 `sessionId`/`threadId`，确认结果审计归属签发上下文。

- 离线包脚本补齐 `@exoskeleton/voice-core`、`@exoskeleton/voice-qwen` 与外置 `system-prompt.md`，并加入构建产物自检；离线包可直接启动并通过 `/api/health` 就绪检查。
- 离线包 wiki 改为按 `exo.config.json` 的 `registry.files` 生成，与网关启动口径一致。
- 统一 `.env.example` 与文档中的环境变量口径：`OPENCODE_BIN` → `EXO_OPENCODE_BIN_DIR`，补齐两套限流变量与审计变量说明，移除未实现的 `EXO_VOICE_PROVIDER`。
- 更新 `packages/core`、`packages/capability-spec`、`packages/capability-mcp` 的过时 README，以及发布/部署说明。

## [0.0.1] - 2026-12-24

首个公开版本。

### Added

- 统一本地 Demo：`apps/demo` 集成 OpenLayers 二维地图、Cesium 三维地球与 AG-UI 对话助手。
- 单端口网关：`apps/gateway` 在 4097 端口聚合静态页、`/api/*`、`/agui`、`/bridge`。
- 能力体系：descriptor 校验、注册表合并、wiki/索引、prompt 目录（flat / top-k）、工具视图。
- 能力运行时：三级审批（read / write / destructive）、一次性确认 token 与 receipt、限流、JSONL 审计。
- 前端组件与脚手架：`@exoskeleton/ui-core`、`@exoskeleton/ui-vue`、`@exoskeleton/cli`。
- 可选扩展：天地图 MCP 聚合、通义千问语音能力（ASR/TTS）。
- 开源工程化：Apache-2.0 协议、README、贡献/安全/行为准则、CI 与 Release 工作流。

### Changed

- 清理历史 Demo 与内部文档，仓库只保留通用能力与统一 Demo。
- 模型配置改为通用 `.env.local` 环境变量，不再内置任何服务地址或模型默认值。
