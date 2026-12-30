# 开发指南

## 1. 环境

- Node.js >= 22
- pnpm 11.25.0（`corepack enable`，版本由根 `package.json#packageManager` 锁定）
- Windows x64 为本地 Demo 主要目标；Ubuntu 用于 CI 的跨平台检查

```bash
corepack enable
pnpm install
```

## 2. 常用命令

| 命令 | 作用 |
| --- | --- |
| `pnpm lint` | Biome 检查（格式 + lint） |
| `pnpm lint:fix` | Biome 自动修复 |
| `pnpm typecheck` | 全 workspace 类型检查 |
| `pnpm build` | 全 workspace 构建（`apps/demo` 会先复制 Cesium 静态资源到 `public/cesium`） |
| `pnpm test` | 能力一致性校验 + 全 workspace 测试 |
| `pnpm check:capabilities` | 校验 capabilities.json ↔ wiki ↔ prompt ↔ 前端注册一致 |
| `pnpm --filter @exoskeleton/demo dev` | 启动 Demo 开发服务器（5175，代理 `/api`、`/agui`、`/bridge`、`/voice` 到 4097） |
| `pnpm start` | 启动单端口 gateway（gateway 启动时生成 wiki 并等待就绪） |

本地没有把 pnpm 放进 PATH 时，可用 `corepack pnpm <cmd>` 逐条执行脚本。

## 3. 模块地图

- `apps/demo`：本地三维 Demo。Cesium 能力实现在 `src/cesium/`，入口 `src/main.ts`，能力真源在 `capabilities/cesium/capabilities.json`；底图（天地图影像/注记，缺 Key 回退网格）在 `src/cesium/tdt-layers.ts`。
- `apps/gateway`：单端口网关。路由分流在 `src/routing.ts`，registry 在 `src/registry/`，审计在 `src/audit/`，AG-UI 挂载在 `src/agui/`，语音协议编排在 `src/voice/`（`/voice` WebSocket；provider 由 `voice-runtime` 按外部配置解析）。
- `apps/map-chat-server`：模型后端。`src/opencode.ts` 管理 opencode 子进程与模型配置，`src/app.ts` 提供 `/api/chat`、`/api/events`、`/api/confirm`、`/api/voice/*`。
- `packages/voice-core`：EXO Voice Protocol 消息类型、停止意图匹配、PCM/WAV 工具、任务线队列与 provider 注册表。
- `packages/voice-runtime` / `packages/voice-qwen`：语音 provider 外部装配（默认 qwen，可由 `EXO_VOICE_PROVIDER` / `EXO_VOICE_ADAPTER_MODULE` 替换）与千问实现。
- `packages/capability-*`：能力声明 → 校验 → 合并/索引/目录 → 运行时的公共链路。
- `packages/ui-vue` / `packages/cli`：CopilotKit 内盒 + 自研对话壳（`ExoAssistant` / `ExoAssistantShell` / `ExoVoiceBar` / `useVoiceLoop` / `VoiceChatPort`）与前端脚手架（`exo add ui`）；对话壳架构与语音抢占语义见 [架构说明](./architecture.md) §5。

## 4. 新增或修改一条地图能力

1. 在 `apps/demo/capabilities/cesium/capabilities.json` 增加/修改声明（id、名称、domain、whenToUse、params、kind/risk 等）；
2. 在 `apps/demo/src/cesium/exo-*.ts` 实现函数，并在 `exo-cesium.ts` 组合；
3. 更新相关测试（`apps/demo/src/cesium/capabilities.test.ts`、`apps/demo/src/cesium/tdt-layers.test.ts` 等）；
4. 运行 `pnpm check:capabilities` 与 `pnpm test`，确保真源、wiki、prompt 目录与前端注册完全一致。

## 5. 测试与 CI

GitHub Actions `.github/workflows/ci.yml` 在 push / pull_request 上执行：

- **Ubuntu**：`lint → build → typecheck → test`
- **Windows**：`build → test`

另有 CodeQL（JS/TS）与 Dependency Review。所有检查必须通过才能合并到 `main`。

## 6. 发布流程

- 版本号遵循 SemVer；首个公开版本 `v0.0.1`。
- 打 tag（如 `v0.0.1`）触发 `.github/workflows/release.yml`：执行 lint、构建、类型检查与测试，在 Windows runner 上打包离线 zip（内含 Node 运行时、opencode 1.19.3、voice 相关 workspace 包与外置 `system-prompt.md`），创建 GitHub Release 并上传 `exoskeleton-demo-*.zip` 及其 `.sha256`。
- 本地复现离线包：`pwsh -File tools/pack-offline.ps1 -OpenCodeBinDir <opencode-ai@1.19.x 的 bin 目录>`；打包前会跑全仓测试与能力一致性校验，产物在 `dist-offline/`。
- 发布前更新 `CHANGELOG.md` 并确认 `main` 上 CI 全绿。
- npm 发布将在确定新 scope（`@dannyjones`）后单独开启；当前所有 workspace 包保持 `private: true`，仅通过 GitHub Release 与离线 zip 分发。
