# @exoskeleton/agent-server

agent 后端的公共层。解决的问题：`apps/chat-server` 与 `apps/map-chat-server` 的 SSE 事件翻译有约 85% 重复，而且两份已经分叉（map 那份修了 reasoning 泄漏，chat 那份没修）。

## 分层

```
core/                   协议无关，两代 opencode 通用
├─ sse.ts               SSE 响应头 / Last-Event-ID 补帧 / 心跳 / 客户端集合
└─ http-shell.ts        路由表 / CORS / readBody / json

adapters/               协议差异全部隔离在这里
├─ opencode-v1.ts       SDK 1.3.2 事件 → BrowserEvent   （两个 app 在用）
└─ opencode-v2.ts       /api/event 事件 → BrowserEvent   （Keel 在用）

types.ts                统一输出契约 BrowserEvent
```

上层只认 `BrowserEvent`，换 opencode 版本时只换 adapter，不动业务代码。

## 用法

```ts
import { createSseHub, createV1Adapter } from "@exoskeleton/agent-server";

const sse = createSseHub();
const adapter = createV1Adapter();

for await (const event of stream) {
  const sessionID = ...; // 从原始事件里取
  for (const payload of adapter.translate(event, { sessionID })) {
    sse.publish(sessionID, payload);
  }
}

// HTTP 路由
table.get("/api/events", (req, res, url) => sse.handle(req, res, url.searchParams.get("sessionId")!));
```

## 两代协议差异（实测，非推断）

| | v1.3.2 | v2.4.5 `/api/event` |
|---|---|---|
| 传输 | SDK `client.event.subscribe()` | 裸 SSE `GET /api/event`（Basic 鉴权） |
| 取值路径 | `properties.*` | `data.*` |
| 正文增量 | `message.part.delta`（`field:"text"`） | `session.text.delta` |
| 思考增量 | 同 `message.part.delta`，靠 `partID→type` 过滤 | **独立事件** `session.reasoning.delta` |
| 工具调用 | `message.part.updated`（`part.type==="tool"`） | `session.tool.input.started / called / input.ended / success / failed` |
| 结束 | `session.idle` | `session.execution.succeeded / failed / interrupted` |

**v2 不需要 reasoning 过滤补丁**——正文与思考是不同事件类型，v1 那 13 行 `partID` 映射在 v2 天然不存在。

## 刻意不抽的东西

`startOpencode()` **不在本包内**。每个 app 的 model / providers / mcp / tools 配置完全不同，抽出来只是一层传大堆参数的壳，还会挡住 opencode 版本升级。各自实现，只共享事件翻译与 HTTP 外壳。

## 测试

```bash
pnpm --filter @exoskeleton/agent-server test
```

测试样本全部来自真机抓包（v1 取自两个 app 的线上实现，v2 取自 2026-12-06 的 `GET /api/event`），改 adapter 时它们是回归基线。
