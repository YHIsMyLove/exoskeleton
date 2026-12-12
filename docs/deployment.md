# 部署说明 · 单进程 gateway（M6）

> 适用版本：M1–M5 合并后（`feat/gateway-impl`）。离线包内附本文件（包根 `部署说明.md`）。
> 目标形态：一个进程、一个端口（默认 4097）同时服务对话页、地图页、`/api/*`、`/bridge` WS 与 `/agui`。

---

## 一、前置条件（先看这条）

**必须使用 opencode-ai 1.19.x。** 当前 `@opencode-ai/sdk` 锁 1.3.2，只解析 1.x 的 server 启动日志；
opencode v2 改成 password 鉴权与新的启动日志，启动会 30s 超时。

- 运行时闸门（`apps/map-chat-server/src/opencode.ts` 的 `assertOpencodeVersion`）会：
  - 低于 `EXO_OPENCODE_MIN_VERSION`（默认 1.19.3）→ 拒绝启动；
  - `>= 2.0.0` → 拒绝启动，并提示改装 `opencode-ai@1.19.x`。
- 因此：**装 1.19.x 之前不要部署**；本机若已是 v2，先安装 1.19.3 并用 `EXO_OPENCODE_BIN_DIR`
  （或 `exo.config.json` 的 `opencode.binDir`）指向它，不要依赖 PATH。
- 打包脚本 `tools/pack-offline.ps1` 在打包时同样断言版本属于 `1.19.x`，不是就失败并打印实际版本。

安装示例（打包机）：

```powershell
npm i opencode-ai@1.19.3 --prefix C:\exo\oc1193
# bin 目录：C:\exo\oc1193\node_modules\opencode-ai\bin
```

其余前置：Windows x64；离线包自带 Node 与 opencode，目标机无需预装。需可访问模型服务
（`EXO_BASE_URL`，OpenAI 兼容，必须 `/v1` 结尾）与有效令牌（`EXO_API_KEY`）。

---

## 二、端口与单端口聚合

| 项 | 默认 | 说明 |
|---|---|---|
| `EXO_PORT` | `4097` | 唯一对外端口；env > `exo.config.json` 的 `gateway.port` > `server.port` |
| `EXO_HOST` | `127.0.0.1` | 局域网访问改 `0.0.0.0`；非本机监听必须配 `EXO_SERVER_API_KEY`（fail-closed） |

同一端口上的路由：

| 路径 | 内容 |
|---|---|
| `/` | 对话页静态（`apps/map-chat/dist`，可用 `EXO_WEB_CHAT_DIR` 覆盖） |
| `/map/` | 地图页静态（`apps/map/dist`，可用 `EXO_WEB_MAP_DIR` 覆盖） |
| `/api/*` | 旧对话/健康接口（`/api/health` opencode 未就绪时返回 503） |
| `/bridge` | 能力桥 WebSocket（普通 HTTP 访问返回 426 upgrade required） |
| `/agui/*` | CopilotKit AG-UI（`EXO_AGUI=0` 时整段 404） |
| `/api/audit`、`/api/registry*` | 只读审计 / 注册表（均仅本机回环） |

启动顺序：HTTP 监听先起（静态页 + 503 健康检查可用）→ registry 加载（失败则 `/api`、`/bridge` 不启动，
fail-closed）→ MCP host → opencode。`tools/start.mjs` 会等 `/api/health` 返回 200 后才打印地址。

---

## 三、开关表

