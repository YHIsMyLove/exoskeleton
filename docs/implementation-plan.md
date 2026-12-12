# 外骨骼实施计划（三方案收口）

> 日期：2026-12-12｜分支：`docs/implementation-plan`｜性质：实施文档，不改运行代码
> 输入：A 聚合架构 `docs/aggregation-architecture.md` @ `803ea5d`；B 搜索与暴露 `docs/search-exposure.md` @ `0ebdbec`；C AG-UI `docs/agui-copilotkit-plan.md` @ `d00b510`
> 行号基线：`ef924a9`（三份方案的共同基线）。`main` 已在其上合入 `packages/agent-server`、鉴权/审计/限流与 WS 握手，合入后行号会偏移，M0 结束需重新核对一次。

---

## 1. 结论摘要

本期把三份方案收口为**一个 `exo-gateway` 进程、一个监听端口 `EXO_PORT=4097`**：聊天、旧 SSE、AG-UI、对外 MCP（默认零工具）、能力桥、静态 UI、注册表与审计全部挂在同一个 `http.Server` 上；opencode 仍是受管子进程，第一阶段按「宿主预装 + 版本校验」过渡。能力注册表以 descriptor 为唯一真源，`capability-core` 生成同一份索引，`catalog.ts` 只负责 prompt 渲染，`views.ts` 只做工具/文档投影；审批以 B 的 `policy.ts` 为准，C 的 `gate.ts`/`approvals.ts` 只保留为 spike 参考；审计统一为一份 JSONL 记录，保留 90 天、脱敏、被拒也留痕。前端锁 `@copilotkit/vue@2.0.0-rc.75`，`/agui` 同进程挂 CopilotKit runtime；Vue 已验证，Angular 明确标为**未验证**；UI 组件主命令统一为 `pnpm dlx @exoskeleton/cli add ui`。

| 阶段 | 范围 | 依赖 | 人日 | 回滚开关 |
| --- | --- | --- | ---: | --- |
| M0 | 基线整合：`main`（≥`45393b0`）与 B 分支代码并入实施分支 | — | 3 | 分支回退 |
| M1 | 单进程单端口：gateway、路由、静态页、`/bridge`、`EXO_PORT=4097` | M0 | 5 | `EXO_LEGACY_LAUNCH=1` |
| M2 | 注册表与双视图：descriptor、source-aware 索引、flat/top-k、views | M1 | 5 | `EXO_REGISTRY_MODE=legacy` |
| M3 | 审批与审计：B `policy.ts` 为准、统一记录、90 天保留 | M2 | 3 | `EXO_POLICY_MODE=legacy`、`EXO_AUDIT_FAIL_OPEN=1` |
| M4 | `/agui`：同进程 CopilotKit runtime、interrupt/resume、旧 SSE 保留 | M3 | 4 | `EXO_AGUI=0` |
| M5 | 前端：`ui-core`/`ui-vue`、CLI、Vue island；Angular 不做交付 | M4 | 4 | 摘除挂载点 |
| M6 | 离线包、启动器、回归与文档 | M1–M5 | 3 | 旧打包脚本 |
| **合计** |  |  | **27** | 另建议 5 人日缓冲，排期按 **32 人日** |

---

## 2. 目标架构

### 2.1 一句话与拓扑

**一个 `exo-gateway` 进程、一个监听端口 `EXO_PORT`（默认 `4097`），聚合自有能力；opencode 作为受管子进程；不聚合第三方上游 MCP。**

```
浏览器 / MCP 客户端
        │
        ▼
┌──────────────────────── exo-gateway（单进程，单端口 4097）────────────────────────┐
│ http.Server                                                                       │
│  ├─ GET  /api/health          就绪、版本、registry/agui/audit 状态                 │
│  ├─ POST /api/chat            旧对话入口                                           │
│  ├─ GET  /api/events          旧 SSE（delta/tool/status/done/error），保留          │
│  ├─ POST /api/confirm         旧确认入口，X-Confirm-Session                        │
│  ├─ POST /agui                CopilotKit runtime（同进程），AG-UI 主入口            │
│  ├─ POST /mcp                 对外 MCP：默认 tools/list = []，无 call_capability     │
│  ├─ POST /api/registry/*      注册表查询/重载（管理员）                             │
│  ├─ GET  /api/audit           审计查询（管理员）                                   │
│  ├─ GET  / 、/map/*           静态 UI（同源）                                      │
│  └─ UPGRADE /bridge           页面能力桥（WebSocket noServer）                     │
│                                                                                   │
│ registry → capability-index → { catalog / views / bridge / policy / audit }        │
│ chat-service → agent-runtime → opencode 子进程（宿主预装 + 版本校验）               │
│ capability-runtime → bridge-hub → 页面 window.exoMap / createExoCesium            │
└───────────────────────────────────────────────────────────────────────────────────┘

进程内 loopback 临时端口（或 stdio）：/mcp/agent，仅供 opencode 的 call_capability；
不挂在 EXO_PORT 上，不对宿主外暴露。
```

**「单进程」的准确含义**：对外只有一个监听端口、一个服务进程；opencode 仍是子进程（`apps/map-chat-server/src/opencode.ts:210-293` 的 `createOpencode` 模式），由 gateway 监督和回收。「纯 HTTP 改造 opencode」单独立项，不在本期。

### 2.2 端口与配置

| 配置 | 口径 |
| --- | --- |
| 服务端口 | `EXO_PORT`，默认 **4097**；A 文档中的 4098 全部作废 |
| 监听地址 | `gateway.host` / `EXO_HOST`，默认 `127.0.0.1`；非回环必须配 API Key |
| 配置优先级 | 环境变量 > `.env.local` > `exo.config.json` 的 `gateway.port` > 旧 `server.port` 别名 > 4097 |
| WS | 不再单开端口；同一 `http.Server` 的 `upgrade` 事件按 `/bridge` 分流。仅 `EXO_LEGACY_LAUNCH=1` 时使用旧 `ws.port=8099` |
| 开发期 Vite | 5175（地图）、5176（对话）、5177（Cesium）只服务开发，不算服务端口；通过 `server.proxy` 把 `/api`、`/agui`、`/mcp`、`/bridge`（`ws: true`）转到 4097 |
| 冲突约束 | 现有 `apps/chat-server` 也监听 4097；gateway 启动时不得同时启动它。旧模式（`EXO_LEGACY_LAUNCH=1`）不启动 gateway |

