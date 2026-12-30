# 架构说明

## 1. 一句话

**一个 `exo-gateway` 进程、一个监听端口（默认 4097）聚合自有能力；opencode 作为受管子进程；浏览器中的三维 Cesium 页面通过 WebSocket 能力桥执行具体地图操作。**

## 2. 拓扑

```text
浏览器 / MCP 客户端
        │
        ▼
┌──────────────────── exo-gateway（单进程，单端口 4097）────────────────────┐
│ http.Server                                                             │
│  ├─ GET  /api/health          就绪、registry/agui/audit/voice 状态       │
│  ├─ *    /api/voice/*         语音 HTTP（health/asr/tts，不依赖 opencode）│
│  ├─ POST /api/chat ⚠          旧对话入口（默认关，EXO_LEGACY_API=1 开启） │
│  ├─ GET  /api/events ⚠        SSE 事件流（同上，旧客户端回滚用）          │
│  ├─ POST /api/confirm ⚠       确认入口，X-Confirm-Session（同上）         │
│  ├─ POST /agui/*              CopilotKit AG-UI（同进程，EXO_AGUI=0 关闭） │
│  ├─ POST /mcp                 对外 MCP：默认零工具                        │
│  ├─ GET  /api/registry*       注册表查询/重载（仅本机，默认关闭重载）      │
│  ├─ GET  /api/audit           审计查询（仅本机）                          │
│  ├─ GET  /                    Demo 静态页（apps/demo/dist）              │
│  ├─ UPGRADE /bridge           页面能力桥（WebSocket noServer）            │
│  └─ UPGRADE /voice            语音协议 WS → VoiceAdapter（千问等）        │
│                                                                         │
│ registry → capability-index → { catalog / views / bridge / policy / audit } │
│ chat-service → agent-runtime → opencode 子进程（宿主预装 1.19.x）          │
│ capability-runtime → bridge-hub → 页面 createCesiumCapabilities           │
└─────────────────────────────────────────────────────────────────────────┘
进程内 loopback 临时端口：/mcp/agent，仅供 opencode 的 call_capability；不对外暴露。
```

## 3. 能力数据流

1. **声明**：`apps/demo/capabilities/cesium/capabilities.json`（Cesium 20 条）是能力真源；可选的外部 MCP（如天地图）通过 `EXO_MCP_AGGREGATE_CONFIG` 聚合。
2. **校验**：`@exoskeleton/capability-spec` 校验 descriptor / 旧式 spec 字段。
3. **合并**：`apps/gateway/src/registry` 按来源合并（内部主键 `{source, id}`；单来源对外用裸 `id`，多来源渲染为 `source__id`）。
4. **索引与投影**：`@exoskeleton/capability-core` 生成 wiki、`_capability-index.json`、prompt 目录（≤80 条平铺，>80 条 top-k 召回）以及 JSON Schema / MCP / OpenAI 工具视图。
5. **执行**：`@exoskeleton/capability-mcp` 的 `ToolRuntime` 做索引白名单、参数校验、限流、三级策略与审批（`EXO_TURN_GATE=search` 可额外启用本轮原话检索白名单，默认关闭），再经 `/bridge` 派发给对应页面（`source=cesium`）。
6. **审批与审计**：
   - `read` 自动放行；`write` 返回 `NEEDS_CONFIRM` + 一次性 token；`destructive` 额外要求 receipt；
   - 所有决策（含拒绝、待确认、批准、过期）写入按 UTC 日切的 JSONL（默认保留 90 天）；
   - 写/破坏性操作审计写入失败默认 fail-closed（`EXO_AUDIT_FAIL_OPEN=1` 仅紧急恢复）。
7. **对外 MCP**：`POST /mcp` 默认 `tools/list = []`，不暴露 `call_capability`；进程内 MCP 仅宿主自用。

## 4. 模块边界

