# @exoskeleton/agent-server

agent 后端的公共层：把 opencode 事件流翻译为统一的浏览器事件 `BrowserEvent`，并封装 SSE 与 HTTP 路由公共逻辑。

## 分层

```
core/                   协议无关
├─ sse.ts               SSE 响应头 / Last-Event-ID 补帧 / 心跳 / 客户端集合
└─ http-shell.ts        路由表 / CORS / readBody / json

adapters/               协议差异全部隔离在这里
└─ opencode-v1.ts       SDK 1.3.2 事件 → BrowserEvent（opencode 1.19.x 专用）

types.ts                统一输出契约 BrowserEvent
```

上层只认 `BrowserEvent`，换 opencode 版本时只换 adapter，不动业务代码。
opencode 版本由网关启动校验锁定在 1.19.x（`@opencode-ai/sdk` 1.3.2），
旧的 v2 协议适配（`/api/event`）已随 opencode 2.x 不支持而删除。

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

## 协议要点（实测，非推断）

| 项 | opencode 1.19.x（SDK 1.3.2） |
|---|---|
| 传输 | SDK `client.event.subscribe()` |
| 取值路径 | `properties.*` |
| 正文增量 | `message.part.delta`（`field:"text"`） |
| 思考增量 | 同 `message.part.delta`，靠 `partID→type` 过滤 |
| 工具调用 | `message.part.updated`（`part.type==="tool"`） |
| 结束 | `session.idle` |

> 历史备注：opencode v2 的 `/api/event` 曾用独立 `session.text.delta` / `session.reasoning.delta` 与
> `session.execution.*`，但当前运行时只支持 1.19.x，v2 adapter 已删除（需要时从 git 历史取回）。

## 刻意不抽的东西

`startOpencode()` **不在本包内**。每个 app 的 model / providers / mcp / tools 配置完全不同，抽出来只是一层传大堆参数的壳，还会挡住 opencode 版本升级。各自实现，只共享事件翻译与 HTTP 外壳。

## 测试

```bash
pnpm --filter @exoskeleton/agent-server test
```

测试样本全部来自真机抓包，改 adapter 时它们是回归基线。