### 2.3 路径分流表

| 路径 | 协议/方法 | 归属 | 鉴权 | 本期行为 |
| --- | --- | --- | --- | --- |
| `/api/health` | HTTP GET | gateway | 本机放行 | 返回 `ready/degraded`、版本、registry 统计、agui/audit 状态；opencode 未就绪返回 503 + 原因 |
| `/api/chat` | HTTP POST | gateway | 本机放行；非回环 `X-API-Key` | 兼容旧对话页，行为不变 |
| `/api/events` | SSE GET | gateway | 同 `/api/*` | 旧事件流保留；`Last-Event-ID` 回放只服务旧 `EventSource` |
| `/api/confirm` | HTTP POST | gateway | 同 `/api/*` + `X-Confirm-Session` | 旧确认入口；与 AG-UI 共用同一 token 存储 |
| `/agui` | HTTP POST → SSE | CopilotKit runtime（同进程） | 同 `/api/*` | AG-UI 主入口；不另做原生事件端点 |
| `/mcp` | Streamable HTTP | gateway | **必须鉴权** | `tools/list` 默认 `[]`；不暴露 `call_capability`；每能力一个 tool 不在本期 |
| `/mcp/agent` | 不进 `EXO_PORT` | 进程内 loopback 临时端口（或 stdio 兜底） | 仅宿主内部 | 只给 opencode 用；外部不可达 |
| `/bridge` | WebSocket upgrade | gateway | Origin 白名单 + hello token（沿用 `main` 已实现的握手） | 页面能力桥；请求带 `{source,id,params}` |
| `/`、`/map/*` | HTTP GET | gateway 静态 | 公开（页面不含密钥） | 对话页在 `/`，地图页在 `/map/` |
| `/api/registry/*` | GET/POST | gateway | 管理员/Key | `list`、`reload`；可选 `register` 默认关闭 |
| `/api/audit` | GET | gateway | 管理员/Key | 按时间范围查询审计（只读） |

### 2.4 进程内模块边界

| 模块 | 职责 | 不做什么 |
| --- | --- | --- |
| `http-shell` | 路由表、body 读取、JSON/错误响应、CORS | 不碰能力策略 |
| `static` | 托管 `web/map`、`web/chat`，保留只读防穿越 | 不读 descriptor |
| `sse-hub` / `event-adapter` | 旧 SSE 帧、opencode 事件 → `BrowserEvent` | 不改旧 `/api/events` 行为 |
| `agui-runtime` | 同进程 CopilotKit runtime + 进程内 agent adapter；thread/run 映射 | 不新开端口、不新起 runtime 进程 |
| `chat-service` | 会话创建、`promptAsync`、本轮原话注入、确认 token 登记 | 不直接执行能力 |
| `mcp-endpoint` | `/mcp`（零工具）与进程内 `/mcp/agent` 两套 profile | `/mcp` 不放 `call_capability` |
| `capability-runtime` | 白名单、参数校验、三级策略、限流、审计、`runConfirmed` | 不认识 HTTP/WS |
| `bridge-hub` | `noServer` WS；按 `source` 维护活动页；请求/回执匹配 | 不做审批判定 |
| `registry` | 扫描/校验/合并 descriptor、digest、版本、别名、热重载 | 不执行能力 |
| `policy` | 三级判定、限流、token 签发/校验（B 的 `policy.ts` 扩展） | 不写文件、不碰网络 |
| `audit-writer` | 统一记录、按日落盘、90 天清理、脱敏 | 不改变调用结果，除非写失败按 §4.2 处理 |
| `agent-runtime` | 解析宿主预装 opencode、版本校验、拉起/监督/回收 | 不自动下载安装 |
| `supervisor` | 启动顺序、健康检查、信号回收、单实例 | 不承载业务路由 |

**边界规则**：`registry` 是唯一读取 descriptor 的模块；`capability-index` 由 `registry` 产出的条目构建；`catalog`/`views` 只做纯投影；`policy`/`audit` 只被 `capability-runtime` 和 `mcp-endpoint` 调用；`bridge-hub` 只在审批通过后被派发。

---

## 3. 能力注册表与 descriptor

### 3.1 一份真源、双视图、谁产谁消

**真源**：每个来源一份 descriptor 文件（JSON），由 `packages/capability-spec` 校验，由 gateway 的 `registry` 合并。现有 `apps/map/capabilities.json`、`apps/cesium-map/capabilities.json` 不重写：加载时按隐式 `source.id`（`map` / `cesium`）和 `source.type: "manual"` 包装成 descriptor，旧字段原样可用。

| 角色 | 模块 | 产出/消费 |
| --- | --- | --- |
| 生产者（宿主侧） | `packages/core` 的 OpenAPI 生成器；`@exoskeleton/adopt` 前端声明库 | 只产 descriptor，不连中心、不持密钥 |
| 合并者 | `apps/gateway/src/registry/*` | 扫描、校验、digest、版本、别名、冲突拒绝；产出统一 `Capability[]` |
| 索引者 | `packages/capability-core` 的 `buildCapabilityIndex` | 产出带 `source` 的索引/`SearchEntry`；`_capability-index.json` 只是产物 |
| 消费：prompt | `packages/capability-core/src/catalog.ts`（B 新增） | 渲染 system prompt 目录；flat/top-k |
| 消费：工具/文档视图 | `packages/capability-core/src/views.ts`（C 方案，新增） | `toJsonSchema` / `toOpenAiTool` / `toMcpTool` / `toOpenApi` 纯投影 |
| 消费：运行时 | `packages/capability-mcp` | 白名单、bridge hello 过滤、policy、audit |
| 消费：路由 | gateway | `/mcp` 工具列表（本期为空）、`/api/registry/*`、`/api/health` |

