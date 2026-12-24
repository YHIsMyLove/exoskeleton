# exoskeleton（外骨骼）

把 REST 接口与前端能力变成 AI 可检索、可调用工具的 TypeScript monorepo：**能力声明 → wiki/索引 → 工具运行时 → 单端口网关 → 2D/3D 地图助手 Demo**。

[![CI](https://github.com/YHIsMyLove/exoskeleton/actions/workflows/ci.yml/badge.svg)](https://github.com/YHIsMyLove/exoskeleton/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](./LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22-339933.svg)](https://nodejs.org/)
[![pnpm](https://img.shields.io/badge/pnpm-11.25.0-f69220.svg)](https://pnpm.io/)

## 特性

- **能力即声明**：每份 `capabilities.json` 是唯一真源，自动校验、生成 wiki / 索引 / prompt 目录 / 工具视图。
- **2D + 3D 统一 Demo**：OpenLayers 二维地图（8 条能力）与 Cesium 三维地球（19 条能力）同页协作，由 AI 助手经能力桥调用。
- **安全默认**：三级审批（读 / 写 / 破坏性）、一次性确认 token 与回执、限流、JSONL 审计、对外 MCP 默认零工具。
- **单进程单端口**：`apps/gateway` 在 `4097` 端口聚合静态页、`/api/*`、`/agui`（AG-UI + CopilotKit）、`/bridge` 能力桥、`/voice` 语音协议与 MCP host。
- **实时语音 loop**：自有 EXO Voice Protocol + 可插拔语音 adapter（已实现千问 ASR/TTS）；双线并行（执行中说话排队）、明确“停下”或手动打断、播报时开口即停播报。
- **可选扩展**：天地图 MCP 工具聚合。

## 架构一览

```text
浏览器（apps/demo：2D OpenLayers + 3D Cesium + 助手）
   │  /agui（AG-UI SSE）   /bridge（WebSocket 能力桥）   /api/*
   ▼
exo-gateway（单进程，单端口 4097）
   ├─ registry：descriptor 加载 / 校验 / 合并 → capability-index / wiki
   ├─ agui：进程内 CopilotKit runtime → ExoAgent → opencode 子进程
   ├─ capability-mcp：ToolRuntime（白名单 / 审批 token / 限流 / 审计）
   ├─ audit：按 UTC 日切的 JSONL，90 天保留
   └─ 静态页：apps/demo/dist（/）
```

能力目录：`apps/demo/capabilities/{map,cesium}/capabilities.json` → `@exoskeleton/capability-spec` 校验 → `@exoskeleton/capability-core` 合并/索引/生成 prompt 目录 → `@exoskeleton/capability-mcp` 执行。

## 目录结构

```text
apps/
  demo/             统一本地 Demo（2D OpenLayers + 3D Cesium + 助手）
  gateway/          单端口网关（静态页 / API / AG-UI / 能力桥 / 审计 / registry）
  map-chat-server/  受管 opencode 子进程、对话 API、MCP host、语音路由
packages/
  agent-server/     opencode SDK 适配与 SSE/路由公共层
  capability-spec/  descriptor / capabilities.json 校验
  capability-core/  能力合并、索引、搜索、prompt 目录、wiki 与视图
  capability-mcp/   能力桥、三级审批、限流、审计、MCP 服务与聚合
  core/             OpenAPI 解析与能力生成
  mcp/              宿主侧 call_api MCP（可独立使用）
  tianditu-mcp/     天地图 MCP 工具
  ui-core/          无框架对话控制器与状态机（send / abort / 审批）
  ui-vue/           Vue 3 组件（ExoChat、ExoVoiceBar、useVoiceLoop）
  voice-core/       EXO Voice Protocol、停止意图、PCM 工具与任务线队列
  cli/              前端接入脚手架（exo add ui）
  voice-qwen/       通义千问 ASR/TTS 客户端（语音 adapter 后端）
docs/               架构、开发、配置、部署文档
tools/              启动器与离线打包脚本
```

## 快速开始（本地 Demo）

### 前置条件

- 操作系统：本地 Demo 以 Windows x64 为主要目标（Linux 也可运行测试与网关）
- Node.js >= 22，pnpm 11.25.0（可用 `corepack enable` 启用）
- `opencode-ai@1.19.x`（运行时校验 1.19.3+，v2 会拒绝启动）
- 任意 OpenAI 兼容模型服务（URL / 模型名 / API Key 由你在 `.env.local` 填写）

安装 opencode 示例：

```powershell
npm i opencode-ai@1.19.3 --prefix C:\exo\oc1193
# bin 目录：C:\exo\oc1193\node_modules\opencode-ai\bin
```

### 启动步骤

```powershell
corepack enable
pnpm install
Copy-Item .env.example .env.local
# 编辑 .env.local：填 EXO_BASE_URL / EXO_MODEL / EXO_API_KEY，以及 OPENCODE_BIN 或 exo.config.json 的 opencode.binDir
pnpm build
pnpm start          # 等价于 node tools/start.mjs，或直接双击 start.bat
```

启动后打开 <http://127.0.0.1:4097/>：

- 顶部切换 **双屏 / 2D / 3D**；
- 左侧是 OpenLayers 二维地图，右侧是 Cesium 三维地球；
- 侧栏「外骨骼助手」直接对话，例如“放大地图”“飞到北京”“加一个图层”。

> 本 Demo 不提供在线 token 输入框：模型地址、模型名与密钥一律由 `.env.local`（或环境变量）配置，按你自己的服务填写。

### 常用命令

```bash
pnpm lint          # Biome 检查
pnpm build         # 全仓构建（demo 会自动复制 Cesium 静态资源）
pnpm typecheck     # 全仓类型检查（需先 build 生成 workspace 类型声明）
pnpm test          # 能力一致性校验 + 全仓测试
pnpm check:capabilities
```

## 文档

- [架构说明](docs/architecture.md)
- [配置说明](docs/configuration.md)
- [开发指南](docs/development.md)
- [部署与离线包](docs/deployment.md)

## 安全

请不要在 Issue / PR 中公开漏洞细节或任何密钥。漏洞报告方式见 [SECURITY.md](SECURITY.md)。

## 参与贡献

欢迎提交 Issue 与 Pull Request，先读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)。

## 许可证

[Apache License 2.0](LICENSE) © 2026 DannyJones
