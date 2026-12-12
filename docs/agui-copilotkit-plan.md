# 外骨骼 AG-UI + CopilotKit 落地方案

> 日期：2026-12-12｜分支：`feat/agui-copilotkit-spike`｜配套 spike：`apps/agui-spike-server` + `apps/agui-spike-web`
>
> **结论先行**：方案成立。后端把现有 SSE 的 `Out` 事件适配成 AG-UI 1.0；前端用 `@copilotkit/vue@2.0.0-rc.75` 直连 AG-UI 端点，Vue 支持是真实的官方包（有 UI 组件，不只是协议层）。本 spike 已真实跑通：流式回复、只读 `zoom_in` 工具调用、`remove_layer` 破坏性写操作被标准 AG-UI interrupt 拦下、人工批准后执行并落审计。**但有三个必须知道的限制**：① CopilotKit v2 仍是 RC，且 `rc.76` 的发布是坏的（依赖的 `@copilotkit/markdown@2.0.0-rc.76` 不存在），必须锁 `rc.75`；② `agents__unsafe_dev_only` 只用于开发，生产要么上 CopilotKit Runtime，要么买 Enterprise 的 `selfManagedAgents`；③ `@ag-ui/client` **不发送/不处理 `Last-Event-ID`**，现有 SSE 的断线续传不能自动复用。

---

## 0. 三条已拍板结论的落点（速查）

| 结论 | 落在哪 | 证据 |
|---|---|---|
| 1. 存量 Vue/Angular 沿用，assistant-ui 不用 | 前端只装 `@copilotkit/vue`（Vue）或 `@copilotkit/angular`（Angular），不引入 React/assistant-ui | 本方案 §4；`apps/agui-spike-web/package.json` |
| 2. 后端发 AG-UI 事件，前端 CopilotKit v2 + AG-UI | `apps/map-chat-server/src/agui.ts`（新增 Out→AG-UI 适配）+ `POST /agui`；前端 `HttpAgent` 直连 | 本方案 §3；spike `apps/agui-spike-server/src/legacy.ts`、`agent.ts` |
| 3. 三级（读/写/破坏性）+ 全量留痕 | `packages/capability-spec/src/types.ts:4` 的 `kind` + `danger`；`apps/map-chat-server/src/approval-gate.ts`（新增）；`apps/map-chat-server/src/audit.ts`（新增） | 本方案 §6；spike `gate.ts`、`approvals.ts`、`audit.ts` |

---

## 1. 事实核查：CopilotKit v2 与 Vue/Angular 的真实情况

### 1.1 结论

- **Vue：真实支持，且有 UI 组件。** 官方 npm 包 `@copilotkit/vue` 存在，描述为 “Vue 3 components and composables for CopilotKit”，peer 依赖 `vue >=3.3.0`，导出 `CopilotKitProvider`、`CopilotChat`、`CopilotSidebar`、`CopilotPopup`，以及 `useAgent` / `useFrontendTool` / `useHumanInTheLoop` / `useInterrupt` 等 composable。它依赖 `@ag-ui/client@1.0.5`。本 spike 已实际安装并跑通。
- **Angular：官方包存在，但版本线明显落后，不能等同于 Vue 的成熟度。** 官方 npm 包 `@copilotkit/angular@0.7.0`，描述为 “Angular library for CopilotKit”，仓库路径 `packages/angular`，同样依赖 `@ag-ui/client@1.0.5`，要求 Angular 22 / RxJS 7.8。它没有跟到 React/Vue 的 1.92 / 2.0-rc 版本线，**本 spike 未验证 Angular**，需要单独立项 spike。
- **v2 是预发布。** npm dist-tags：`@copilotkit/vue` 的 `latest = 1.92.0`，`next = 2.0.0-rc.75`（rc.76 也存在但依赖缺失，见下）。方案按任务要求用 v2，但必须锁精确版本，并接受 RC 风险。
- **“支持”不等于“生产可直接用”。** v2 的 `CopilotKitProvider` 有一条硬约束：直连本地 agent 的 `agents__unsafe_dev_only` 注释写明 “For development only; production uses CopilotKitRuntime”；另一条 `selfManagedAgents` 属于 **Enterprise Intelligence tier**，生产使用需要 license key。也就是说，生产要么加一层 CopilotKit Runtime（它可以代理 AG-UI agent），要么走企业授权。**不能把 spike 的 `agents__unsafe_dev_only` 直接当生产方案。**

### 1.2 证据（可复查）