| 模块 | 位置 | 职责 |
| --- | --- | --- |
| `gateway` | `apps/gateway` | 单端口路由、registry、审计落盘/查询、AG-UI 挂载、静态托管 |
| `map-chat-server` | `apps/map-chat-server` | 受管 opencode 子进程、对话 API、MCP host、外部 MCP 聚合、语音路由 |
| `demo` | `apps/demo` | Cesium 3D（含天地图影像/注记底图）、Vue 助手岛、能力桥客户端 |
| `capability-spec` | `packages/capability-spec` | descriptor / spec 类型与校验 |
| `capability-core` | `packages/capability-core` | 注册表合并、搜索、prompt 目录、wiki 生成、工具视图 |
| `capability-mcp` | `packages/capability-mcp` | 能力桥、策略、限流、审计、MCP 服务与聚合 |
| `agent-server` | `packages/agent-server` | opencode SDK 适配与 SSE 公共层 |
| `ui-vue` | `packages/ui-vue` | CopilotKit 内盒 + 自研对话壳（`ExoAssistant` / `ExoAssistantShell` / `ExoVoiceBar`）与 `VoiceChatPort` 契约 |
| `voice-core` | `packages/voice-core` | EXO Voice Protocol、停止意图、PCM 工具、任务线队列与 provider 注册表 |
| `voice-runtime` / `voice-qwen` | `packages/voice-runtime`、`packages/voice-qwen` | 语音 provider 外部装配与内置千问实现 |
| `cli` | `packages/cli` | 前端接入脚手架 `exo add ui` |

## 5. 对话壳与语音编排

### 5.1 新壳架构：CopilotKit 内盒 + 自研外壳

旧自研 chat 壳（`ui-core` + `ExoChat`）已整体删除，前端统一走 CopilotKit（`@copilotkit/vue` + `@copilotkit/runtime`，锁定 `2.0.0-rc.84`）：

