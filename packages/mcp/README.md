# @exoskeleton/mcp

单工具的 stdio MCP server：对外只暴露 `call_api(method, path, query, body, headers)`，内部用
`@exoskeleton/core` 的 `http-executor` / `auth-binder` / `response-handler` 发请求、脱敏、截断。

```bash
pnpm --filter @exoskeleton/mcp build
EXO_BASE_URL=http://127.0.0.1:8080 node packages/mcp/dist/index.js
```

## 环境变量

| 变量 | 必填 | 默认 | 说明 |
|---|---|---|---|
| `EXO_BASE_URL` | 是 | — | 目标后端根地址，只支持 http/https |
| `EXO_TIMEOUT_MS` | 否 | `15000` | 单次请求超时（含读响应体） |
| `EXO_AUTH_TYPE` | 否 | `none` | `none` / `bearer` / `api-key` |
| `EXO_AUTH_TOKEN` | 鉴权时必填 | — | 令牌，只在内存中使用，不写日志 |
| `EXO_API_KEY_HEADER` | 否 | `X-API-Key` | `api-key` 模式下的请求头名 |

启动后向 stderr 打一行 `[exo-mcp] base=<host> auth=<type> tools=1`（不含 token）。

## opencode 配置

```json
{
  "mcp": {
    "exoskeleton": {
      "type": "local",
      "command": ["node", "D:/0-projects/exoskeleton/packages/mcp/dist/index.js"],
      "enabled": true,
      "environment": {
        "EXO_BASE_URL": "http://127.0.0.1:8080",
        "EXO_TIMEOUT_MS": "15000",
        "EXO_AUTH_TYPE": "bearer",
        "EXO_AUTH_TOKEN": "放在本地环境或 .env，不要提交"
      }
    }
  }
}
```