**B 的 `catalog.ts` 与 A 的双视图不是两套真源**：`catalog.ts` 只是 prompt 的一种渲染器；`views.ts` 只是同一份 `Capability` 的工具/文档投影。两者都消费 registry 合并后的条目，不各自读文件、不各自维护 id 表。**本期真正接线的只有 prompt 目录与内部 `call_capability`；`/mcp` 零工具，`toMcpTool` 仅作为库和后续「每能力一个 tool」的素材，不接入运行时。**

### 3.2 descriptor 字段

```json
{
  "descriptorVersion": "1.0",
  "source": {
    "id": "map",
    "type": "frontend",
    "name": "OpenLayers 地图",
    "version": "1.0.0",
    "digest": "sha256:...",
    "origin": "apps/map/capabilities.json"
  },
  "capabilities": [
    {
      "id": "zoom_in",
      "name": "放大地图",
      "domain": "view",
      "description": "把地图放大指定级数，默认放大一级",
      "whenToUse": "用户想看清某个区域，说“放大”“靠近”“看细节”时",
      "params": [{ "name": "delta", "type": "number", "required": false, "description": "放大级数，默认 1" }],
      "example": "放大一点",
      "returns": "放大后的缩放级别",
      "risk": "read",
      "kind": "readonly",
      "approval": "auto",
      "timeoutMs": 10000,
      "requires": [],
      "version": "1",
      "status": "active",
      "aliasOf": null,
      "deprecated": false
    }
  ]
}
```

| 字段 | 必填 | 规则 |
| --- | --- | --- |
| `descriptorVersion` | 是 | 当前 `1.0`；不兼容变更升主版本 |
| `source.id` | 是 | `^[a-z][a-z0-9_-]*$`，全局唯一 |
| `source.type` | 是 | `openapi` / `frontend` / `manual` |
| `source.name` / `version` | 否 | 人类可读名 / 来源版本 |
| `source.digest` | 是 | 规范化内容 SHA-256；同 source 同版本不同 digest 视为冲突 |
| `source.origin` | 否 | 文件路径或 URL，仅排查 |
| `capability.id` | 是 | 来源内唯一，`^[a-z][a-z0-9_]*$`；前端能力必须等于页面函数键 |
| `name` / `domain` / `description` / `whenToUse` | 是 | 沿用 `capability-spec` 现有必填 |
| `params` | 否 | `{name,type,required,description,enum?}`；`type` 仅 `string/number/boolean` |
| `example` / `returns` | 否 | 给模型看的一句话 |
| `risk` | 是（新） | `read` / `write` / `destructive`；审批与审计的唯一等级源 |
| `kind` | 否（兼容） | 旧四档；缺省由 `risk` 推导，`danger:true` 视为 `destructive` |
| `approval` | 是（新） | `auto` / `confirm` / `deny`；可收紧，不能把 write/destructive 放宽为 auto |
| `timeoutMs` | 否 | 正整数毫秒；缺省按 risk |
| `requires` | 否 | 来源内 id 数组；跨来源依赖不解析 |
| `version` | 否（新） | 能力级版本；参数/语义破坏性变更递增 |
| `status` | 是（新） | `active` / `draft` / `disabled`；只有 `active` 进 prompt 目录、`/mcp` 和 bridge hello |
| `aliasOf` | 否（新） | 旧 id → 新 id；调用旧 id 解析到新 id，审计记录别名 |
| `deprecated` | 否（新） | 仍可调用，目录标注 |

**id 规则**：内部主键是 `{source, id}`；对模型与工具面统一渲染为 `source__id`（单来源时可保留裸 id 兼容旧前端）。id 一旦发布不可复用；重命名走「新增 id + `aliasOf` + 旧 id `deprecated`」，别名至少保留两个 minor 版本。

### 3.3 注册表加载与失败行为

| 方式 | 适用 | 规则 |
| --- | --- | --- |
| 文件投放（默认） | 离线包/生产/CI | 启动扫 `registry.dirs` 下 `*.json`；一个文件一个 source；校验失败只跳过该文件并记审计 |
| `POST /api/registry/register` | 联调 | 默认关闭；开启后必须鉴权；同 source 同 digest 幂等 |
| `--registry-dir` / `EXO_REGISTRY_DIRS` | 开发/测试 | 单文件或临时目录 |

- 同 source 同 id 重复 → 整个文件拒绝；跨 source 同 id 允许，用 `source__id` 区分。
- 未知 source 的页面 hello 不进 `accepted`，调用返回 `NOT_REGISTERED`，审计 `registry.unknown`；默认 fail-closed。
- `registry.mode=legacy` 时只加载原来的单份 spec，行为回退到 M1。
- 热重载默认「启动扫描 + 显式 `POST /api/registry/reload`」，`fs.watch` 作为可选（Windows/网络盘不可靠）。

### 3.4 目录规模：≤80 / >80

- `capability-core` 的 `FLAT_DIRECTORY_MAX = 80`（B 已实现）。
- `≤80`：`catalog.ts` 全量平铺进 prompt，一行一条 `id｜名称｜参数｜whenToUse`。
- `>80`：按本轮用户原话走 `searchCapabilities` 做 top-k（默认 k=12），零命中退化为只读能力集；空 query 走默认集。
- 外部 MCP 本期零工具，不存在规模问题；未来「每能力一个 tool」另拍时再处理 `tools/list` 规模。

---

## 4. 审批与审计

### 4.1 审批门：以 B 的 `policy.ts` 为准

- **准据**：`packages/capability-mcp/src/policy.ts`（B 分支）是唯一实现；C 的 `apps/agui-spike-server/src/gate.ts`、`approvals.ts` 只保留为 spike 参考，不迁入生产。
- **对齐差异**：
  - `danger:true` → **destructive**（采用 C 的语义；B 原实现判为 write，改一行并补测试）。显式危险标记必须是最高等级。
  - `long_running` → **read**（保留 B 的现状，因为现有 `long_running` 用于量算/绘制模式，不改页面数据）；若后续出现真正改数据的长任务，descriptor 必须写 `risk: "write"`。
  - `write` → **confirm**；`destructive` → **confirm + receipt**（B 已实现一次性回执；C 的 interrupt 审批复用同一 token）。
  - 未知/缺失 kind → **write**（fail-closed）。
