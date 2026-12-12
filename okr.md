# OKR 台账：exoskeleton

> 更新：2026-12-12｜状态：第一期 KR1~KR6 + 第二期 S1~S4 已达标；仓库仍在迭代，未推远端。
> 历史里程碑：`85a804b`（S4 对话页）→ `e0625f5`（S1~S3 能力标准+生成器+MCP+地图页）→ `27b88a4`（台账收工）。第二期 S1~S4 全部达标。

## 当前仓库状态（2026-12-12 实测）

> 本节由整理轮实测填写；下方历史 OKR 保留不动。

### 模块分工

| 层 | 模块 | 定位 |
|---|---|---|
| 一期 REST | `packages/core`、`packages/mcp`、`apps/chat`、`apps/chat-server`、`apps/voice`、`apps/bench` | OpenAPI → 分层 wiki → `call_api`；对话/语音 demo 与 M0 实验基准 |
| 二期前端能力 | `packages/capability-spec`、`packages/capability-core`、`packages/capability-mcp`、`apps/map`、`apps/cesium-map`、`apps/map-chat`、`apps/map-chat-server` | `capabilities.json` → 能力 wiki → `call_capability` → WS → 页面函数 |
| 公共层 | `packages/agent-server` | 两个 chat-server 共用的 SSE Hub 与 opencode v1/v2 事件翻译 |

- `packages/core` / `packages/mcp` 没有 TS import，但 `apps/chat-server` 运行时仍按 `packages/mcp/dist/index.js` 拉起 MCP，属一期 REST 主线，**未归档**。
- **决策（2026-12-12）：一期 chat 线与 `packages/core` / `packages/mcp` 保留、不下线。** 理由：`apps/chat-server` 运行时仍按 `packages/mcp/dist/index.js` 拉起 MCP，链路还有在用入口；下线只会少两处维护面，却会切断仍在运行的链路，风险不对等。二期能力链路与一期并行维护，不做合并。
- 历史实验材料保留在 `integration/`（fixtures / smoke），不在运行时可执行路径。

### 端口

| 端口 | 用途 |
|---|---|
| 5173 | `apps/voice`（vite 默认） |
| 5174 | `apps/chat` 开发页 |
| 5175 | `apps/map` 开发页 / 离线包地图页 |
| 5176 | `apps/map-chat` 开发页 / 离线包对话页 |
| 5177 | `apps/cesium-map` 开发页（与 5176 分开，两个 dev server 可同时起） |
| 4097 | `apps/chat-server`（`CHAT_PORT` 可覆盖） |
| 4098 | `apps/map-chat-server`（`EXO_SERVER_PORT` / `exo.config.json`） |
| 8099 | 能力桥 WebSocket（`EXO_WS_PORT` / `exo.config.json`） |

### 配置、真源、离线包与安全

- 配置优先级：环境变量 > `.env.local` > `exo.config.json` > 内置默认；模型仅从环境变量读取。
- 能力真源：`apps/map/capabilities.json`；生成的 `apps/map-chat-server/.cap-wiki/_capability-index.json` 是工具层白名单。
- 离线包：`tools/pack-offline.ps1` 产出 `dist-offline/`，`start.bat` → `tools/start.mjs`，只含 OpenLayers 三件套。
- 安全：后端与能力桥 WS 默认只监听 `127.0.0.1`；WS 握手校验 Origin（默认只允许本机回环来源），非本机监听必须配 `EXO_SERVER_API_KEY`，握手令牌走 `?token=`、绝不入日志；模型只暴露 `call_capability`，`read`/`bash`/`write`/`edit` 等显式禁用；id 白名单 fail-closed；危险能力一次性确认 token；密钥只走环境变量 / `.env.local`。

### 验证（2026-12-12 本机实测）

| 命令 | 结果 |
|---|---|
| `pnpm -r test` | 266 passed（8 个测试包：agent-server 41 / core 104 / mcp 32 / capability-mcp 39 / capability-core 24 / capability-spec 10 / map 3 / map-chat-server 13） |
| `pnpm -r typecheck` | 14 个子项目全部通过 |
| `pnpm lint` | 17 warnings / 0 error（141 文件） |
| `git status` | 2026-12-12 实测干净（0 个未提交改动） |

## O

