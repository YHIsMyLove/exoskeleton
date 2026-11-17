# SDK 协议实测（sdk-probe）

用 `@opencode-ai/sdk`（v1.3.2）+ opencode 本体（v1.19.3）实测会话与流式协议。脚本 `probe.mjs` 可重复运行：`node probe.mjs`。不入库全局配置、不改 `packages/**`、不装包。

## 实测结论（2026-11-17）

- **协议跑通**：`createOpencode` 起服务 → `session.create` → `event.subscribe` → `session.prompt` → 收到完整文本 + MCP 工具调用，`server.close()` 后端口释放、无残留进程。
- **SSE 文本增量事件**：真正的高频增量是 `message.part.delta`（100 次），字段路径 `properties.delta`，`properties.field=="text"`，另有 `properties.partID/messageID/sessionID`。真实样本：
  `{"id":"evt_...","type":"message.part.delta","properties":{"sessionID":"ses_...","messageID":"msg_...","partID":"prt_...","field":"text","delta":"系统"}}`
  另一个事件 `message.part.updated`（15 次）携带完整段落 `properties.part.text`；SDK v1.3.2 类型里只有 `message.part.updated` 有定义，`message.part.delta` 运行时存在但类型未收录。
- **配置注入生效**：`config.get` 回读确认 model=`qwen166/qwen3.5-4b`、provider 仅 qwen166、mcp 仅 exo、command/env 均正确。`mcp.status` 返回 `{"exo":{"status":"connected"}}`。
- **MCP 调用成功**：模型调用 `exo_call_api`（首次 `system/status` id 不存在报 error，随后 `get__api_status` 成功拿到 133 的真实数据，HTTP 200 / Gaea API / v1.0.0-rc.25），最终文本基于真实返回作答，未空转。
- **thinking 开关**：provider options 与 model options 均注入 `chat_template_kwargs.enable_thinking=false`，并在 system prompt 强调短答；模型正常输出，无长推理空转。

## 两个卡点与绕行（已写入脚本）

1. `spawn("opencode")` 会命中 PATH 前部的旧 V2 CLI（`C:\Users\lenovo\.bun\..\node_modules\@opencode\cli`），不是 v1.19.3 本体 → banner 不匹配导致 SDK 启动超时。绕行：把 `C:\Program Files\nodejs\node_modules\opencode-ai\bin` 前置到 PATH。
2. 全局 `~/.config/opencode/opencode.json` 用了 V2 的 `permissions` 字段，v1.19.3 校验报「V2 permissions are not supported by OpenCode V1」并退出，`OPENCODE_CONFIG_CONTENT` 绕不开。绕行：用 `XDG_CONFIG_HOME` 指向空目录（`probe-emptycfg/`）让它读不到全局文件；注入配置里**不要**用 `permissions`（数组格式与 V1 运行时期望的对象格式也不兼容）。
