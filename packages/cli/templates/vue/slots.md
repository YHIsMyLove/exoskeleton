# ExoChat 插槽与 props

## Props（`ExoChat.vue`）

| 名称 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `endpoint` | `string` | `/agui/agent/exo/run` | 同源 AG-UI 路由 |
| `locale` | `"zh-CN" \| "en"` | `zh-CN` | UI 文案语言 |
| `title` | `string` | 本地化标题 | 面板标题 |
| `threadId` | `string` | 自动生成 | 固定会话 id（一般不传） |
| `runTimeoutMs` | `number` | `120000` | 单轮无事件超时 |
| `agent` | `AguiAgent` | 按 endpoint 创建 | 高级用法：注入自定义传输 |

## Slots

| 名称 | 作用域参数 | 用途 |
| --- | --- | --- |
| `header` | `{ title, state }` | 替换标题栏 |
| `message` | `{ message }` | 自定义气泡渲染 |
| `tool-card` | `{ card, label }` | 自定义工具卡片 |
| `approval` | `{ approval, approve, reject, label }` | 自定义审批卡片 |
| `empty` | 无 | 空态文案 |

`approval` 的 `approve()` / `reject()` 是 headless 动作：批准会以新 run 提交 resume，
执行成功后才把卡片标为已批准；拒绝不会执行能力。

## 状态（`useExoChat`）

```ts
const { state, send, approve, reject, retry, newThread, setLocale } = useExoChat({ agent });
```

`state` 是 `ShallowRef<ExoChatState>`，字段：

- `status`：`idle | streaming | reconnecting | awaiting-approval | error`
- `messages`：文本气泡（含流式状态）
- `toolCalls`：工具卡片（参数、结果、状态）
- `approvals`：审批卡片（write / destructive）
- `error`：本地化错误 + 原始 detail
