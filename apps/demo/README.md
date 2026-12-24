# apps/demo · 统一本地 Demo

单页集成 **OpenLayers 二维地图 + Cesium 三维地球 + 外骨骼助手**，通过网关 `/bridge` 同时上报 `map` 与 `cesium` 两个能力来源。

## 开发

```bash
pnpm --filter @exoskeleton/demo dev     # http://127.0.0.1:5175（代理到 4097 网关）
pnpm --filter @exoskeleton/demo build   # 构建前自动复制 Cesium 静态资源到 public/cesium
pnpm --filter @exoskeleton/demo test
```

> 完整助手能力需要网关与后端已启动：先在仓库根执行 `pnpm build && pnpm start`。

## 页面

- 顶部：双屏 / 2D / 3D 切换、2D 与 3D 能力桥连接状态。
- 主区：左侧 OpenLayers 2D，右侧 Cesium 3D（静态资源走本地 `/cesium/`，不依赖外网 CDN）。
- 侧栏：快捷能力按钮、外骨骼助手（`@exoskeleton/ui-vue` 的 `ExoChat` 走 `/agui`，`ExoVoiceBar` 走 `/voice` 实时语音 loop，二者共享同一会话）、操作日志。
- 语音 loop：常驻聆听 → 本地 VAD 断句 → 网关 `/voice`（EXO Voice Protocol）→ 千问 adapter ASR/TTS；Agent 执行中普通说话排队，说“停下/取消”或点“打断”才取消当前任务；TTS 播报时用户开口即停播报。需在 `.env.local` 配置 `DASHSCOPE_API_KEY`（或 `QWEN_VOICE_API_KEY`）。

## 能力真源

- 2D：`capabilities/map/capabilities.json`，实现在 `src/exo-map.ts`。
- 3D：`capabilities/cesium/capabilities.json`，实现在 `src/cesium/exo-*.ts`。

修改能力后请在仓库根运行 `pnpm check:capabilities`。模型地址、模型名与密钥不在页面配置，统一通过仓库根 `.env.local` 提供给后端。