- **判定顺序**：`danger:true` > descriptor 显式 `risk` > 旧 `kind` > 默认 `write`；`approval: "deny"` 永远优先。`danger:true` 与显式 `risk` 矛盾时按 destructive 处理，并在注册表记一条告警。

| level | 默认审批 | 执行前 | token/回执 | 审计 |
| --- | --- | --- | --- | --- |
| `read` | `auto` | 本轮白名单 + 参数校验 + 限流 | 无 | 必记 |
| `write` | `confirm` | 同上 + 一次性 token | token + paramsHash + TTL + actor/thread 绑定 | pending → approved/rejected |
| `destructive` | `confirm` | 同上 + 二次确认 | 同上 + `receipt` 原样回传 | pending → approved/rejected |

- **限流**：沿用 B 的滑动窗口 `createRateLimiter`；桶键改为 `${actor}:${id}`；默认 120 次/分钟（`EXO_RATE_LIMIT_PER_MIN`，0 = 关闭）；拒绝写审计 `RATE_LIMITED`。
- **token**：`randomBytes(24).base64url`；一次性，先作废再校验；`paramsHash` 键序无关；绑定 `actor + source + id + paramsHash + threadId/sessionId`；模型永远拿不到可兑换入口。TTL：旧 `/api/confirm` 路径沿用 `EXO_CONFIRM_TTL_MS`（默认 8s）；AG-UI interrupt 路径用 `EXO_APPROVAL_TTL_MS`（默认 5 分钟，人工审批需要时间）。两条路径共用同一个 token 存储，不维护两个 `Map`。
- **执行**：只有 `runConfirmed(token, params, { actor, receipt })` 能派发；执行参数取服务端记录的 params，不接受客户端 resume 里再带的参数；破坏性缺 `receipt` 或回执不符返回 `INVALID_RECEIPT` 并作废 token。
- **第二道防线**：即使有人绕过 HTTP/AG-UI 直接调 MCP，`runConfirmed` 的 token/回执校验仍然生效。

### 4.2 统一审计记录

B 与 C 的审计字段并不一致：B 是 `at/actor/operation/input/level/result/code/detail`，C 是 `id/at/actor/input/action/tier/params/decision/result/threadId/runId/toolCallId/approvalToken`。本期取并集并固定为下面这一份，不再保留两套类型。所有入口（内部 agent、旧 `/api/confirm`、AG-UI interrupt、未来的 `/mcp`）写同一条 JSONL：

```json
{
  "schemaVersion": 1,
  "id": "uuid",
  "at": "2026-12-12T12:34:56.789Z",
  "actor": { "kind": "user", "id": "session-abc" },
  "decision": "approved",
  "source": "map",
  "operation": "map__remove_layer",
  "level": "destructive",
  "input": {
    "params": { "name": "管线" },
    "utterance": "删掉管线图层"
  },
  "result": { "ok": true, "code": null, "durationMs": 42, "summary": "已删除图层「管线」" },
  "threadId": "thread-1",
  "runId": "run-2",
  "toolCallId": "call-3",
  "approvalId": "sha256:...",
  "traceId": "..."
}
```

`approvalId` 只在审批流出现（read/auto 可省略）；`threadId`/`runId`/`toolCallId` 在 MCP 客户端直连时允许缺省。

| 要求 | 字段 | 说明 |
| --- | --- | --- |
| 决策人 | `actor` + `decision` | `actor.kind`: `policy` / `user` / `mcp-client` / `operator`；`decision`: `auto` / `pending` / `approved` / `rejected` / `denied` / `expired` |
| 时间 | `at` | ISO 8601 UTC |
| 输入 | `input` | `params` 为递归脱敏后的对象；`utterance` 为本轮用户原话（截断 500 字符，MCP 调用可缺省） |
| 操作 | `operation` + `level` | `source__id` + `read/write/destructive` |
| 结果 | `result` | `ok` / `code` / `durationMs` / `summary`；被拒也有 `code` |

- **被拒留痕**：白名单、参数、未知 id、限流、token/receipt、策略 `deny` 全部写 `decision: "denied"`，`result.ok=false`。
- **两段式**：审批拦截时写 `decision: "pending"`；批准/拒绝/过期再写一条，用同一个 `approvalId`（token 的 SHA-256）关联，形成完整链路。
- **脱敏**：复用 `redactParams`/`summarizeParams` 的敏感键规则（`token|secret|password|api-key|authorization|credential|cookie|session`）；`approvalId` 只存 hash，绝不落 token 原文；`params` 序列化超过 4KB 时存截断摘要。
- **落点**：`EXO_AUDIT_DIR`（默认仓库根 `.audit/`，gitignore），按 UTC 日期写 `audit-YYYY-MM-DD.jsonl`，追加写。默认同时写 stderr 便于 journal 收集。
- **90 天保留**：`EXO_AUDIT_RETENTION_DAYS=90`；gateway 启动时 + 每 24 小时扫描一次，删除日期早于「今天 − 90 天」的日文件；查询 `GET /api/audit?from&to&limit` 只读当前保留窗口。跨时区统一按 UTC 计算。
- **写失败策略（覆盖 B 的「绝不阻断」）**：`read` 审计失败 → stderr 告警后继续；`write` / `destructive` 审计失败 → **fail-closed**，返回 `AUDIT_UNAVAILABLE`，不执行。理由：写/破坏性操作的留痕是本期硬要求，不能出现「执行了但没记录」。此条与 C 的 spike 策略一致，需在 M3 补测试。
- **落库位置分工**：`packages/capability-mcp/src/audit.ts` 只定义唯一 `AuditRecord` 与 append sink；`apps/gateway/src/audit/*` 负责日文件、90 天清理、查询。`main` 的 `packages/capability-mcp/src/security.ts` 里的旧 `AuditRecord`/`writeAudit` 在 M0/M3 合并，不保留第二份格式。

---

## 5. 前端

### 5.1 AG-UI 与 CopilotKit runtime

