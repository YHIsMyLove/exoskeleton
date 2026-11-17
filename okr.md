# OKR 台账：exoskeleton

> 更新：2026-11-17｜房间：小周主会话｜状态：进行中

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
| KR2 | 无生成器 → 一份真实中文 spec 产出三级 md，单层文件 ≤2KB，语义标注覆盖率 ≥80% | 11-19 | 老马 | 进行中 | 6/10 | 生成器实现中（不含 LLM 标注） | 进行中 |
| KR3 | 无执行器 → opencode 内真实调通 3 个不同方法/鉴权的接口 | 11-19 | 老马（小沈审） | 0% | 7/10 | — | 未开始 |
| KR4 | 无数据 → 三组对照（md 导航 / 全量灌入 / 元工具）× Qwen 4B/8B 的选对率与 token 数据 + 明确通过/不通过判定 | 11-18 | 小策（协议） | 0% | 5/10 | — | 未开始 |
| KR5 | 无语音页 → 浏览器说一句中文，文本入输入框并作为 call_api 参数提交成功 | 11-21 | 待定 | 0% | 4/10 | — | 未开始 |

## 变更记录

- 2026-11-17 立项。宿主定 opencode。
- 2026-11-17 KR1 交付：骨架建成，`pnpm install` / `-r build` / `-r test`(55 passed) / `-r typecheck` / `lint` 全绿；4 模块逐字节比对 IDENTICAL，`auth-binder.ts` 仅改 1 行（AuthType 内联）。小沈审核中。
- 2026-11-17 宿主开销实测：opencode 固定注入 7,160 token（模板 2,133 / 环境 85 / AGENTS.md 2,068 / 30 skill 描述 2,874 / 工具 ≥510）；Mastra(gaea) 约 6,456，但框架自身附加为 0。结论：**opencode 固有仅 2.7k，其余 4.5k 来自本地全局配置，M0 必须用精简 profile**。
- 2026-11-17 本机推理环境：llama.cpp(Vulkan 无 CUDA) 已装、RTX 3050 8GB、无任何 gguf 权重、ollama 未装。opencode.json 已有 `qwen166` provider → `http://192.168.3.166:8090/v1`，模型 `qwen3.5-4b`，context 32768。
- 2026-11-17 KR1 小沈审核：**放行**。8 文件字节级一致，允许差异仅 `auth-binder.ts:1` 一处。发现 1 条 `[继承]` P0 + 6 条 P1 + 6 条 P2，全部登记转入 KR3 前置必修（见下）。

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

- 假设 1：`D:\0-projects\exoskeleton` 为仓库根，本地 git init 不推远端。
- 假设 2：Node 24 + pnpm（版本对齐本机实际）。
- 假设 3：M0 用一个真实中文业务 spec，不用 petstore。
- 假设 4：语音页只做 demo 级，Chrome 限定（Web Speech API）。