| 证据 | 位置 |
|---|---|
| Vue 包元数据：`"@copilotkit/vue"`、`"version": "2.0.0-rc.75"`、`"description": "Vue 3 components and composables for CopilotKit"`、peer `vue >=3.3.0` | 本机 `node_modules/.pnpm/@copilotkit+vue@2.0.0-rc.75_vue@3.5.47_typescript@5.8.2_/node_modules/@copilotkit/vue/package.json`；npm：<https://www.npmjs.com/package/@copilotkit/vue> |
| Vue 包 README 明确列出 `CopilotKitProvider` / `CopilotChat` / `CopilotSidebar` / `CopilotPopup` | 同包 `README.md`；在线文档：<https://docs.copilotkit.ai/vue> |
| Vue 包源码在官方 monorepo | <https://github.com/CopilotKit/CopilotKit/tree/main/packages/vue>（GitHub API 已确认该目录存在） |
| Angular 包元数据：`"@copilotkit/angular"`、`"version": "0.7.0"`、`"description": "Angular library for CopilotKit"` | <https://www.npmjs.com/package/@copilotkit/angular>；<https://github.com/CopilotKit/CopilotKit/tree/main/packages/angular> |
| v2 Vue 的本地 agent 入口与生产限制 | `@copilotkit/core@2.0.0-rc.75` 类型定义 `ɵCopilotKitProviderBaseOptions`：`agents__unsafe_dev_only`（“For development only; production uses CopilotKitRuntime”）、`selfManagedAgents`（“part of CopilotKit's Enterprise Intelligence tier”） |
| AG-UI 协议 1.0 事件枚举 | `@ag-ui/core@1.0.5` 的 `EventType`：`RUN_STARTED / TEXT_MESSAGE_* / TOOL_CALL_* / RUN_FINISHED / RUN_ERROR / CUSTOM / STATE_* / ACTIVITY_* / REASONING_* / STEP_*` |
| SSE 解析只认 `data:`，忽略 `id:`/`event:`/`retry:` | `@ag-ui/client@1.0.5` 的 `parseSSEStream` 注释（“Non-data fields (event, id, retry) are ignored”） |
| `@ag-ui/client` 没有 `Last-Event-ID` / 自动重连 | 对 `@ag-ui/client@1.0.5` 的 `dist/index.mjs` 全量检索，`last-event-id` 零命中 |
| rc.76 发布破损 | `@copilotkit/vue@2.0.0-rc.76` 依赖 `@copilotkit/markdown@2.0.0-rc.76`，但 npm 上该版本不存在（`next` 只到 `rc.75`）；`pnpm install` 实测报 `ERR_PNPM_NO_MATCHING_VERSION`。**锁 `rc.75`。** |

### 1.3 一个实测踩到的坑（写进接入手册）

`CopilotChat` 的 `#interrupt` 槽渲染的是 `core.interruptState`，而该状态只有调用 `useInterrupt()` 才会被写入。Vue 包**不会**自动调用它。直接给 `#interrupt` 槽不会显示审批卡片；必须在 `CopilotKitProvider` 内部挂一个调用 `useInterrupt({ agentId })` 的桥接组件（spike 的 `apps/agui-spike-web/src/InterruptBridge.vue`）。这是 Vue 包当前 RC 的真实行为，不是我们代码写错。

---

## 2. 总体架构

```
┌──────────── 浏览器 ────────────┐        ┌──────────── 后端（map-chat-server）────────────┐
│ Vue/Angular 宿主               │        │                                               │
│  ┌──────────────────────────┐  │  SSE   │  POST /agui                                   │
│  │ CopilotKitProvider       │──┼───────▶│   ├─ Out → AG-UI 适配（agui.ts）              │
│  │  CopilotChat/Sidebar     │  │ AG-UI  │   ├─ 审批门（approval-gate.ts）               │
│  │  #interrupt 审批 UI      │◀─┼────────│   └─ 审计（audit.ts）                         │
│  └──────────────────────────┘  │        │            │                                  │
│  地图页 / 业务页（能力执行者）  │        │            │ 能力运行时（capability-mcp）       │
│   window.exoMap / bridge       │◀───────┼────────────┘  WS 8099（现有桥，不改）          │
└────────────────────────────────┘  WS    └───────────────────────────────────────────────┘
```

- **AG-UI 通道**：浏览器 ↔ 后端，负责一轮 run 的事件流、工具调用展示、审批中断与恢复。
- **能力桥 WS**：后端 ↔ 地图页，负责真正的页面能力执行。浏览器**不直连** 8099，也不参与工具执行。
- **审批门在后端**，位于「模型/脚本决定调用工具」与「能力运行时真正派发」之间。前端只是审批 UI，不能替代后端判定。
- **两条通道互不冲突**：端口不同（4098/8099 现有；spike 4099），状态不同（AG-UI run 状态 vs 桥的 socket 状态），没有共享写者。

---

## 3. 后端事件契约：AG-UI ↔ 现有 SSE

### 3.1 现有输出形状

`apps/map-chat-server/src/events.ts:5` 的 `Out`：

```ts
type Out =
  | { type: "delta"; messageID: string; delta: string }
  | { type: "tool"; part: Record<string, unknown> }
  | { type: "status"; status: string }
  | { type: "done" }
  | { type: "error"; message: string };
```

`route()`（`events.ts:50`）把 opencode 事件映射成 `Out`；`publish()`（`events.ts:39`）写 SSE 并保留 2000 帧历史；`handle()`（`events.ts:100`）在连接时按 `Last-Event-ID` 回放（`events.ts:108`）。

### 3.2 逐条映射

| 现有 `Out` | AG-UI 事件 | 字段 | 说明 |
|---|---|---|---|
| 连接建立/一轮开始 | `RUN_STARTED` | `threadId`, `runId`, `protocolVersion:"1.0"` | 每个 HTTP 响应**恰好一次**，必须是第一帧 |
| 某 `messageID` 的首个 `delta` | `TEXT_MESSAGE_START` | `messageId`, `role:"assistant"` | 每个消息一次；`messageID` 复用为 `messageId` |
| `delta` | `TEXT_MESSAGE_CONTENT` | `messageId`, `delta` | 原样转发；`messageID` 变化时先结束旧消息 |
| 文本结束（`done` 或切换到工具/新消息） | `TEXT_MESSAGE_END` | `messageId` | 必须与 START 成对 |
| `tool` 首次出现 | `TOOL_CALL_START` | `toolCallId`, `toolCallName` | `toolCallId = part.callID`，`toolCallName = part.tool`（如 `call_capability`） |
| `tool` 的 `state.input` | `TOOL_CALL_ARGS` | `toolCallId`, `delta` | 现有 SSE 发的是**整段快照**，适配层需 diff 成增量；首帧可直接发完整 JSON |
| 参数结束 | `TOOL_CALL_END` | `toolCallId` | 在真正执行前发；HITL 审批时到此暂停 |
| `tool` 的 `state.output/error`（status=completed/error） | `TOOL_CALL_RESULT` | `messageId`(新), `toolCallId`, `content`, `role:"tool"` | 结果消息 ID 必须是新的；客户端按 `toolCallId` 挂回原工具调用 |
| `status` | 无直接对应 | — | 建议丢弃；UI 的“运行中”由 `RUN_STARTED`/`RUN_FINISHED` 推导。若必须保留，用 `CUSTOM {name:"exo.status", value:{status}}`，不要污染标准事件 |
| `done` | `RUN_FINISHED` | `threadId`, `runId`, `outcome:{type:"success"}` | 收尾；先补 `TEXT_MESSAGE_END` |
| `error` | `RUN_ERROR` | `message`, `code?` | 收尾；先补 `TEXT_MESSAGE_END` |
| 需要审批的写操作 | `RUN_FINISHED` | `outcome:{type:"interrupt", interrupts:[...]}` | **不发** `TOOL_CALL_RESULT`；`interrupt.id` 即审批 token |
| 审批恢复（新 run） | `RUN_STARTED` → `TOOL_CALL_RESULT` → 文本 → `RUN_FINISHED` | 同上 | 恢复是**新 run**，不是同一 HTTP 流续写；`resume` 数组回答 interrupt |