- **`/agui` 同进程挂 CopilotKit runtime**：gateway 内 import `@copilotkit/runtime`，把它的 Node/HTTP handler 挂到 `/agui`；**不**手写原生 AG-UI SSE 端点，也**不**另起 runtime 进程或端口。
- **进程内 agent adapter**：实现一个 `AbstractAgent`（`@ag-ui/client`）适配器，把 opencode 的 `Out` 事件（`apps/map-chat-server/src/events.ts:4-10`）转成 AG-UI 事件，供 runtime 消费；threadId/runId 由 chat 会话映射。C spike 的 `apps/agui-spike-server/src/{legacy.ts,agent.ts}` 与 `test/agui.test.ts` 作为映射与顺序断言的参考，不把 spike server 搬进生产。
- **生产接入方式**：`agents__unsafe_dev_only` **仅限开发环境**；生产走 gateway 内嵌的 CopilotKit Runtime。若 M4 验证发现 runtime 无法在普通 Node `http.Server` 上同进程挂载，**停下来找协调人重新拍板**，不得私自改为「前端直连 dev-only」或「另起一个 runtime 进程」。`selfManagedAgents` 属于 Enterprise tier，只作为备选，不在本期承诺。
- **断线**：`@ag-ui/client` 忽略 `id:` 且没有 `Last-Event-ID` 自动重连（C 已实测）。runtime 若不能补齐，就按「run 级失败、用户重发」处理；文档与验收都不得写「已支持续传」。
- **旧端点保留**：`/api/chat`、`/api/events`、`/api/confirm` 不变，旧对话页继续可用；AG-UI 与旧 SSE 迁移期并存。

### 5.2 Vue / Angular

| 框架 | 结论 | 本期动作 |
| --- | --- | --- |
| Vue 3 | **已验证可用** | 锁 `@copilotkit/vue@2.0.0-rc.75`；精确版本，不用 `^`/`~`；rc.76 发布破损（依赖 `@copilotkit/markdown@2.0.0-rc.76` 不存在），**禁用** |
| Angular | **未验证** | `@copilotkit/angular@0.7.0`，版本线落后，要求 Angular 22 / RxJS 7.8；只保留薄壳方案，单独立 1 天 spike 验证 provider/chat/interrupt 三件事；本期不做交付、不做承诺 |

- Vue 的 `#interrupt` 槽不会自动激活：必须在 `CopilotKitProvider` 内挂一个调用 `useInterrupt({ agentId })` 的桥接组件（spike 的 `InterruptBridge.vue`，C §1.3 实测）。这是 rc.75 的真实行为，接入文档必须写明。
- Angular 若 spike 失败，降级为 `@ag-ui/client` + 自写极简 UI，或用 Vue island；不得把 Vue 已验证的结论套到 Angular。
- 升级门槛：任何 CopilotKit 升级必须重跑 C spike 的 7 条测试 + 页面 DOM 断言（流式、只读工具、破坏性 interrupt、批准执行、审计、token 重放拒绝）。

### 5.3 UI 组件与 CLI

- 包结构：`@exoskeleton/ui-core`（headless：AG-UI 连接、thread/run 状态、消息 reducer、tool/confirm 卡片模型、重连、错误映射、i18n）；`@exoskeleton/ui-vue`（`ExoChat.vue` + `useExoChat`）；`@exoskeleton/ui-angular` 暂不交付；React 可选、延后。核心逻辑留在依赖里，复制出去的只有展示层。
- **主命令**：`pnpm dlx @exoskeleton/cli add ui`。`npx exo-ui init` 只作为别名保留，不在文档、README、示例里主推。
- 示例：
  ```bash
  pnpm dlx @exoskeleton/cli add ui --framework vue --dir src/exo-ui
  pnpm dlx @exoskeleton/cli add ui --framework vue --dir src/exo-ui --dry-run
  ```
- 行为：检测框架与包管理器（默认 pnpm）；复制 `ExoChat.vue`、`theme.css`、`exo-ui.config.ts`、`README.md`、`slots.md`；**不复制** `ui-core` 源码；打印 `pnpm add @exoskeleton/ui-core @exoskeleton/ui-vue`；默认同名文件停下，`--force` 才覆盖；文件头写生成器版本。
- 样式三层：CopilotKit v2 的 CSS token / `[data-copilotkit]` 变量 → 组件 props/slots → 复制展示层源码。禁止深层选择器、全局 reset、`!important`。
- 地图页共存：`apps/map` 是 vanilla TS，不是 Vue。用 Vue island 在侧栏挂 `AssistantPanel`（`apps/map/src/assistant/mount.ts`），保留 `window.exoMap`、`invoke()`、WS 桥；CopilotKit 不直接调用页面函数，工具执行仍由后端在审批通过后经 `/bridge` 派发。
- 体积：CopilotKit + zod + AG-UI 约 393 KB gzip；助手面板异步 chunk，按需挂载。
- 安全：同源反代，不用 `Access-Control-Allow-Origin: *`；`decidedBy` 从服务端会话取，不信任前端传值。

---

## 6. 分阶段实施计划

> 所有行号以 `ef924a9` 为基线；M0 合入 `main` 后需重新核对。每阶段结束都要求 `pnpm -r build`、`pnpm -r test`、`pnpm -r typecheck`、`pnpm lint` 全绿，且不新增长驻测试服务。

### M0 基线整合（3 人日）

**范围**：把 `main`（至少 `45393b0`，当前 `a0e71b7`）并入实施分支；再把 B 分支 `0ebdbec` 的代码并入；C 分支 `d00b510` 只作为参考与测试素材，不并入 spike app。

- 必带：`packages/agent-server`（`core/sse.ts`、`core/http-shell.ts`、adapters）、`packages/capability-mcp/src/security.ts`（审计/限流/脱敏）、`apps/map-chat-server/src/security.ts`（鉴权）、WS 握手（`main` 的 `3097d16`）。
- 冲突重点：`apps/map-chat-server/src/{index,opencode,events}.ts`；`packages/capability-mcp/src/{tool,server,index,config,bridge}.ts`；`packages/capability-core/src/{search,wiki}.ts`；`tools/pack-offline.ps1`。
- 不并入：`apps/agui-spike-server`、`apps/agui-spike-web`（保留在 C 分支）；`feat/bridge-auth-plan` 的纯函数（`main` 已有实现，避免两套）。
- 验收：构建/测试/类型/格式全绿；记录基线测试数；旧 `start.bat` 仍可启动；不改三份原方案文档。
- 回滚：实施分支回退到合并前。

