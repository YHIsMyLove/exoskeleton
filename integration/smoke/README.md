# smoke：opencode + MCP + 本地 Qwen 端到端验证

## 第二轮（commit `31aaa37` 修复后复跑，真实 dist，无 shim）

结论：**两个致命缺陷均真修好**。

- dist 已用 `pnpm -r build` 重建（`tool.js` 含 `pathParams` / `fillPathParams`）。
- 生成物用新生成器重建到 `artifacts/flat`（`_api-index.json` 带 `pathParams:["task_id"]`，53 接口 id 不变）。
- Q1：`arguments = {"method":"GET","path":".../{task_id}","pathParams":{"task_id":"abc123"}}`，mock 实际收到
  `GET /gaeaAI/AI/tasks/operation/ImageTaskStatusQuery/abc123`（无花括号），200，模型答 62% RUNNING。
- Q2（订机票）：未编造 id、未调工具；仍无字面 NO_MATCH。
- Q3 缺参：模型传 `pathParams:{}` → `isError`「缺少路径参数：task_id。请在 pathParams 中提供。」；
  协议层再验三种缺参（无 pathParams / `{}` / 空串）全部 isError，mock 零请求；全程 mock 收到花括号请求数 = 0。
- 残留：模型不用 `id` 时会自造 path（本轮 `/api/image/task/status/query` 真发了出去，404），
  `assertSafePath` 只挡站外/穿越，挡不住臆造路径。

---

## 第一轮（修复前）

结论：**链路跑通，但有两处产品级缺陷**（见下）。

## 目录

| 路径 | 用途 |
|---|---|
| `opencode.json` | 项目级配置：只挂 `qwen166` 与 `exo` MCP，只开 `read` + `call_api` |
| `.xdg/` | 空目录，用 `XDG_CONFIG_HOME` 顶掉用户全局配置（3 provider / 30 skill 全部不加载） |
| `mock/server.mjs` | 18081，2 个端点 + 请求落 `logs/mock-requests.jsonl` |
| `proxy/server.mjs` | 18090 → `<your-qwen-host>:8090`（`UPSTREAM` 可覆盖），抓真实请求体/响应体，用于判断模型发了什么 |
| `shim/server.mjs` | 复用 `packages/mcp/dist` 的 handler，只把 schema 换成扁平版（不改 packages/**） |
| `smoke-shim/` | 指向 shim 的同一套配置，落地跑通的那一轮 |

## 关键证据

1. 原 schema 下模型调 `exo_call_api` 时 `arguments` 恒为 `{}`（`logs/run1.jsonl`、`run2`）。
   直连模型复现：`anyOf` + `required: []` + `type:["string","number","boolean"]` → `{}`；
   去掉 anyOf 与 type 数组 → 一次就产出 `{"id":"proxy_tasks_operation_ImageTaskStatusQuery",...}`。
   → llama.cpp 的 schema→grammar 不支持该结构。
2. 扁平 schema（shim）下：模型读 `api-index.md` → 调 `exo_call_api(id=proxy_tasks_operation_ImageTaskStatusQuery)` → mock 收到
   `GET /gaeaAI/AI/tasks/operation/ImageTaskStatusQuery/%7Btask_id%7D?task_id=abc123` → 200 → 模型答「62% RUNNING」。
   **path 里的 `{task_id}` 没有被替换，工具也没有 path_params 参数**（传了被忽略）。
3. 「订机票」：模型没编造 id、没调工具，但也没输出字面 `NO_MATCH`，只是用散文说「清单里没有」。
4. 直接按 MCP 协议打 `dist/index.js`：伪造 id → `isError=true`「id 不存在：flight_book_ticket」；
   手写已替换的 path → 返回 `task_id: "abc123"`（正确）。
5. 代理抓包：**所有请求里 `chat_template_kwargs` 均为 null** —— 用户全局 `qwen166` provider 实际没配这一项。

## 建议

- `CALL_API_TOOL.inputSchema` 去掉顶层 `anyOf`、`required: []` 和 `type` 数组，改成 `id` 优先的扁平 schema。
- 支持 `path_params`（或从 `query` 里取同名参数）填充 `{xxx}` 模板；否则 id 调用必然打错路径。
- 若确需关闭 thinking，在 provider 层显式注入 `chat_template_kwargs`，当前配置并未生效。
- 4B 在 opencode 默认系统提示（约 11k 字符）下易跑偏，需在提示里点名「用 exo_call_api 真正调用」。