让本地小模型（Qwen 4B~9B）能可靠地找到并调用任意 REST 系统的接口——通过一棵可导航的分层 md wiki，而不是把接口全量灌进上下文。

## 已定约束

- 宿主：**opencode**（用户 2026-11-17 拍板）。我们只做 wiki 生成器 + `call_api` MCP server + 语音 demo，不自造 agent 运行时。
- 执行通道：**stdio local MCP**（PM 自决）。
- 接口来源：OpenAPI 3.x spec（URL 或本地文件）。
- 不靠 embedding / 分词检索；不把接口全量注册成 MCP tool。
- 不引后端语音模型、不引三方语音服务。
- pnpm workspace，不引 turbo；本地 git init，不推远端。
- **M0 验证先行**：Qwen 4B/8B 两档，三组对照，结论出来前不写产品业务代码。

## KR

| KR | 基线 → 目标 | 期限 | owner | 进度 | 置信度 | 证据 | 状态 |
|---|---|---|---|---|---|---|---|
| KR1 | 无仓库 → pnpm i / -r build / -r test 三条全绿 | 11-17 | 老马 | 100% | 9/10 | 55 tests 全绿；小沈审核「可放行」，8 文件字节级一致 | ✅ 达标 |
| KR2 | 无生成器 → 一份真实中文 spec 产出三级 md，单层文件 ≤2KB，语义标注覆盖率 ≥80% | 11-19 | 老马 | 100% | 8/10 | 小沈三审「闭环，可判通过」P0/P1 均 0；index 732B，最坏 5 页 ≤2048B；107 tests 绿。**语义标注 v1 未做**——按实验设计先测裸生成 | ✅ 达标(标注除外) |
| KR3 | 无执行器 → opencode 内真实调通 3 个不同方法/鉴权的接口 | 11-19 | 老马（小沈审） | 90% | 8/10 | 真实链路冒烟 8/8 通过（query/body/bearer/401 脱敏/超时/非法 path）；**尚未在 opencode 内接真模型验过** | 进行中 |
| KR4 | 无数据 → 三组对照（md 导航 / 全量灌入 / 元工具）× Qwen 4B/8B 的选对率与 token 数据 + 明确通过/不通过判定 | 11-18 | 小策（协议） | **100%** | 8/10 | 两轮实测：严格 top-1 A 52.4% vs B 61.9%；A 成本 20,009 vs B 8,027；A 无答案 20% vs B 0%；编造率 37.5%~41.7%。结论：53 接口规模下 flat 更优 | ✅ 达标 |
| KR5 | 无语音页 → 浏览器说一句中文，文本入输入框并作为 call_api 参数提交成功 | 11-21 | 老马（小牛实测） | 85% | 7/10 | `96e4acf` 已交付；小牛实测 4 项通过（元素/录音态/零控制台错误/零外部请求/480px 可用），**真实录音待人工点一次麦克风授权** | 进行中 |
| KR6 | 无 → 生成器支持 flat/tree 双模式 + 工具层 id 校验（解决 40% 编造率） | 11-18 | 老马 | 0% | 7/10 | 用户拍板方案 A；已派单 | 进行中 |

## 变更记录