### 3.3 必须保持的顺序不变量

1. 每个响应第一帧是 `RUN_STARTED`，最后一帧是 `RUN_FINISHED` 或 `RUN_ERROR`，二者只能有一个。
2. 文本流严格嵌套：`TEXT_MESSAGE_START` → `TEXT_MESSAGE_CONTENT*` → `TEXT_MESSAGE_END`；不同 `messageId` 不得交错。
3. 工具流严格嵌套：`TOOL_CALL_START` → `TOOL_CALL_ARGS*` → `TOOL_CALL_END` →（同 run 或后续 resume run）`TOOL_CALL_RESULT`。
4. `TOOL_CALL_RESULT.messageId` 必须是新的消息 ID；`toolCallId` 必须与之前的 `TOOL_CALL_START` 一致，否则客户端会 `console.warn` 并丢弃。
5. SSE 帧格式 `data: <JSON>\n\n`；不要依赖 `event:` 字段，`@ag-ui/client` 会忽略它。
6. 多轮工具调用可以重复 2/3，但在同一 run 内必须串行，不要并发交错。

### 3.4 断线续传

**结论：现有 `/api/events` 的 `Last-Event-ID` 机制不能直接搬到 AG-UI。**

- 现有前端用 `EventSource`，浏览器自动重连带 `Last-Event-ID`；`handle()`（`events.ts:100-119`）按 `seq > lastID` 回放。这是成立的。
- AG-UI 前端用 `HttpAgent`，它是 `fetch` + 自己解析 SSE；`parseSSEStream` **忽略 `id:` 字段**，`HttpAgent` 也没有重连逻辑（`last-event-id` 零命中）。所以网络断了就是 run 失败，不会自动续。
- 生产建议（按优先级）：
  1. **上 CopilotKit Runtime**：由 Runtime 负责传输与重连，前端只连 Runtime；后端仍是 AG-UI agent。这是最少自研、最稳的方案。
  2. **自定义 `HttpAgent` 子类**：覆盖 `requestInit`，在重试时带上 `Last-Event-ID`；后端按 `(threadId, runId)` 保存 run 级环形缓冲，重放 `seq > lastID` 的帧。需要处理“重试请求不要新建 run”的幂等键（`runId` 已存在则只回放）。
  3. **接受 run 级失败**：网络断开即让用户重发；HITL 的 `resume` 仍可工作（新 run 回答 interrupt）。这不是“续传”，只是“可恢复”。
- 本 spike **没有实现网络重放**（只实现了 HITL 的 interrupt/resume），不要把它当成已交付的续传能力。

### 3.5 要新增的后端接口

| 方法/路径 | 请求 | 响应 | 作用 |
|---|---|---|---|
| `POST /agui` | `RunAgentInput`（`threadId`, `runId`, `messages`, `resume?`） | `text/event-stream`，AG-UI 1.0 帧 | 一轮 run；`resume` 非空时走审批恢复 |
| `GET /agui/health` | — | `{ok, capabilities, pendingApprovals}` | 探活/联调 |
| `GET /audit` | `?limit=` | `{entries: AuditEntry[]}` | 审计查询（spike 证据用；生产应加鉴权） |
| `GET /state` | — | 页面/后端状态快照 | spike 验证写操作真的生效；生产不需要 |

> 现有 `/api/chat`、`/api/events`、`/api/confirm` **保留不变**，供旧对话页使用。新前端只走 `/agui`。迁移期两套并存，互不影响。

---

## 4. Vue/Angular 侧接入点

### 4.1 先纠正一个事实：本仓库的 `apps/map` 不是 Vue/Angular

`apps/map` 和 `apps/cesium-map` 都是 **vanilla TypeScript + Vite**（`apps/map/package.json` 只有 `ol`/`vite`/`vitest`）。所以：

- 不能把 `@copilotkit/vue` 的组件直接塞进 `apps/map` 的现有 DOM 代码；
- 任务的「存量 Vue/Angular 沿用」应理解为**产品前端**的栈；本仓库的地图页是能力执行样本，不是框架样本；
- 本 spike 因此用 Vue 新建了一个最小页面，证明 CopilotKit v2 客户端可用；真实接入按下面的“宿主壳层”方案落。

### 4.2 接入层：宿主壳层，不是地图引擎层

推荐把 CopilotKit 放在**应用壳层**（导航/布局/聊天面板），不要放进 OpenLayers/Cesium 的地图初始化代码：

