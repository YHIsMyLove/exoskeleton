# @exoskeleton/capability-mcp

单工具的 stdio MCP server：对外只暴露 `call_capability(id, params)`。执行后端不是 HTTP，
而是一个 WS server —— 把请求转给已连接的 `apps/map` 页面，由页面调 `window.exoMap[id](params)`
并回传 `{id, ok, result, message}`。

```bash
pnpm --filter @exoskeleton/capability-mcp build
EXO_CAPABILITY_INDEX=<wiki 目录>/_capability-index.json node packages/capability-mcp/dist/index.js
```

## 环境变量

| 变量 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `EXO_CAPABILITY_INDEX` | 否* | — | `_capability-index.json` 路径；用于 id 白名单与缺参校验 |
| `EXO_ALLOW_UNINDEXED` | 否 | — | `1` = 允许无索引启动；工具仍拒绝一切调用（fail-closed） |
| `EXO_CONFIRM_TTL_MS` | 否 | `8000` | 危险操作确认 token 有效期，一次性 |
| `EXO_CONFIRM_SWEEP_MS` | 否 | `30000` | pending token 周期清理；`unref()`，不会吊住进程 |
| `EXO_TURN_CONTEXT_FILE` | 否 | — | 子进程模式的跨进程侧信道：读该文件作为本轮用户原话 |
| `EXO_AUDIT_LOG` | 否 | — | `call_capability` 审计日志路径（JSON Lines）；留空写 stderr。参数里的 token/key/secret 等字段脱敏为 `[REDACTED]` |
| `EXO_RATE_LIMIT_PER_MINUTE` | 否 | `60` | 每会话每分钟调用上限；无会话时按来源计数，超限返回 `RATE_LIMITED` |
| `EXO_WS_PORT` | 否 | `8099` | WS server 端口，须与 `apps/map` 的 WS_URL 一致 |
| `EXO_WS_TIMEOUT_MS` | 否 | `10000` | 等页面回执的超时 |

\* 配了却读不到 / 解析失败 / 无有效条目会直接启动失败；不配则必须显式 `EXO_ALLOW_UNINDEXED=1`。

启动后向 stderr 打一行 `[exo-cap-mcp] ws=<port> capabilities=<n> tools=1`。

## 作为库使用（in-process 托管）

```ts
import { createMcpServer, createToolRuntime, startBridge, setTurnContext, runConfirmed } from "@exoskeleton/capability-mcp";

const runtime = createToolRuntime(bridge, index);        // 每个实例独立状态
const server = createMcpServer({ runtime });             // 不监听、不连 stdio
runtime.setTurnContext(message);                         // 白名单只看用户原话
await runtime.runConfirmed(token, params);                // 用户点击后由服务端兑换
runtime.close();                                          // 宿主关闭：清清理定时器与 pending 表
```

模块级 `setTurnContext` / `runConfirmed` 只作用于最近一次未显式传 `runtime` 的实例；多实例请用 runtime 方法。
CLI 在 stdin 关闭 / SIGTERM 时立即关 WS 并 `exit(0)`，2s 兜底强退。

## WS 协议

请求（server → 页面）：`{"id":"c1","name":"zoom_in","params":{"delta":2}}`
回执（页面 → server）：`{"id":"c1","ok":true,"result":{"zoom":6},"message":"放大 2 级"}`

- `id` 由 server 生成（`c1`, `c2`…），页面必须原样回传，server 按它匹配等待中的 Promise。
- 单页面场景：只转发给第一个连上的客户端，它断开后由下一个接替。
- 没有页面连接时立即 isError，不挂起；超时同样 isError。

## opencode 配置

```json
{
  "mcp": {
    "exoskeleton-capability": {
      "type": "local",
      "command": ["node", "<仓库根>/packages/capability-mcp/dist/index.js"],
      "enabled": true,
      "environment": {
        "EXO_CAPABILITY_INDEX": "<仓库根>/<wiki 目录>/_capability-index.json"
      }
    }
  }
}
```