### M1 单进程单端口（5 人日）

**范围**：新建 `apps/gateway`（旧 `apps/map-chat-server` 保留为薄壳），把现有路由、SSE、确认、MCP host、静态页、桥搬到同一个 `http.Server`；`EXO_PORT` 默认 4097；opencode 版本校验。

- 路由抽取：`apps/map-chat-server/src/index.ts:128-231` → `createChatApp(deps)`；`server.listen`/信号处理移到 gateway。
- MCP host：`apps/map-chat-server/src/opencode.ts:152-207` 改为接受已有 server 或返回 handler，不再 `host.listen(0)` 暴露到 `EXO_PORT`；`/mcp/agent` 仍只绑 loopback 临时端口。
- 桥：`packages/capability-mcp/src/bridge.ts:118-129` 增加 `server`/`noServer` 选项；gateway 在 `upgrade` 事件按 `/bridge` 交给它。
- 静态：`tools/static-server.mjs:35-66` 抽成可 import 的 static handler，保留防穿越。
- 启动器：`tools/start.mjs:34,49-66,92` 只启动/监督 gateway，删除两个静态服务；保留 wiki 生成与健康等待。
- 配置：`exo.config.json:1-24` 增加 `gateway` 块；`apps/map/src/main.ts:8,55`、`apps/map-chat/src/main.ts:8,151-197`、`apps/cesium-map/src/main.ts:6,10` 改同源；两个 Vite 配置加 `base`/proxy。
- opencode：解析宿主预装路径（`opencode.binDir` 或 PATH），执行 `opencode --version`，低于 `EXO_OPENCODE_MIN_VERSION` 直接拒绝启动并给出安装提示；不实现自动下载。
- 验收：`netstat` 只有 4097；`/api/health`、`/api/chat`、`/api/events`、`/api/confirm`、`/bridge`、`/`、`/map/` 全部可用；无 4098/8099/5175/5176 生产监听；Ctrl+C 无孤儿；旧对话页仍能对话。
- 回滚：`EXO_LEGACY_LAUNCH=1` 走旧 `start.mjs`（多端口）。

### M2 注册表与双视图（5 人日）

**范围**：descriptor 扩展、registry 扫描/合并/校验、source-aware 索引与 bridge hello、prompt 目录 flat/top-k、`views.ts` 纯投影。

- schema：`packages/capability-spec/src/types.ts:4,15-38`、`validate.ts:47-101` 增加 envelope 的 `descriptorVersion/source` 与能力级的 `risk/approval/version/status/aliasOf`（全部可选，旧文件不受影响）。
- registry：新增 `apps/gateway/src/registry/*`、`routes/registry.ts`；文件投放默认，`POST /api/registry/reload` 显式重载。
- 索引：`packages/capability-core/src/wiki.ts:182-225` 加 `source`；`generate.ts:44-81` 支持多 descriptor；`packages/capability-mcp/src/capability-index.ts:61-85` 改 source-aware。
- prompt：B 的 `packages/capability-core/src/catalog.ts` 接入 `apps/map-chat-server/src/opencode.ts:89-124`，按 `≤80/>80` 渲染；id 在多来源时渲染 `source__id`。
- 视图：新增 `packages/capability-core/src/views.ts`（`toJsonSchema/toOpenAiTool/toMcpTool/toOpenApi`），只做纯函数与测试，不接 `/mcp`。
- 页面 hello：`apps/map/src/main.ts:44-46`、`apps/cesium-map/src/main.ts:60-63` 增加 `source`；`bridge.ts:49-75,181-258` 按 source 维护活动页。
- 验收：map + cesium 两份 descriptor 同时加载；同名 id 不串；`≤80` flat、`81` top-k；未知 source fail-closed；别名解析；同 source 不同 digest 拒绝；三视图参数/required 一致。
- 回滚：`EXO_REGISTRY_MODE=legacy` 回到单 spec。

### M3 审批与审计（3 人日）

**范围**：以 B 的 `policy.ts`/`audit.ts` 为准，合并 C 的字段与 fail-closed 策略，统一 token 存储与记录格式。

- policy：`packages/capability-mcp/src/policy.ts`（B）改 `danger:true → destructive`；限流桶键 `${actor}:${id}`；`exposureLevel` 作为唯一等级函数。
- runtime：`packages/capability-mcp/src/tool.ts`（B）把 `risk/approval` 判定、actor、token 绑定、receipt 接到 `call`/`runConfirmed`；`server.ts`（B）保持「默认零工具」。
- 审计：`packages/capability-mcp/src/audit.ts`（B）扩为 §4.2 的唯一记录；`apps/gateway/src/audit/*` 做日文件、90 天清理、`/api/audit`。
- 旧入口：`apps/map-chat-server/src/index.ts:68-106,151-179` 的 `confirmOwners`/`tapConfirms`/`/api/confirm` 与 AG-UI 共用 token 存储；`main` 的 `security.ts` 旧 `AuditRecord` 合并删除。
- 验收：三级矩阵；被拒/待确认/批准/拒绝/过期全部有记录；90 天清理可测（注入时钟）；token 只存 hash；写/破坏性审计失败不执行；限流拒绝有记录；无明文密钥。
- 回滚：`EXO_POLICY_MODE=legacy` 回到旧 `danger` 闸门；`EXO_AUDIT_FAIL_OPEN=1` 仅用于紧急恢复（记录告警，不推荐长期开启）。

### M4 `/agui` 与 CopilotKit runtime（4 人日）

**范围**：同进程挂 CopilotKit runtime；进程内 agent adapter；interrupt/resume；旧 SSE 保留。