- **Vue 宿主**：在 `App.vue` 根部包 `<CopilotKitProvider>`，聊天用 `<CopilotSidebar>` 或 `<CopilotChat>`；业务页面保持原样。
- **Angular 宿主**：在根模块/standalone 根组件引入 `@copilotkit/angular` 的 provider（具体 API 需先做 Angular spike 确认；当前包 0.7.0，版本线落后）。
- **地图页仍是能力执行者**：`apps/map/src/main.ts:30` 的 `invoke()`、`:44` 的 `window.exoMap`、`:54` 的 WS 连接全部保留。CopilotKit 不直接调用它们；工具执行仍由后端经 8099 桥派发。
- **如果短期不能改宿主框架**：用 Vue island 挂在现有页面侧栏（spike 的做法），或先用 `@ag-ui/client` 的 `HttpAgent` 直连 + 自写极简 UI（协议层可用，但没有 CopilotKit 的现成聊天/审批组件）。这是「不上框架也能接」的降级路径。

### 4.3 与现有 bridge WS 共存

| 关注点 | AG-UI 通道 | 能力桥 WS | 冲突？ |
|---|---|---|---|
| 谁连 | 浏览器 → 后端 `POST /agui` | 后端 → 地图页 `ws://:8099` | 无，方向/端口不同 |
| 谁发起工具执行 | 后端（模型/编排） | 后端 `startBridge` 派发 | 无，唯一写者 |
| 审批 | 浏览器 `resume` 回答 interrupt | 不感知审批 | 无，审批在后端门里 |
| 页面未连接 | 不影响流式回复 | 返回现有 `NO_BRIDGE`/超时错误 | 需要把错误映射成 `TOOL_CALL_RESULT` 的失败内容 |
| 断线 | 见 §3.4 | 现有 2s 重连（`apps/map/src/main.ts:54`） | 各自独立 |

**关键设计**：审批通过后，后端才调用 `startBridge`/`runConfirmed` 把写操作派发给页面。这样“审批”与“执行”是同一条后端链路，页面无法绕过审批被直接写。反之，若把审批放在前端，任何能发 WS 的页面都能绕过。

### 4.4 新增/改动的文件

| 文件 | 动作 | 说明 |
|---|---|---|
| `apps/map/src/assistant/AssistantPanel.vue` | 新增 | `CopilotKitProvider` + `CopilotChat` + `#interrupt` 审批 UI + `#tool-call-*` 渲染 |
| `apps/map/src/assistant/InterruptBridge.vue` | 新增 | 调 `useInterrupt({agentId})` 激活审批槽（见 §1.3） |
| `apps/map/src/assistant/mount.ts` | 新增 | Vue island 挂载：`createApp(AssistantPanel).mount("#assistant")` |
| `apps/map/src/main.ts` | 改 | 末尾调用 `mountAssistant()`；保留 `invoke`/`window.exoMap`/WS |
| `apps/map/index.html` | 改 | 加 `<aside id="assistant">` 容器 |
| `apps/map/package.json` | 改 | 加 `vue`、`@copilotkit/vue`、`@ag-ui/client`、`@vitejs/plugin-vue` |
| `apps/map/vite.config.ts` | 新增 | 现有 map 没有 vite 配置；加 `vue()` 插件和 `__EXO_AGUI_URL__` 注入 |
| `apps/cesium-map/...` | 同上 | 若 Cesium 页也要助手；建议抽 `packages/assistant-ui` 复用，避免两份 |
| `packages/assistant-ui/` | 可选新增 | 共享 Vue 组件包，`apps/map` 与 `apps/cesium-map` 共用；本轮不强行做 |

> 如果产品宿主确定是 Angular，把上述 Vue 组件换成 `@copilotkit/angular` 的等价组件；`InterruptBridge` 的“必须显式激活 interrupt”这一条要在 Angular 包上重新验证。

---

## 5. 能力注册表双视图

### 5.1 单一真源

真源仍是 `apps/map/capabilities.json`（以及 `apps/cesium-map/capabilities.json`），由 `packages/capability-spec/src/validate.ts` 校验。`packages/capability-spec/src/types.ts:15` 的 `Capability` 已经包含：

- `kind?: "readonly" | "mutation" | "destructive" | "long_running"`（`:4`）
- `danger?: boolean`（`:30`，显式策略，优先于 kind）

本 spike 给 `apps/map/capabilities.json` 的 8 个能力补了 `kind`（`zoom_in/zoom_out/locate` = readonly；`add_layer/draw_start/switch_basemap` = mutation；`remove_layer/draw_clear` = destructive）。cesium 的清单原本就有 `kind`。**没有新增第二份工具清单。**

### 5.2 一个 JSON Schema 生成函数

新增 `packages/capability-core/src/views.ts`：

```ts
export function toJsonSchema(cap: Capability): JsonSchema {
  const properties = Object.fromEntries(
    (cap.params ?? []).map((p) => [
      p.name,
      {
        type: p.type,
        ...(p.description ? { description: p.description } : {}),
        ...(p.enum ? { enum: p.enum } : {}),
      },
    ]),
  );
  return {
    type: "object",
    properties,
    required: (cap.params ?? []).filter((p) => p.required).map((p) => p.name),
    additionalProperties: false,
  };
}
```

### 5.3 三个视图都从它派生

**OpenAI tools 视图**（给支持 function calling 的模型）：

```ts
export function toOpenAiTool(cap: Capability) {
  return {
    type: "function",
    function: {
      name: cap.id,
      description: `${cap.description}\nWhen to use: ${cap.whenToUse}`,
      parameters: toJsonSchema(cap),
    },
  };
}
```

**MCP 视图**（给 MCP 客户端；与现有 `CALL_CAPABILITY_TOOL` 并存）：

```ts
export function toMcpTool(cap: Capability) {
  return { name: cap.id, description: cap.description, inputSchema: toJsonSchema(cap) };
}
```