- 2026-11-17 **M0 两轮实测结论（KR4 达标）**：53 接口 spec 上，分层导航严格 top-1 52.4%、平均 prompt 20,009、无答案 20%；全量灌入严格 top-1 61.9%、平均 prompt 8,027、无答案 0%。**结论：中小规模全量灌入更优**；分层价值需在 200+ 接口规模验证。
- 2026-11-17 两个结构性缺陷：① 模型同一域文件连读 14 次不停止（SKILL 文案约束无效，需工具层拦截）；② 应答 NO_MATCH 时编造率 37.5%~41.7%。
- 2026-11-17 **用户拍板方案 A**：产品化双模式（≤80 接口 flat，否则 tree）+ 工具层 id 校验。已派老马（KR6）。
- 2026-11-17 立项。宿主定 opencode。
- 2026-11-17 KR1 交付：骨架建成，`pnpm install` / `-r build` / `-r test`(55 passed) / `-r typecheck` / `lint` 全绿；4 模块逐字节比对 IDENTICAL，`auth-binder.ts` 仅改 1 行（AuthType 内联）。小沈审核中。
- 2026-11-17 宿主开销实测：opencode 固定注入 7,160 token（模板 2,133 / 环境 85 / AGENTS.md 2,068 / 30 skill 描述 2,874 / 工具 ≥510）；Mastra(gaea) 约 6,456，但框架自身附加为 0。结论：**opencode 固有仅 2.7k，其余 4.5k 来自本地全局配置，M0 必须用精简 profile**。
- 2026-11-17 本机推理环境：llama.cpp(Vulkan 无 CUDA) 已装、RTX 3050 8GB、无任何 gguf 权重、ollama 未装。opencode.json 已有 `qwen166` provider → `http://<your-qwen-host>:8090/v1`，模型 `qwen3.5-4b`，context 32768。
- 2026-11-17 KR1 小沈审核：**放行**。8 文件字节级一致，允许差异仅 `auth-binder.ts:1` 一处。发现 1 条 `[继承]` P0 + 6 条 P1 + 6 条 P2，全部登记转入本节「KR3 前置必修」。
- 2026-11-17 KR2 终审通过（小沈三审闭环）：index 按字节分页，真实 spec 732B，最坏 5 页 ≤2048B（2007B）；`MAX_GROUPS` 断崖已删除。commit `744571b`，107 tests 绿。遗留 3 条 P2（真实 spec 用例不断言字节、slice 按 UTF-16 切、128 常量无断言锁）。
- 2026-11-17 **M0 样本局限（重要）**：标注 gold 时发现该 spec 只有「提交识别任务（按类型）」+「按 task_id 通用查询」+「智能报表」三类能力，**无按域检索任务列表、无文件上传、无模型纳管、无审计/错误日志**。导致 20 条 query 中 6 条只能落到同一个通用接口 `ImageTaskResultQuery`，top-1 区分度被稀释。处置：不换 spec 先跑完，但结论须预先声明该局限；若 A/B 拉不开差距，第一怀疑对象是样本区分度而非机制。

## KR3 前置必修（来自小沈审核，均为上游 [继承]）

- **P0** `response-handler.ts:79-86` 非 2xx 分支绕过 `redactPaths` 与 `maxOutputBytes`，401/400 回显 token 会原样进模型上下文。
- P1 `response-handler.ts:72-75` 脱敏不覆盖响应头（`set-cookie` / `x-auth-token`）。
- P1 `http-executor.ts:79-82` 无条件覆盖 `Content-Type`。
- P1 `http-executor.ts:87` `clearTimeout` 早于 body 读取，慢响应体可无限挂起。
- P1 `http-executor.ts:113,116` + `auth-binder.ts:51-55` 异常消息拼 URL，token 经 query 外泄。
- P1 `auth-binder.ts:70-76` secretRef 位置接受字面量密钥直用，误填即静默上明文。
- P2 搬迁引入：`apps/*` 缺 `package.json`（references 静默跳过）、`packages/mcp` 无 test 脚本、`.gitignore` 缺 `.env*`、5 个测试文件不参与 typecheck。
- 2026-11-17 已核实：`rest-to-mcp` 四模块（369 行）可零成本剥离，唯一外部耦合是 `auth-binder.ts:1` 的 `AuthType` 类型。
- 2026-11-17 派单：老马建骨架 + 摘模块（KR1）；小策出 M0 协议（KR4）。

## 决策记录

- 2026-11-17 不 fork gaea-agent，改为源码级摘取 4 个模块；理由：gaea 自身重（Mastra + agent-kernel），且其导航形态是 8 元工具，与 md 导航方向相反。
- 2026-11-17 否决「规则层 + 意图识别层」；保留必要复杂度仅三样：分层 md、1 个 call_api、可选 intent-index。
- 2026-11-17 宿主选 opencode 而非 Mastra / 裸调用（用户拍板）。
- 2026-11-17 执行通道选 stdio（PM 自决）。

## 假设清单

- 假设 1：仓库根本地检出（路径因人而异），本地 git init 不推远端。
- 假设 2：Node 24 + pnpm（版本对齐本机实际）。
- 假设 3：M0 用一个真实中文业务 spec，不用 petstore。
- 假设 4：语音页只做 demo 级，Chrome 限定（Web Speech API）。

---

# 第二期：能力地图（OpenLayers 前端能力 → 自定义标准 → wiki → MCP → AI 调用）