- 先做 1 天验证门：确认 `@copilotkit/runtime` 能在普通 Node `http.Server` 上同进程挂载，并接受进程内 `AbstractAgent`；runtime 版本必须与 Vue rc.75 兼容，锁精确版本。验证失败即停止并上报，不另起进程。
- 新增 `apps/gateway/src/agui/*`、`apps/gateway/src/routes/agui.ts`；`apps/map-chat-server/src/events.ts:4-10,39,50,100` 的 `Out`/`route`/`publish` 只读复用，不改旧行为。
- interrupt：C 的 `gate.ts`/`approvals.ts` 语义映射到 B 的 token；批准走 `runConfirmed`；拒绝/过期不执行；恢复是新 run。
- 验收：AG-UI 顺序不变量（`RUN_STARTED` 首帧、`RUN_FINISHED/ERROR` 唯一收尾、文本/工具嵌套、`TOOL_CALL_RESULT` 新 messageId）；Vue 客户端流式；只读自动执行；破坏性 interrupt → 批准执行 → 审计；拒绝/过期；`/api/events` 旧行为不变；无第二个监听端口。
- 回滚：`EXO_AGUI=0`（`/agui` 返回 404，旧 UI 继续）。

### M5 前端组件与 CLI（4 人日）

**范围**：`@exoskeleton/ui-core`、`@exoskeleton/ui-vue`、`@exoskeleton/cli add ui`、Vue island；Angular 不做交付。

- 新增 `packages/ui-core`、`packages/ui-vue`、`packages/cli`（bin `exo`/`exoskeleton`）；CLI 主命令 `add ui`，`npx exo-ui init` 只做别名。
- 地图页：`apps/map/src/assistant/{AssistantPanel.vue,InterruptBridge.vue,mount.ts}`；`apps/map/src/main.ts` 末尾挂载；`apps/map/index.html` 加容器；`apps/map/package.json` 加 `vue`/`@copilotkit/vue`/`@ag-ui/client`/`@vitejs/plugin-vue`；`apps/map/vite.config.ts` 加 `vue()` 与 `/agui` 代理。
- 样式：`theme.css` 只放 token；slots 允许改布局；核心逻辑不复制。
- 验收：Vue 示例能对话、能显示工具卡片、能审批；只改 `theme.css` 能换主题；`pnpm dlx @exoskeleton/cli add ui --dry-run` 列出正确文件，`--force` 才覆盖；lockfile 精确锁 `2.0.0-rc.75`；Angular 明确不在验收范围；助手 chunk 懒加载。
- 回滚：摘除 `#assistant` 挂载点，旧 UI 不受影响。

### M6 离线包与回归（3 人日）

**范围**：`tools/start.mjs` 只起 gateway；`tools/pack-offline.ps1` 增加 gateway dist/web/依赖；`start.bat` 不变；`config.js` 默认同源；回归脚本。

- 文件：`tools/start.mjs`、`tools/pack-offline.ps1:22-39,47-56,80-89`、`start.bat`、`apps/map/public/config.js`、`apps/map-chat/public/config.js`、`交付说明.md`。
- 验收：解压 → `start.bat` → 30s 内 `/api/health` ready；`/`、`/map/` 可用；一次能力调用成功；单端口；Ctrl+C 无孤儿；离线包不含第二监听端口。
- 回滚：保留旧 `pack-offline.ps1` 版本标签，按标签重打包。

---

## 7. 与三份原方案的差异清单

| # | 主题 | 原方案说法 | 本期口径 | 落点 |
| --- | --- | --- | --- | --- |
| 1 | 上游 MCP 聚合 | A §1.4/§9.1 建议可做 `/mcp/upstream` 反向代理，列为待拍板 | **先不做**；只聚合自有能力；`packages/mcp` 的 `call_api` 继续留在宿主侧，中心不持目标密钥 | §2.3、§8 |
| 2 | AG-UI 端点 | A §5.5 推荐 gateway 原生实现 AG-UI 协议端点；C 把 Runtime 作为生产建议之一 | **`/agui` 同进程挂 CopilotKit runtime**，不另做原生事件端点、不另起进程/端口 | §2.3、§5.1、M4 |
| 3 | 审计保留 | A §9 把保留期列为待运维拍板；B 默认 stderr/文件；C 建议生产 WORM | **统一 90 天**，脱敏，被拒也留痕；本地按日 JSONL，生产可外送 | §4.2、M3 |
| 4 | 端口 | A 全篇 4098；现状 4098 + 8099 + 5175/5176 | **统一 `EXO_PORT=4097`**；WS 走同端口 `/bridge`；Vite 端口仅开发 | §2.2、M1 |
| 5 | 对外 MCP | A 阶段二「每个能力一个标准 MCP tool」 | `/mcp` **默认零工具**，不暴露 `call_capability`；`/mcp/agent` 仅进程内；**每能力一个 tool 另拍，不在本期** | §2.3、§3.1、§8 |
| 6 | opencode | A/C 都按 `createOpencode` 子进程；未约束安装方式 | 第一阶段**宿主预装 + 版本校验**；纯 HTTP 改造单独立项，不扩范围 | §2.1、M1、§8 |
| 7 | CLI 主命令 | A §5.4 写 `npx @exoskeleton/ui init` / `npx exo-ui init` | 主命令 **`pnpm dlx @exoskeleton/cli add ui`**；`npx exo-ui init` 只作别名，不主推 | §5.3、M5 |
| 8 | 注册表真源 | B 的 `catalog.ts` 与 A 的双视图（OpenAI tools / MCP）各自描述目录 | **descriptor registry 是唯一真源**；`catalog.ts` 是 prompt 渲染器，`views.ts` 是投影；两者都消费同一份条目 | §3.1、M2 |
| 9 | 审批实现 | B 的 `policy.ts`（三级 + 限流）与 C 的 `gate.ts`/`approvals.ts` 两套 | **B 为准**，C 只作 spike 参考；`danger:true → destructive`；write=confirm；destructive=confirm+receipt；`long_running` 暂归 read | §4.1、M3 |
| 10 | 审计字段 | B：`at/actor/operation/input/level/result/code/detail`；C：`id/at/actor/input/action/tier/params/decision/result/threadId/runId/toolCallId/approvalToken` | 合并为 §4.2 一份：`actor` 对象 + `decision` + `source/operation/level/input/result` + thread/run/toolCall + `approvalId`（hash）；统一落点与 90 天 | §4.2、M3 |
| 11 | 审计失败 | B：写失败绝不阻断调用；C：写/破坏性写失败不执行 | **read 告警继续；write/destructive fail-closed** | §4.2、M3 |
| 12 | Angular | A §5.1 称 CopilotKit v2 官方支持 Vue 与 Angular，一套 `ui-core` + 两个薄包装 | **Angular 未验证**（`@copilotkit/angular@0.7.0`，版本线落后）；只保留薄壳方案与后续 spike，不做交付承诺 | §5.2、§8 |
| 13 | Vue 版本 | C 锁 `rc.75`；A 未锁精确版本 | **锁 `@copilotkit/vue@2.0.0-rc.75`**；rc.76 破损禁用；升级需重跑 7 条测试 | §5.2、M5 |
| 14 | 单进程含义 | A 已说明 opencode 仍是子进程 | 沿用，并在文档/验收中明确「单进程 = 单监听端口 + 受管子进程」 | §2.1 |
| 15 | 基线 | A/B/C 均基于 `ef924a9`；`main` 已有 `agent-server`/鉴权/审计/限流 | **M0 先把 `main`（≥45393b0）并入**；否则阶段三会重复实现并产生两套审计/限流 | §8、M0 |