> 现有 `packages/capability-mcp/src/tool.ts:8` 的 `CALL_CAPABILITY_TOOL` 是「一个元工具 + id 白名单」的形态，`packages/capability-mcp/src/server.ts:32` 只暴露它。KR4 的实测结论是 53 接口规模下 flat/元工具更优，所以**默认不要**把 8 个能力全量注册成独立 MCP tool。`toMcpTool` 产物用于需要 per-capability 工具视图的客户端或调试面板；默认运行时仍用元工具，二者不冲突。

**OpenAPI 3.1 视图**（给 REST/文档/第三方集成）：

```ts
export function toOpenApi(spec: CapabilitySpec) {
  const paths = Object.fromEntries(
    spec.capabilities.map((cap) => [
      `/capabilities/${cap.id}`,
      {
        post: {
          operationId: cap.id,
          summary: cap.name,
          description: `${cap.description}\nWhen to use: ${cap.whenToUse}`,
          requestBody: {
            required: true,
            content: { "application/json": { schema: toJsonSchema(cap) } },
          },
          responses: { "200": { description: "能力执行结果" } },
        },
      },
    ]),
  );
  return { openapi: "3.1.0", info: { title: spec.name, version: spec.version }, paths };
}
```

> 注意：这些 `POST /capabilities/{id}` 是**描述视图**，不是真实 REST 端点。真实执行仍走 WS 桥。若外部系统真要 REST 调用，再加一层薄 shim（把 HTTP 请求转成 bridge 请求），不要把这个 OpenAPI 当已有服务。

### 5.4 生成与落点

- 扩展 `packages/capability-core/src/generate.ts`（`:45` 的 `generate`）：在现有 wiki 产物旁增加 `views/openai-tools.json`、`views/mcp-tools.json`、`views/openapi.json`；或者新增 `generateViews(specPath, outDir)`，由 `apps/map-chat-server` 的 `predev/prestart` 调用。
- 现有 `buildCapabilityIndex`（`packages/capability-core/src/wiki.ts:205`）已经保留 `kind`/`danger`，视图生成直接复用它或复用 spec，不要重新解析 JSON。
- 测试：`packages/capability-core/src/views.test.ts` —— 对同一份 spec 断言三个视图的参数名/类型/required 完全一致；断言 `kind` 缺失时按 readonly、`danger:true` 覆盖为 destructive。

---

## 6. 审批门与留痕

### 6.1 三级判定放在哪一层

**放在后端，位于「工具调用决定」与「能力运行时派发」之间。** 具体是：

- `apps/map-chat-server/src/approval-gate.ts`（新增）：纯函数 `tierOf(cap)` + 审批 token 的签发/校验。
- `packages/capability-mcp` 的 `runConfirmed` 路径作为**第二道防线**：即使有人绕过 HTTP 层直接调 MCP，写/破坏性操作没有有效 token 也不能执行。
- **不要**只放在系统提示词里（模型可以被诱导）、**不要**只放在页面里（页面可以被别的 WS 客户端调用）、**不要**只放在前端 UI 里（审批 UI 只是展示）。

判定规则（与 `packages/capability-spec/src/types.ts` 对齐）：

| `kind` | 级别 | 是否需要审批 | 说明 |
|---|---|---|---|
| `readonly`（缺省） | 读 | 否 | 自动执行，审计 `decision:"auto"` |
| `mutation` | 写 | 是 | 标准审批 |
| `destructive` | 破坏性 | 是 + 二次确认 | 审批 payload 需回显能力 id（如 `confirm:"remove_layer"`） |
| `long_running` | 写（保守） | 是 | 可能产生副作用，按写处理 |
| `danger:true` | 破坏性 | 是 + 二次确认 | 显式策略优先于 kind |

### 6.2 审批 token 流程

复用现有的确认 token 机制，不要另造一套：

1. 模型/编排决定调用 `remove_layer`。后端 `tierOf` 判为 `destructive`。
2. 后端**先不执行**，生成一次性 token（`randomUUID`），记录：`threadId/runId/toolCallId/capabilityId/paramsHash/tier/issuedAt/expiresAt/actor`。
3. 后端发 `TOOL_CALL_START/ARGS/END`，然后 `RUN_FINISHED {outcome:{type:"interrupt", interrupts:[{id:token, reason:"tool_approval", toolCallId, responseSchema, metadata}]}}`。
4. 前端 `#interrupt` 槽显示审批卡片；用户点「批准」→ `resolve({approved:true, decidedBy})`；`useInterrupt` 发新 run，`resume:[{interruptId:token, status:"resolved", payload}]`。
5. 后端 `consumeApproval(token, threadId, payload)`：校验存在性、会话绑定、TTL、一次性、`paramsHash`（参数只能来自服务端记录，不能由客户端改）；破坏性还要校验 `confirm` 回显。
6. 校验通过 → 调能力运行时/桥执行 → 写审计 → 发 `TOOL_CALL_RESULT` + 文本 + `RUN_FINISHED success`。
7. 拒绝/取消/过期 → 审计 `rejected` → `TOOL_CALL_RESULT` 内容为“未执行” → `RUN_FINISHED success`；token 无效 → `RUN_ERROR {code:"INVALID_APPROVAL"}`。

现有可复用的部分：

- `packages/capability-mcp` 的 `confirmToken` + `runConfirmed` + `paramsHash`（工具层已经做了参数一致性校验）。
- `apps/map-chat-server/src/index.ts:72` 的 `confirmOwners`（token→session 归属）、`:88` 的 `tapConfirms`（从事件流登记 token）、`:151` 的 `/api/confirm`（会话归属校验 + 一次性消费）。
- 新增的 AG-UI 路径应复用同一份 token 存储，而不是再维护一个 `Map`；否则两套 token 会漂移。

