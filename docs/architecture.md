# 架构说明

## 1. 一句话

**一个 `exo-gateway` 进程、一个监听端口（默认 4097）聚合自有能力；opencode 作为受管子进程；浏览器中的 2D/3D 页面通过 WebSocket 能力桥执行具体地图操作。**

## 2. 拓扑

```text
浏览器 / MCP 客户端
        │
        ▼
┌──────────────────── exo-gateway（单进程，单端口 4097）────────────────────┐
│ http.Server                                                             │
│  ├─ GET  /api/health          就绪、版本、registry/agui/audit 状态       │
│  ├─ POST /api/chat            对话入口（旧 SSE 客户端继续可用）           │
│  ├─ GET  /api/events          SSE 事件流（delta/tool/status/done/error）  │
│  ├─ POST /api/confirm         确认入口，X-Confirm-Session                │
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
│ capability-runtime → bridge-hub → 页面 window.exoMap / createCesiumCapabilities │
└─────────────────────────────────────────────────────────────────────────┘
进程内 loopback 临时端口：/mcp/agent，仅供 opencode 的 call_capability；不对外暴露。
```

## 3. 能力数据流

1. **声明**：`apps/demo/capabilities/map/capabilities.json`（OpenLayers 8 条）与 `apps/demo/capabilities/cesium/capabilities.json`（Cesium 19 条）是能力真源；可选的外部 MCP（如天地图）通过 `EXO_MCP_AGGREGATE_CONFIG` 聚合。
2. **校验**：`@exoskeleton/capability-spec` 校验 descriptor / 旧式 spec 字段。
3. **合并**：`apps/gateway/src/registry` 按来源合并（内部主键 `{source, id}`，工具面渲染为 `source__id`）。
4. **索引与投影**：`@exoskeleton/capability-core` 生成 wiki、`_capability-index.json`、prompt 目录（≤80 条平铺，>80 条 top-k 召回）以及 JSON Schema / MCP / OpenAI 工具视图。
5. **执行**：`@exoskeleton/capability-mcp` 的 `ToolRuntime` 做本轮白名单、参数校验、限流、三级策略与审批，再经 `/bridge` 派发给对应页面（`source=map` 或 `source=cesium`）。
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
| `demo` | `apps/demo` | OpenLayers 2D、Cesium 3D、Vue 助手岛、能力桥客户端 |
| `capability-spec` | `packages/capability-spec` | descriptor / spec 类型与校验 |
| `capability-core` | `packages/capability-core` | 注册表合并、搜索、prompt 目录、wiki 生成、工具视图 |
| `capability-mcp` | `packages/capability-mcp` | 能力桥、策略、限流、审计、MCP 服务与聚合 |
| `agent-server` | `packages/agent-server` | opencode SDK 适配与 SSE 公共层 |
| `ui-core` / `ui-vue` | `packages/ui-core`、`packages/ui-vue` | headless 会话状态机与 Vue 对话/语音条组件 |
| `voice-core` | `packages/voice-core` | EXO Voice Protocol、停止意图、PCM 工具、任务线队列状态机 |
| `cli` | `packages/cli` | 前端接入脚手架 `exo add ui` |
| `tianditu-mcp` / `voice-qwen` | `packages/*` | 可选外部扩展（天地图工具、千问语音 adapter 后端） |

## 5. 关键取舍

- **单进程 ≠ 单进程树**：对外只有一个监听端口；opencode 仍作为受管子进程由 gateway 监督与回收。
- **能力真源唯一**：`capabilities.json` 是唯一真源，prompt 目录与工具视图都只是它的纯投影，不维护第二套 id 表。
- **安全默认保守**：对外 MCP 零工具、未知来源 fail-closed、非本机监听强制 API Key、写/破坏性操作需要人工确认。
- **本地 Demo 自备模型**：不内置任何线上服务地址或密钥；模型 URL / 模型名 / Key 全部由 `.env.local` 配置。
- **语音协议自有标准**：浏览器只认 `/voice` 的 EXO Voice Protocol；语音线（常驻监听/ASR/TTS）与任务线（Agent run）解耦。执行中普通说话排队、明确“停下”或手动打断才取消当前 run；TTS 播报时用户开口即停播报。换语音实现只写服务端 `VoiceAdapter`。