- **内盒（CopilotKit）**：agent、thread、消息流、工具调用与审批 interrupt 的唯一事实来源。`CopilotKitProvider` 连接同源 `/agui` runtime；`CopilotChatConfigurationProvider` 拥有线程（`startNewThread`）。
- **自研外壳**：`ExoAssistant.vue`（入口）→ `ExoAssistantShell.vue`（布局/主题/审批卡/语音条），只管展示；状态与动作全部经 `useCopilotChatBridge`（`useAgent` / `useInterrupt` / `runAgent` / `stopAgent`）取自 CopilotKit，不另存第二份聊天状态。
- **网关侧**：`apps/gateway/src/agui/` 同进程挂载 CopilotKit runtime（`mount.ts`），agent 为 `ExoAgent`（包 opencode 一轮对话）；`onConcurrentRun: "supersede"` 使服务端并发 run 同样最新优先；standard-ui 生成式 UI 由进程内 CopilotKit runtime 的 standard-ui 中间件把模型栅栏（````ui` ````，markdown transport）转成 activity。
- **生成式 UI**：`generative-ui.ts` 注册 standardUI catalog + 地图覆写，markdown transport。

### 5.2 VoiceChatPort：语音 ⇄ 聊天端口

语音编排只依赖一份最小契约（`packages/ui-vue/src/voice/port.ts`），实现方是 CopilotKit 侧（`useCopilotChatBridge` 返回 `voicePort`，与文本壳共享同一个 agent/thread）：

| 成员 | 语义 |
| --- | --- |
| `state` | 只读投影 `VoiceChatState`（threadId / status / messages / approvals / error / autoApprove） |
| `threadId` | 当前线程；切换即触发语音侧清理 |
| `isRunning` | 共享 agent 是否运行中 |
| `run(text)` | 发用户文本驱动同一 agent/thread；**latest-wins**：执行中或等待审批时先中止旧 run、放弃旧审批，再提交新话 |
| `stop()` | 停止当前 run 并放弃未决审批（`stopAgent`） |
| `stopMotion?()` | 抢占时停页面持续运动（相机/漫游；宿主注入 `__EXO_STOP_MOTION__`） |
| `approve(id)` / `reject(id)` | 审批决定（interrupt id 即服务端确认 token） |

语音侧（`useVoiceLoop`）与文本壳互不感知，只通过该端口协作；端口行为由 `ExoAssistant.test.ts` 与 `useVoiceLoop.test.ts` 覆盖。

### 5.3 语音抢占语义（latest-wins，不排队）

需求口径：打断后不保留任何排队，只执行打断后的最新命令。落地为三层：

1. **任务线 latest-wins**（`voice-core` 的 `createTaskLane`）：执行中或忙时收到新话 → 先 `abort` 旧 run 再立即启动新话，`pending` 恒为空，不存在 FIFO 待办队列；手动「打断」或明确「停下/打断」意图 → 取消当前 run、清待办、停播报。
2. **开口预打断**（`useVoiceLoop` 的 `handleSpeechStart`）：任务执行中用户一开口即中止旧 run、清待办、抑制旧消息；播报期间开口即停播报（播报期 VAD 阈值提高到 0.06，防 TTS 回声误触发）。
3. **代际隔离**（`speechEpoch`）：打断/抢占/线程切换时推进代际；打断前已开始识别的迟到 `asr.partial`/`asr.final` 直接丢弃，旧 run 迟到的 assistant 消息不再播报。

配套规则：

- 停止意图（`parseStopIntent`）须句首命中（「停车场」「停下来看看」不误触发）；句后带新命令（「停下，定位到北京」）先打断再执行剩余指令。
- 等待审批时「确认/取消」直接批准/拒绝（`parseApprovalIntent`，先于停止意图判定，避免「取消」被当成打断）；其他新指令自动取消旧审批后执行。
- 线程切换：停播报、清 TaskLane/队列、推进 `speechEpoch` 丢弃旧句迟到识别。

### 5.4 已知限制

- 语音声学链路未真机取证：无音频注入通道，真机仅验证麦克风授权与启停 UI 状态；编排逻辑由 `ui-vue` / `voice-core` 单测覆盖。
- 停止/审批意图为词表匹配（须句首命中），口语化变体未穷举；漏判按普通新话降级处理，不影响数据安全。
- 完整已知限制清单见 [部署说明](./deployment.md) §7。

## 6. 关键取舍

- **单进程 ≠ 单进程树**：对外只有一个监听端口；opencode 仍作为受管子进程由 gateway 监督与回收。
- **能力真源唯一**：`capabilities.json` 是唯一真源，prompt 目录与工具视图都只是它的纯投影，不维护第二套 id 表。
- **安全默认保守**：对外 MCP 零工具、未知来源 fail-closed、非本机监听强制 API Key、写/破坏性操作需要人工确认。
- **本地 Demo 自备模型**：不内置任何线上服务地址或密钥；模型 URL / 模型名 / Key 全部由 `.env.local` 配置。三维底图的天地图浏览器端 Key 同样只放 `.env.local` 的 `EXO_TDT_TK`，网关响应 `/config.js` 时注入 `window.__EXO_CONFIG__.tiandituTk`（不入库；缺省回退内置网格底图）。
- **语音协议自有标准、provider 外部装配**：浏览器只认 `/voice` 的 EXO Voice Protocol；语音线（常驻监听/ASR/TTS）与任务线（Agent run）解耦，provider 由 `@exoskeleton/voice-runtime` 按 `EXO_VOICE_PROVIDER` / `EXO_VOICE_ADAPTER_MODULE` 等外部配置解析，网关不直接装配任何厂商实现（与大模型配置方式一致）；抢占语义见 §5.3。
- **流式 ASR、整句提交、按句播报**：说话期间 `asr.partial` 仅做实时字幕，450ms 静音断句后整句提交模型（失败/超时回退整段 `transcribe`），不按 partial 提前送模型，避免改口导致误执行；TTS 按句切分逐句合成预取（`createSentenceSpeaker`），单句 15s 超时/无音频/取消则跳过，随时可被开口或手动打断，不改变语速。
- **最新优先单活跃运行**：opencode 1.19.3 的 MCP 工具回调不带 sessionID，无法把一次工具调用关联回具体会话。`ExoAgent` 用跨 `clone()` 共享的 `activeRuns` + `RunGate` 保证同一时刻只有一个 run 处于模型执行窗口：新 run 到来直接中止所有旧 run（含等待中的 run），不保留 FIFO 待执行队列；stop/`abortRun()` 跨 clone 中止活跃与等待中的旧 run。`ToolRuntime` 用 `AsyncLocalStorage` 隔离请求级上下文（可选本轮白名单、审计 threadId、限流桶键）；待确认 token 在签发时绑定 `sessionId`/`threadId`。
- **审批回写同一会话**：`/agui` 审批通过后在批准结果流里先发真实执行结果，再把回执作为新一轮 prompt 发回同一个 opencode 会话，让模型基于真实结果总结；自动审批（跳过确认）在审计 actor 上加 `:auto` 后缀并在摘要标注“自动确认”，与人点审批区分。
- **旧链路默认关闭**：前端已全量走 `/agui`，`/api/chat|events|confirm` 默认 404 且不启动常驻事件流（`EXO_LEGACY_API=1` 可回滚）；`/api/voice/*` 与 `/bridge` 不依赖 opencode 是否就绪。
- **单用户线程访问**：网关为本地单用户部署，CopilotKit 运行时显式设 `threads: { access: "open" }` 以放开匿名线程列表/清空（否则 `/agui/threads` 403）；未来多用户部署需改为支持 owner 的 runner + `identifyUser`。
- **opencode 只保留 1.19.x**：`agent-server` 仅保留 v1 适配（`opencode-v1.ts`），v2 `/api/event` 适配已移除，启动时 `>= 2.0.0` 会被版本校验拒绝。