### 6.3 审计字段与落盘

最小字段（对应结论 3）：

```ts
type AuditEntry = {
  id: string;              // 记录 id
  at: string;              // ISO 时间
  actor: string;           // 决策人：auto 时为 "agent"，人工时为登录用户 id
  input: string;           // 触发这轮操作的用户原话
  action: string;          // 能力 id，如 remove_layer
  tier: "read" | "write" | "destructive";
  params: Record<string, unknown>; // 已脱敏
  decision: "auto" | "blocked_pending_approval" | "approved" | "rejected";
  result: string;          // 执行结果/拒绝原因
  threadId: string;
  runId: string;
  toolCallId: string;
  approvalToken?: string;
  app?: string;            // map / cesium-map
};
```

- **落盘位置（建议）**：`apps/map-chat-server/.audit/audit.jsonl`，追加写，一行一条；运行时生成，`.gitignore` 忽略。生产换成追加型存储（DB/日志平台/WORM），并设置保留期。
- **写两次**：拦截时写 `blocked_pending_approval`；批准/拒绝时写 `approved`/`rejected`。两次用同一个 `approvalToken` 关联，形成完整链路。
- **失败策略**：写/破坏性操作**审计写失败就不执行**（fail closed）；只读操作审计失败记录告警但可继续。
- **脱敏**：`params` 复用 `packages/core` 的 `looksLikeCredential` / `redactPaths` 思路，密钥、token、cookie 不进审计。
- **决策人来源**：生产必须从会话/反向代理认证上下文取，**不能信任**前端 `payload.decidedBy`。spike 里用 `demo-user` 只是为了演示字段。

### 6.4 与现有 `/api/confirm` 的关系

- 旧对话页：`/api/chat` 触发模型 → SSE `tool` 事件里出现 `NEEDS_CONFIRM` + `confirmToken` → 前端 POST `/api/confirm`（带 `X-Confirm-Session`）→ 执行。
- 新 AG-UI 前端：`POST /agui` → `RUN_FINISHED interrupt` → `resume` → 后端消费 token → 执行。
- 两者可以共用 token 存储和 `runConfirmed`，但**入口不同**。迁移期保留 `/api/confirm`；新前端不再需要 `X-Confirm-Session` 头，会话绑定改由 `threadId` 承担。不要在一个请求里混用两套。

---

## 7. 要改的文件 + 要新增的接口（清单）

### 7.1 现有文件（带行号）

| 文件:行 | 改什么 |
|---|---|
| `apps/map-chat-server/src/events.ts:5` | `Out` 类型保持；新增 `toAgui()` 适配器（建议放新文件，不把这个文件撑大） |
| `apps/map-chat-server/src/events.ts:39` | `publish()` 保持旧 SSE；AG-UI 需要独立的帧缓冲/序号 |
| `apps/map-chat-server/src/events.ts:50` | `route()` 的 5 个分支是映射来源；不要改旧行为 |
| `apps/map-chat-server/src/events.ts:100` | `handle()` 的 `Last-Event-ID` 回放仅服务旧 `EventSource`；AG-UI 不复用（见 §3.4） |
| `apps/map-chat-server/src/index.ts:144` | 保留 `/api/events` |
| `apps/map-chat-server/src/index.ts:151` | 保留 `/api/confirm`；把 token 存储抽成共享模块供 `/agui` 复用 |
| `apps/map-chat-server/src/index.ts:181` | 保留 `/api/chat` |
| `apps/map-chat-server/src/index.ts`（新增路由） | `POST /agui`、`GET /agui/health`、`GET /audit` |
| `apps/map-chat-server/src/opencode.ts` | 能力运行时/桥的派发入口；审批门要包在它前面 |
| `apps/map/src/main.ts:30` | `invoke()` 保留；页面能力执行不变 |
| `apps/map/src/main.ts:44` | `window.exoMap` 保留；CopilotKit 不直接调用 |
| `apps/map/src/main.ts:54` | WS 连接保留；与 AG-UI 通道无关 |
| `apps/cesium-map/src/client.ts:54` | 同上（Cesium 页的 bridge 客户端） |
| `packages/capability-spec/src/types.ts:4` | `CapabilityKind` 已存在；不改 |
| `packages/capability-spec/src/types.ts:24` | `kind?` 已存在；不改 |
| `packages/capability-spec/src/types.ts:30` | `danger?` 已存在；不改 |
| `packages/capability-core/src/wiki.ts:205` | `buildCapabilityIndex` 已带 `kind/danger`；视图生成可复用 |
| `packages/capability-core/src/generate.ts:45` | 增加视图产物（openai/mcp/openapi） |
| `packages/capability-mcp/src/tool.ts:8` | `CALL_CAPABILITY_TOOL` 保持；加 tier 校验作为第二道防线 |
| `packages/capability-mcp/src/server.ts:32` | 工具列表保持元工具；可选加 per-capability 视图 |
| `packages/capability-mcp/src/bridge.ts:118` | `startBridge` 不改；审批通过后才调用 |
| `apps/map/capabilities.json` | 补 `kind`（本分支已做） |
| `.gitignore` | 加 `.audit/`（本分支已做） |

### 7.2 新增文件与接口

