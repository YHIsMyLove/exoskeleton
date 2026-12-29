# @exoskeleton/capability-mcp

单工具的 stdio MCP server：对外只暴露 `call_capability(id, params)`。执行后端不是 HTTP，
而是一个 WS server —— 把请求转给已连接的 `apps/demo` 页面，由页面调 `window.exoMap[id](params)`
或 Cesium 能力函数并回传 `{id, ok, result, message}`。

```bash
pnpm --filter @exoskeleton/capability-mcp build
EXO_CAPABILITY_INDEX=<wiki 目录>/_capability-index.json node packages/capability-mcp/dist/index.js
```

## 环境变量

| 变量 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `EXO_CAPABILITY_INDEX` | 否* | — | `_capability-index.json` 路径；用于 id 白名单与缺参校验 |
| `EXO_ALLOW_UNINDEXED` | 否 | — | `1` = 允许无索引启动；工具仍拒绝一切调用（fail-closed） |
| `EXO_CONFIRM_TTL_MS` | 否 | `120000` | 危险操作确认 token 有效期，一次性 |
| `EXO_TURN_GATE` | 否 | `off` | 设为 `search` 时启用本轮原话关键词检索白名单（默认关闭，索引内能力均可调用） |
| `EXO_CONFIRM_SWEEP_MS` | 否 | `30000` | pending token 周期清理；`unref()`，不会吊住进程 |
| `EXO_TURN_CONTEXT_FILE` | 否 | — | 子进程模式的跨进程侧信道：读该文件作为本轮用户原话 |
| `EXO_AUDIT_LOG` | 否 | — | `call_capability` 审计日志路径（JSON Lines）；留空写 stderr。参数里的 token/key/secret 等字段脱敏为 `[REDACTED]` |
| `EXO_RATE_LIMIT_PER_MINUTE` | 否 | `60` | 每会话每分钟调用上限；无会话时按来源计数，超限返回 `RATE_LIMITED` |
| `EXO_WS_PORT` | 否 | `8099` | 独立运行时的 WS server 端口；gateway 内嵌时走同端口 `/bridge` |
| `EXO_WS_HOST` | 否 | `EXO_HOST` → `127.0.0.1` | WS 监听地址；非回环地址必须配握手令牌，否则拒绝启动 |
| `EXO_SERVER_API_KEY` / `EXO_API_KEY` | 非本机必填 | — | WS 握手令牌；绝不写日志、不进回包 |
| `EXO_WS_ORIGINS` | 否 | — | Origin 白名单（逗号分隔）；留空只放行本机回环来源，外部页面必须显式列出 |
| `EXO_WS_TIMEOUT_MS` | 否 | `10000` | 等页面回执的超时 |

\* 配了却读不到 / 解析失败 / 无有效条目会直接启动失败；不配则必须显式 `EXO_ALLOW_UNINDEXED=1`。

启动后向 stderr 打一行 `[exo-cap-mcp] ws=<host>:<port> capabilities=<n> tools=1`。

## 作为库使用（in-process 托管）

```ts
import { createMcpServer, createToolRuntime, startBridge, setTurnContext, runConfirmed } from "@exoskeleton/capability-mcp";

const runtime = createToolRuntime(bridge, index);        // 每个实例独立状态
const server = createMcpServer({ runtime });             // 不监听、不连 stdio
runtime.setTurnContext(message);                         // EXO_TURN_GATE=search 时的本轮原话白名单来源
await runtime.runConfirmed(token, params);                // 用户点击后由服务端兑换
runtime.close();                                          // 宿主关闭：清清理定时器与 pending 表
```

模块级 `setTurnContext` / `runConfirmed` 只作用于最近一次未显式传 `runtime` 的实例；多实例请用 runtime 方法。
CLI 在 stdin 关闭 / SIGTERM 时立即关 WS 并 `exit(0)`，2s 兜底强退。

## WS 协议

握手：浏览器连 `ws://<host>:8099/?token=<密钥>`。服务端在握手阶段校验：

- **Origin**：默认只放行本机回环来源（`localhost` / `127.0.0.1` / `::1`，任意端口）；配置 `EXO_WS_ORIGINS` 后按显式白名单精确匹配，外部来源一律 403。无 Origin 的非浏览器客户端不受此项限制。
- **令牌**：非本机监听时必填，缺失/错误返回 401；本机监听不要求。常量时间比较，令牌不写日志、不进任何回包。

请求（server → 页面）：`{"id":"c1","name":"zoom_in","params":{"delta":2}}`
回执（页面 → server）：`{"id":"c1","ok":true,"result":{"zoom":6},"message":"放大 2 级"}`

- `id` 由 server 生成（`c1`, `c2`…），页面必须原样回传，server 按它匹配等待中的 Promise。
- 单活动页面语义：登记所有页面，但请求只发给「活动页面」——存活且自报可见（老页面可见性未知时按可见处理）；后台标签 `visible:false` 时不接管请求；活动页断开后回落到最近活跃的可见页面，没有可用页时立即返回 `NO_PAGE`，不会静默打到隐藏标签上。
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
