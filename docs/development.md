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
| `pnpm start` | 启动单端口 gateway（先执行 `tools/start.mjs` 的 wiki 生成与就绪等待） |

本地没有把 pnpm 放进 PATH 时，可用 `corepack pnpm <cmd>` 逐条执行脚本。

## 3. 模块地图

- `apps/demo`：统一本地 Demo。2D 代码在 `src/exo-map.ts`，3D 代码在 `src/cesium/`，入口 `src/main.ts`，能力真源在 `capabilities/{map,cesium}/capabilities.json`。
- `apps/gateway`：单端口网关。路由分流在 `src/routing.ts`，registry 在 `src/registry/`，审计在 `src/audit/`，AG-UI 挂载在 `src/agui/`，语音协议与千问 adapter 在 `src/voice/`（`/voice` WebSocket）。
- `apps/map-chat-server`：模型后端。`src/opencode.ts` 管理 opencode 子进程与模型配置，`src/app.ts` 提供 `/api/chat`、`/api/events`、`/api/confirm`、`/api/voice/*`。
- `packages/voice-core`：EXO Voice Protocol 消息类型、停止意图匹配、PCM/WAV 工具、任务线队列与打断状态机。
- `packages/capability-*`：能力声明 → 校验 → 合并/索引/目录 → 运行时的公共链路。
- `packages/ui-*` / `packages/cli`：前端组件与脚手架（`ExoChat`、`ExoVoiceBar`、`useVoiceLoop`）。

## 4. 新增或修改一条地图能力

1. 在 `apps/demo/capabilities/{map,cesium}/capabilities.json` 增加/修改声明（id、名称、domain、whenToUse、params、kind/risk 等）；
2. 在对应前端实现函数：2D 改 `apps/demo/src/exo-map.ts` 的 `ExoApi`，3D 改 `apps/demo/src/cesium/exo-*.ts` 并在 `exo-cesium.ts` 组合；
3. 更新相关测试（`apps/demo/src/capabilities.test.ts`、`apps/demo/src/cesium/capabilities.test.ts`）；
4. 运行 `pnpm check:capabilities` 与 `pnpm test`，确保真源、wiki、prompt 目录与前端注册完全一致。

## 5. 测试与 CI

GitHub Actions `.github/workflows/ci.yml` 在 push / pull_request 上执行：

- **Ubuntu**：`lint → build → typecheck → test`
- **Windows**：`build → test`

另有 CodeQL（JS/TS）与 Dependency Review。所有检查必须通过才能合并到 `main`。

## 6. 发布流程

- 版本号遵循 SemVer；首个公开版本 `v0.0.1`。
- 打 tag（如 `v0.0.1`）触发 `.github/workflows/release.yml`：执行构建与测试，在 Windows runner 上打包离线 zip（内含 opencode 1.19.3 与 Node 运行时），创建 GitHub Release 并上传 `exoskeleton-demo-*.zip` 及其 `.sha256`。
- 发布前更新 `CHANGELOG.md` 并确认 `main` 上 CI 全绿。
- npm 发布将在确定新 scope（`@dannyjones`）后单独开启，当前版本仅通过 GitHub Release 分发。