| 文件 | 导出接口 |
|---|---|
| `apps/map-chat-server/src/agui.ts` | `type AguiContext = {threadId; runId}`；`createAguiAdapter(): (out: Out, ctx: AguiContext) => AguiEvent[]`；`sseFrame(event): string` |
| `apps/map-chat-server/src/approval-gate.ts` | `type Tier`；`tierOf(cap): Tier`；`requiresApproval(tier): boolean`；`issueApproval(req): ApprovalRecord`；`consumeApproval(token, threadId, payload): Result` |
| `apps/map-chat-server/src/audit.ts` | `type AuditEntry`；`appendAudit(entry): void`；`listAudit(limit?): AuditEntry[]` |
| `packages/capability-core/src/views.ts` | `toJsonSchema(cap)`；`toOpenAiTool(cap)`；`toMcpTool(cap)`；`toOpenApi(spec)`；`generateViews(specPath, outDir)` |
| `apps/map/src/assistant/AssistantPanel.vue` | Vue 组件；`Props = { runtimeUrl?: string; agentId: string }` |
| `apps/map/src/assistant/InterruptBridge.vue` | 无导出；内部 `useInterrupt({agentId})` |
| `apps/map/src/assistant/mount.ts` | `mountAssistant(options): void` |
| `apps/map/vite.config.ts` | Vite 配置；`__EXO_AGUI_URL__` 注入 |
| `apps/agui-spike-server/*` | spike 后端（本分支已交付） |
| `apps/agui-spike-web/*` | spike 前端（本分支已交付） |
| `docs/agui-copilotkit-plan.md` | 本文档 |

---

## 8. spike 自测步骤与真实输出

### 8.1 启动

```bash
pnpm install
pnpm --filter @exoskeleton/capability-spec build
pnpm --filter @exoskeleton/agui-spike-server build
pnpm --filter @exoskeleton/agui-spike-server start   # http://127.0.0.1:4099
pnpm --filter @exoskeleton/agui-spike-web dev        # http://localhost:5178
```

### 8.2 curl 抓事件流

```bash
curl -sN -X POST http://127.0.0.1:4099/agui \
  -H "content-type: application/json" \
  --data '{"threadId":"curl-demo","runId":"curl-run-1","messages":[{"role":"user","content":"放大一级，然后删掉管线图层"}]}'
```

真实输出（截断）：

```text
data: {"type":"RUN_STARTED","threadId":"curl-demo","runId":"curl-run-1","protocolVersion":"1.0"}
data: {"type":"TEXT_MESSAGE_START","messageId":"b6dccda6-...","role":"assistant"}
data: {"type":"TEXT_MESSAGE_CONTENT","messageId":"b6dccda6-...","delta":"先执行只读操作「"}
data: {"type":"TEXT_MESSAGE_CONTENT","messageId":"b6dccda6-...","delta":"放大地图」。"}
data: {"type":"TEXT_MESSAGE_END","messageId":"b6dccda6-..."}
data: {"type":"TOOL_CALL_START","toolCallId":"5af662cd-...","toolCallName":"zoom_in"}
data: {"type":"TOOL_CALL_ARGS","toolCallId":"5af662cd-...","delta":"{\"delta\":1}"}
data: {"type":"TOOL_CALL_END","toolCallId":"5af662cd-..."}
data: {"type":"TOOL_CALL_RESULT","messageId":"b6ea62f0-...","toolCallId":"5af662cd-...","content":"地图已放大到 11 级","role":"tool"}
data: {"type":"TEXT_MESSAGE_START","messageId":"47e7e5d7-...","role":"assistant"}
data: {"type":"TEXT_MESSAGE_CONTENT","messageId":"47e7e5d7-...","delta":"注意，这是破坏性"}
data: {"type":"TEXT_MESSAGE_CONTENT","messageId":"47e7e5d7-...","delta":"操作「删除临时图"}
data: {"type":"TEXT_MESSAGE_CONTENT","messageId":"47e7e5d7-...","delta":"层」，必须确认后"}
data: {"type":"TEXT_MESSAGE_CONTENT","messageId":"47e7e5d7-...","delta":"才能执行。"}
data: {"type":"TEXT_MESSAGE_END","messageId":"47e7e5d7-..."}
data: {"type":"TOOL_CALL_START","toolCallId":"6ac54785-...","toolCallName":"remove_layer"}
data: {"type":"TOOL_CALL_ARGS","toolCallId":"6ac54785-...","delta":"{\"name\":\"管线\"}"}
data: {"type":"TOOL_CALL_END","toolCallId":"6ac54785-..."}
data: {"type":"RUN_FINISHED","threadId":"curl-demo","runId":"curl-run-1","outcome":{"type":"interrupt","interrupts":[{"id":"58301d13-...","reason":"tool_approval","message":"破坏性操作「删除临时图层」需要审批：{\"name\":\"管线\"}","toolCallId":"6ac54785-...","responseSchema":{"type":"object","required":["approved"],"properties":{"approved":{"type":"boolean"},"decidedBy":{"type":"string"}}},"metadata":{"capabilityId":"remove_layer","tier":"destructive","params":{"name":"管线"}}}]}}
```

### 8.3 页面真实渲染（Orca 内置浏览器 DOM 断言）

发送「放大一级，然后删掉管线图层」后，页面快照（节选）：

```text
- StaticText "放大一级，然后删掉管线图层"
- paragraph
  - StaticText "先执行只读操作「放大地图」。"
- paragraph
  - StaticText "注意，这是破坏性操作「删除临时图层」，必须确认后才能执行。"
- strong
  - StaticText "写操作工具"
- code
  - StaticText "remove_layer"
- StaticText "{\"name\":\"管线\"}"
- emphasis
  - StaticText "inProgress"
- article
  - heading "写操作待审批" [level=2]
  - paragraph
    - StaticText "破坏性操作「删除临时图层」需要审批：{\"name\":\"管线\"}"
  - code
    - StaticText "token a148a392-1798-4f84-898c-a13cd0c3f5dd"
  - button "批准并执行"
  - button "拒绝"
```

点击「批准并执行」后：

```text
- emphasis
  - StaticText "complete"
- paragraph
  - StaticText "审批通过：已删除图层「管线」，剩余 1 层。"
```