## O

验证「无标准的前端能力，通过自定义描述标准 + wiki 操作地图 + MCP，能被小模型发现并真实调用」——把第一期的 REST 接口泛化到任意系统能力。

## 第二期已定约束

- 写在当前仓库根的 `apps/` + `packages/`，**不新建仓库**。
- **不碰已验收的 `packages/core`**（104 tests / 三轮复审）；能力 wiki 生成器新建 `packages/capability-core`（数据源不同，避免污染）。
- 桥接方式：**WebSocket / postMessage 桥**（用户拍板）；页面启 WS 客户端连本地 server，MCP 经 WS 调页面函数。
- 注册形态：**自定义 JSON 标准 + MCP**（用户拍板）；标准借鉴 WebMCP 字段（name/description/inputSchema/whenToUse），极简版不被草案绑定。
- 模型：本机模型服务的 qwen3.5-4b；对话页复用一期 `apps/chat` + `apps/chat-server` 的形态，实际落地为 `apps/map-chat` + `apps/map-chat-server`。
- 地图能力 6~8 个典型操作；页面侧栏带操作日志（可视化验证 AI 的操作）。

## 第二期 KR

| KR | 基线 → 目标 | 期限 | owner | 进度 | 置信度 | 证据 | 状态 |
|---|---|---|---|---|---|---|---|
| S1 | 无标准 → 自定义 capabilities.json 标准（校验器）+ 6~8 个 OpenLayers 能力 + WS 桥页面（侧栏日志） | 11-18 | 老马 | 100% | 9/10 | `packages/capability-spec` + `apps/map`（8 能力 / 5 域；3+9 测试绿；真渲染 + WS 回执 1~2ms） | 已达标 |
| S2 | 无生成器 → capability-core 把 capabilities.json 生成分层 wiki 操作地图（SKILL/index/域/能力页），复用分页/字节门 | 11-18 | 老马 | 100% | 9/10 | `packages/capability-core`（17 测试绿；实跑 8 能力 5 域 + `_capability-index.json`） | 已达标 |
| S3 | 无桥接 → call_capability MCP：WS server + 名称白名单 + 缺参校验 + 回传页面执行结果 | 11-18 | 老马 | 100% | 8/10 | `packages/capability-mcp`（8 测试绿；真进程 + 模拟页面往返实测；仅加 `ws` 依赖） | 已达标 |
| S4 | 无端到端 → 对话页问「放大地图/加个图层」，AI 读 wiki→调 MCP→WS→页面函数真执行，侧栏日志可见 | 11-19 | 老马（小牛实测） | 100% | 8/10 | `apps/map-chat` + `apps/map-chat-server`（`85a804b`） | 已达标 |

## 第二期变更记录

- 2026-11-17 立项第二期。调研发现 WebMCP（W3C 草案，Google+微软）正是"前端函数的 OpenAPI"，但仅 Chrome 预览 + 需 HTTPS，不采用；借鉴其字段自定义极简标准。
- 2026-11-17 复用分析：生成器解析+渲染层硬绑 OpenAPI method/path，需改 3 文件；分页/字节/40条/400字门与数据结构无关可原样留；对话页基本通用；最大改造是执行后端（HTTP→WS→页面函数）。
- 2026-11-17 用户拍板：写当前仓库 apps/、WS 桥、自定义标准+MCP、6~8 能力够用、侧栏日志可选（采用）。
- 2026-11-17 复验修复：WS 页面抢占——原「第一个连接独占」导致旧标签页占着 8099 时，新页面调用被派发到旧页面（"调了没反应"）。改为**最后连接者接管**（`page = socket`），旧连接断开不影响当前目标，当前目标断开才清空，不回退到旧页面；补 1 条回归测试（8 测试绿）。
- 2026-12-12 仓库整理：抽出 `packages/agent-server` 公共层，`apps/chat-server` 与 `apps/map-chat-server` 的 SSE 事件翻译统一走它；核对 `.gitignore`（`dist/`、`*.tsbuildinfo`、`.env*` 已覆盖，无需新增）；盘点未发现可安全归档的旧模块（`packages/core` / `packages/mcp` 仍被 `chat-server` 动态加载）。实测 242 tests / 14 子项目 typecheck / 17 lint warnings、0 error。