| 开关 | 默认 | 作用 | 注意 |
|---|---|---|---|
| `EXO_LEGACY_LAUNCH` | 关 | `1` = 回退旧多端口：静态页 5175/5176 + 后端 4098 + WS 8099 | 仅回滚用；回滚后 `/agui`、单端口审计/registry 路由不可用 |
| `EXO_REGISTRY_MODE` | `descriptor` | `legacy` = 只读旧单 spec（`capabilities.json`），其余值按 descriptor 多来源合并 | 回滚开关；legacy 下不读 descriptor 的 `approval/risk` |
| `EXO_REGISTRY_RELOAD` | **关** | `1` = 开放 `POST /api/registry/reload`（仅本机回环） | **默认关闭；开启后 reload 只更新网关侧索引/wiki，opencode 的 runtime 工具白名单已在本轮进程内固定，必须重启进程才完整生效** |
| `EXO_POLICY_MODE` | `v2` | `legacy` = 退回 M0 行为（忽略 `danger/risk/approval`，只按 `kind`） | 回滚开关；v2 才区分 read/write/destructive 与 `approval:"deny"` |
| `EXO_AUDIT_FAIL_OPEN` | 关（fail-closed） | `1` = 审计写失败不阻断调用（所有等级继续） | 紧急恢复用；平时保持关闭 |
| `EXO_AUDIT_RETENTION_DAYS` | `90` | 审计日文件保留天数；非法值/≤0 回落 90 | 每日清理早于「今天 −N 天」的 `audit-YYYY-MM-DD.jsonl`（UTC） |
| `EXO_AGUI` | 开 | 仅显式 `0/false/off` 才关闭 `/agui*`（返回 404） | 关闭不影响旧 `/api` SSE |
| `EXO_AUDIT_DIR` | `.audit`（相对进程 cwd） | 审计落盘目录 | 离线包请在包根启动，避免写到别处 |
| `EXO_PORT` / `EXO_HOST` | `4097` / `127.0.0.1` | 见上一节 | |
| `EXO_START_TIMEOUT_MS` | `120000` | `start.mjs` 等 `/api/health` 的上限 | 超时会打印失败并退出 |

优先级统一为：**进程环境变量 > `exo.config.json` > 内置默认**；根目录 `.env.local`、`.env`
（已 gitignore）在启动时自动读取，已存在的真实环境变量优先。

---

## 四、审计

- **唯一落点**：按 UTC 日期切分的 JSONL，`<EXO_AUDIT_DIR>/audit-YYYY-MM-DD.jsonl`，一行一条 `AuditRecord`。
- **保留**：默认 90 天，`EXO_AUDIT_RETENTION_DAYS` 可调；每天清理一次过期文件，只动匹配
  `audit-YYYY-MM-DD.jsonl` 的文件，不碰目录内其它内容。
- **脱敏**：`input.params` 递归脱敏（token/key/secret/password 等字段），用户原话截断 500 字符；
  审批 token 只落 SHA-256，绝不落原文。
- **被拒也留痕**：`decision` 覆盖 `auto / pending / approved / rejected / denied / expired`；
  策略拒绝、用户拒绝、审批过期都会写记录，不因失败而跳过。
- **fail-closed 含义**：工具层写审计失败时**阻断本次调用**（默认），避免“操作发生了但没有记录”；
  `read` 级别只告警。`EXO_AUDIT_FAIL_OPEN=1` 可临时放开，属于紧急恢复手段。
- **容量与轮转建议**：单条约 0.5–2 KB；按每天 1 万次调用估算约 10–20 MB/天、90 天约 1–2 GB。
  建议：① 独立数据盘或 `EXO_AUDIT_DIR` 指向大容量目录；② 外部按日归档/压缩（例如每日把
  `audit-*.jsonl` 同步到日志系统后删除，保留窗口由外部策略决定）；③ 不要把 `EXO_AUDIT_DIR`
  放在会被临时清理工具扫到的目录。
- **查询**：`GET /api/audit?from=YYYY-MM-DD&to=YYYY-MM-DD&limit=200`（仅本机回环，最多 1000 条）。
  接口暂不按 threadId 过滤，返回的记录带 `threadId`，可在客户端过滤；直接查文件用：

```bash
jq -c 'select(.threadId=="<thread-id>")' .audit/audit-*.jsonl
```