截图：`C:\Users\soeaz\AppData\Local\Temp\orca-browser-screenshots\22f1699c-ec49-4084-a690-de93a6e61a5f-screenshot.png`（审批卡片状态，121 KB）。

### 8.4 审计真实输出（节选）

```json
[
  {
    "actor": "agent",
    "at": "2026-12-12T04:05:33.779Z",
    "input": "放大一级，然后删掉管线图层",
    "action": "remove_layer",
    "tier": "destructive",
    "params": { "name": "管线" },
    "decision": "blocked_pending_approval",
    "result": "等待人工审批，未执行",
    "threadId": "0ac8b27f-...",
    "runId": "89413e3b-...",
    "toolCallId": "850753cb-...",
    "approvalToken": "a148a392-..."
  },
  {
    "actor": "demo-user",
    "at": "2026-12-12T04:05:55.625Z",
    "input": "放大一级，然后删掉管线图层",
    "action": "remove_layer",
    "tier": "destructive",
    "params": { "name": "管线" },
    "decision": "approved",
    "result": "已删除图层「管线」，剩余 1 层",
    "threadId": "0ac8b27f-...",
    "runId": "7af9e981-...",
    "toolCallId": "850753cb-...",
    "approvalToken": "a148a392-..."
  }
]
```

### 8.5 自动化测试

```bash
pnpm --filter @exoskeleton/agui-spike-server test
pnpm --filter @exoskeleton/agui-spike-web build
```

本分支实测：`7 tests / 7 pass / 0 fail`；前端 `vue-tsc --noEmit && vite build` 通过（bundle 约 1.4 MB，gzip 393 KB，CopilotKit + zod + AG-UI 的体积，生产建议懒加载）。

测试覆盖：

- 三级映射与 `danger` 覆盖；
- 审批 token 一次性、会话绑定、过期；
- 现有 `Out`→AG-UI 适配器的事件顺序；
- 端到端：只读自动执行 + 写操作 interrupt + 批准后执行 + 审计 + token 重放拒绝；
- 纯只读不触发审批；
- 无能力意图时给引导文本。

---

## 9. 风险与遗留

### 9.1 必须拍板/确认的

1. **生产 agent 接入方式**：`agents__unsafe_dev_only` 只能开发用；`selfManagedAgents` 需要 Enterprise license；否则加 CopilotKit Runtime。三者选一，涉及授权/部署成本。
2. **Vue 还是 Angular**：Vue 包已实测可用；Angular 包 0.7.0，版本线落后，必须先做独立 spike，不能直接承诺。
3. **RC 风险**：v2 是 `2.0.0-rc.75`，且 rc.76 发布破损。锁精确版本；升级前跑本 spike 的 7 条测试和页面断言。
4. **断线续传**：现有 `Last-Event-ID` 不能自动复用；要么上 Runtime，要么自定义 HttpAgent + run 级重放。不要在需求里写“已支持续传”。

### 9.2 技术风险

- **Vue 包成熟度**：`PARITY.md` 明确“没有每次 PR 都跑的完整 Vue 浏览器/运行时矩阵”；`#interrupt` 需要手动 `useInterrupt()` 激活就是例子。UI 组件可能有其他边角，接入前要逐项验收。
- **bundle 体积**：CopilotKit + zod + AG-UI 约 393 KB gzip；地图页如果本来就重，考虑把助手面板做成异步 chunk，或只在需要时挂载。
- **CORS/鉴权**：spike 用 `Access-Control-Allow-Origin: *` 且无鉴权；生产必须同源反代 + 会话鉴权，`decidedBy` 从服务端会话取。
- **审计可信度**：本地 JSONL 可被进程/磁盘篡改；生产要追加型/WORM 存储 + 保留期 + 脱敏。
- **模型不确定性**：spike 是确定性编排，不接模型；真实接入后模型可能给出清单外的能力 id，必须保留 `findCapability` 校验和 `TOOL_CALL_RESULT` 失败路径。
- **页面未连接**：写操作批准后如果地图页没连 8099，执行会失败；要把现有 `NO_BRIDGE`/超时错误映射成工具结果，并写审计 `result` 失败，不能假装成功。
- **参数漂移**：审批后必须用服务端记录的 `params` 执行，不能接受客户端 resume 里再带的参数；`paramsHash` 校验要保留。

### 9.3 本分支的遗留（明确没做）

- 没有改真实的 `apps/map-chat-server` 路由；spike 是独立 server，映射表和适配器已用单元测试证明。
- 没有接真实模型/opencode 事件；spike 是脚本化事件源。
- 没有实现网络断线重放（只实现 HITL interrupt/resume）。
- 没有验证 Angular。
- 没有把 Vue 面板挂进 `apps/map`；spike 是独立页面。
- 没有做生产鉴权、审计存储、限流、CSP。
- 截图在临时目录，未入库（DOM 断言已足够复现）。

---

## 10. 行动项（建议顺序）

1. **确认生产 agent 接入方式**（Runtime / Enterprise / 开发期直连），这决定部署形态和成本。
2. **确认宿主框架**（Vue / Angular）；Angular 先做 1 天 spike 验证 `@copilotkit/angular@0.7.0` 的 provider/chat/interrupt 三件事。
3. 在 `apps/map-chat-server` 落 `POST /agui` + `agui.ts` + `approval-gate.ts` + `audit.ts`，复用现有 `runConfirmed` token。
4. 在 `packages/capability-core` 落 `views.ts`，把 OpenAI/MCP/OpenAPI 三视图生成进构建产物，补一致性测试。
5. 在宿主壳层接 `CopilotKitProvider` + 聊天面板 + `#interrupt` 审批 UI；地图页只加挂载点，不动 WS 桥。
6. 用本 spike 的 7 条测试 + DOM 断言做回归门槛；升 CopilotKit 版本必须重跑。
