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
| `EXO_CAPABILITY_INDEX` | 否 | — | `_capability-index.json` 路径；用于 id 白名单与缺参校验 |
| `EXO_WS_PORT` | 否 | `8099` | WS server 端口，须与 `apps/map` 的 WS_URL 一致 |
| `EXO_WS_TIMEOUT_MS` | 否 | `10000` | 等页面回执的超时 |

启动后向 stderr 打一行 `[exo-cap-mcp] ws=<port> capabilities=<n> tools=1`。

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
      "command": ["node", "D:/0-projects/exoskeleton/packages/capability-mcp/dist/index.js"],
      "enabled": true,
      "environment": {
        "EXO_CAPABILITY_INDEX": "D:/0-projects/exoskeleton/<wiki 目录>/_capability-index.json"
      }
    }
  }
}
```