- 记录同时镜像到 stderr，systemd/日志收集可直接取；stderr 写失败不影响主路径。

---

## 五、AG-UI（`/agui`）

- 路由：`POST /agui/agent/exo/run`；`EXO_AGUI=0` 时 `/agui*` 一律 404。
- threadId 贯穿：请求 `threadId` → 服务端会话 → `AuditRecord.threadId` / `runId` / `toolCallId`，
  因此**按 threadId 检索会话** = 在审计 JSONL 里按该字段过滤（见上一节 jq 示例）。
- 审批：工具返回 `NEEDS_CONFIRM` 时以 `RUN_FINISHED.outcome=interrupt` 下发，`Interrupt.metadata`
  带 `operation/level`；前端 resume 时回传 `ResumeEntry {interruptId, status}`。
- **上线前置**：真机 opencode 1.19.x 冒烟必须通过（`/api/health` ready、地图页 `/bridge` 连上、
  `/agui` 一轮对话 + 一次审批通过/拒绝）。离线包冒烟只覆盖静态页、健康检查与 bridge 握手，
  不等于 AG-UI 真机验收。

---

## 六、离线包与启动

打包（打包机，仓库根）：

```powershell
pwsh -File tools\pack-offline.ps1                 # 默认产物 dist-offline\exoskeleton-openlayers-<日期>.zip
pwsh -File tools\pack-offline.ps1 -SkipBuild      # 只跳过编译；pnpm -r test 与 check:capabilities 仍会跑
```

- 参数：`-OpenCodeBinDir`（默认 `runtime\opencode\bin`，内含 1.19.x）、`-NodeExe`（默认取 PATH 里的
  `node.exe`）、`-OutRoot`。找不到就失败并给出安装/指定提示，不再依赖 `$env:TEMP` 或固定安装路径。
- 打包前强制：`pnpm -r test`、`pnpm check:capabilities`、opencode 版本属于 1.19.x。
- 产物旁生成 `<zip>.sha256` 并打印，部署前核对：

```powershell
Get-FileHash .\exoskeleton-openlayers-<日期>.zip -Algorithm SHA256
```

部署：解压到任意目录（路径尽量无空格）→ 按 `.env.example` 建 `.env.local` 填模型地址与密钥 →
双击 `start.bat`（优先用包内 `runtime\node.exe`）→ 等控制台打印地址后再访问。

停止：控制台 `Ctrl+C`；`start.mjs` 在 Windows 用 `taskkill /T /F` 收掉整棵子进程树（含 opencode），
不会留下孤儿进程。端口被占用时会直接给出提示并退出，不会静默换端口。

---

## 七、风险与已知限制

- **CopilotKit `AbstractAgent.clone()`**：它用 `Object.create` 复制 agent，子类字段不会自动带过去。
  `ExoAgent` 必须覆盖 `clone()` 并共享 `options`、`threadSessions`、`approvals`，否则 clone 后
  `threadSessions` 为 `undefined`，请求直接 500。二次开发继承 `AbstractAgent` 时同样要处理。
- **前端助手 chunk 较大**：`apps/map` 的助手 island 是懒加载独立 chunk（当前约 921 KB，gzip 约 247 KB），
  只在首次点击「打开助手」时下载。弱网/内网环境需预留加载时间；后续可按需再拆
  （例如把 CopilotKit 样式层与 ui-vue 分开）。
- **Angular 未验证、本期不交付**：不存在 `ui-angular` 包，也没有 Angular 示例；
  `@exoskeleton/cli add ui --framework angular` 会直接报错。仅 Vue 3 可用。
- `/api/audit` 只支持时间窗 + limit，threadId 需客户端过滤；registry reload 不更新已启动的
  opencode runtime 白名单，必须重启进程（见开关表）。
- `EXO_LEGACY_LAUNCH=1` 只用于回滚：多端口模式下 `/agui` 与单端口聚合路由不生效。
