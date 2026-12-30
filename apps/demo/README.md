# apps/demo · 本地三维 Demo

单页集成 **Cesium 三维地球 + 外骨骼助手**，通过网关 `/bridge` 以 `source=cesium` 上报能力；底图优先加载天地图影像/注记，未配置 Key 时回退内置网格。

## 开发

```bash
pnpm --filter @exoskeleton/demo dev     # http://127.0.0.1:5175（代理到 4097 网关）
pnpm --filter @exoskeleton/demo build   # 构建前自动复制 Cesium 静态资源到 public/cesium
pnpm --filter @exoskeleton/demo test
```

> 完整助手能力需要网关与后端已启动：先在仓库根执行 `pnpm build && pnpm start`。

## 页面

- 顶部：3D 能力桥连接状态。
- 主区：Cesium 3D（静态资源走本地 `/cesium/`，不依赖外网 CDN）；底图为天地图影像 `img_w` + 注记 `cia_w`（`public/config.js` 的 `tiandituTk`，本地由网关从 `.env.local` 的 `EXO_TDT_TK` 注入，不写入仓库），无 Key 时回退网格底图。
- 侧栏：快捷能力按钮、外骨骼助手（`@exoskeleton/ui-vue` 的 `ExoAssistant` 走 `/agui`，`ExoVoiceBar` 走 `/voice` 实时语音 loop，二者共享同一 CopilotKit 会话）、操作日志。
- 语音 loop：常驻聆听 → 本地 VAD 断句 → 网关 `/voice`（EXO Voice Protocol）→ 外部配置的语音 provider ASR/TTS；Agent 执行中说话按最新优先（开口即中止旧 run、立即执行新话，不保留排队），说“停下/打断/取消”（须句首）或点“打断”会取消当前任务、清待办并停播；TTS 播报时用户开口即停播报。需在 `.env.local` 配置语音密钥（默认 provider 为 `EXO_VOICE_API_KEY` 或 `DASHSCOPE_API_KEY`，也可通过 `EXO_VOICE_PROVIDER` / `EXO_VOICE_ADAPTER_MODULE` 换厂商）。

## 能力真源

- `capabilities/cesium/capabilities.json`，实现在 `src/cesium/exo-*.ts`；底图模块在 `src/cesium/tdt-layers.ts`。

修改能力后请在仓库根运行 `pnpm check:capabilities`。模型地址、模型名与密钥不在页面配置，统一通过仓库根 `.env.local` 提供给后端。