---

## 8. 未决与风险

### 8.1 两条基线的整合前置（最高优先级）

- 三份方案都在 `ef924a9` 上；`main` 在其后合入了 `packages/agent-server`、`apps/map-chat-server/src/security.ts`、`packages/capability-mcp/src/security.ts`（审计/脱敏/限流）与 WS 握手（`main` `3097d16`）。`45393b0` 是最低要求，当前 `main` 已到 `a0e71b7`。
- **M0 必须先做**：把 `main` 合入实施分支，再把 B 的 `0ebdbec` 合入；否则 M3 会出现两套审计/限流，M1 会重复实现 `agent-server` 的 SSE/路由。
- 预期冲突：`apps/map-chat-server/src/{index,opencode,events}.ts`、`packages/capability-mcp/src/{tool,server,index,config}.ts`、`packages/capability-core/src/{search,wiki}.ts`、`tools/pack-offline.ps1`。
- C 的 spike 基于 `ef924a9`，合并 `main` 后其 app 不保证可构建；**不并入 spike app**，只把测试/映射/审批语义作为参考，在 M4/M3 重新实现。
- `review/local-ahead-23` 不动；本计划不基于它。

### 8.2 技术风险

| 风险 | 触发 | 缓解/验收 |
| --- | --- | --- |
| CopilotKit runtime 无法同进程挂载 | `@copilotkit/runtime` 只提供 Next/Express 适配，或要求独立进程 | M4 先做 1 天验证门；失败即上报，不私自改架构 |
| rc.75 是预发布 | 升级/重装拉到 rc.76 或更高 | lockfile 精确锁；CI 校验版本；升级必须重跑 7 条测试 + DOM 断言 |
| Angular 不可用 | 0.7.0 与 Angular 22/RxJS 7.8 不匹配 | 本期不交付；独立 spike 通过后再排期 |
| `agents__unsafe_dev_only` 被误用于生产 | 直接照搬 spike 配置 | 代码与文档明确标注 dev-only；生产只走 gateway 内 runtime |
| AG-UI 断线不能续传 | `@ag-ui/client` 忽略 `id:`/无 `Last-Event-ID` | runtime 能力实测；不能补就按 run 级失败处理，文档不承诺续传 |
| 外部 MCP 零工具破坏既有客户端 | 有客户端依赖 `/mcp` 的工具 | 本期明确零工具；如确有外部需求，走「每能力一个 tool」单独拍板 |
| `/mcp/upstream` 缺失 | 期望统一看到第三方 API | 本期不聚合；`packages/mcp` 留在宿主侧；后续单独立项 |
| 审计本地 JSONL 可篡改 | 本机进程/磁盘 | 90 天 + 脱敏 + 只追加；生产外送 journal/WORM；本地不作为不可抵赖证据 |
| 审计 fail-closed 影响可用性 | 磁盘满/权限错 | 仅 write/destructive；`EXO_AUDIT_FAIL_OPEN=1` 紧急开关；监控审计写失败 |
| 单端口事件循环被大文件/SSE 拖慢 | 静态大文件与长连接共享 | 静态流式返回；SSE 心跳；必要时把静态资源交给反代 |
| 4097 被旧 chat-server 占用 | 两套同时启动 | gateway 启动前 bind 预检 fail-fast；旧模式不启动 gateway |
| opencode 版本漂移 | 宿主预装版本过低/参数变化 | `opencode --version` 校验 + `EXO_OPENCODE_MIN_VERSION`；错误信息给安装指引 |
| EventSource 无法带自定义头 | 旧 `/api/events` 对外监听时无法加 `X-API-Key` | 同源 HttpOnly cookie（`POST /api/session` 换取）或改走 fetch SSE/AG-UI；不要把长期 key 放 query（会进日志/历史） |
| 跨来源 id 冲突 | map/cesium 都有 `layer_load` | 内部 `{source,id}`、外部 `source__id`；registry 冲突拒绝并审计 |
| `long_running` 实为写操作 | 现有归类偏读 | descriptor 显式 `risk:"write"`；评审时逐条确认 |
| 别名长期不清理 | 旧 id 一直可用 | 别名至少保留两个 minor；`deprecated` 标注；后续清理单独立项 |

### 8.3 明确不在本期

- `/mcp/upstream` 代理聚合、`packages/mcp` 的 `call_api` 迁入中心。
- 「每个能力一个 MCP tool」。
- Angular UI 交付与 CopilotKit v2 Angular 承诺。
- opencode 纯 HTTP 改造 / 去掉子进程。
- AG-UI 网络断线续传的完整实现。
- 200+ 能力规模实验（B 已明确单独立 KR）。
- 生产 WORM/不可抵赖审计存储、审计查询 UI。
- `review/local-ahead-23` 的任何合并或改动。
