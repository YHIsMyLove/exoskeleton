# ExoAssistant 插槽与 props

## Props（`ExoAssistant.vue`）

| 名称 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `runtimeUrl` | `string` | `/agui` | 同源 CopilotKit runtime 入口 |
| `agentId` | `string` | `exo` | gateway 注册的 AG-UI agent |
| `title` | `string` | `外骨骼助手` | 面板标题 |
| `headers` | `Record<string, string>` | 无 | 透传给 CopilotKit runtime 的请求头 |
| `wsUrl` | `string` | 按 host 推断 | 语音 `/voice` WebSocket 地址 |
| `tts` | `boolean` | `true` | 语音播报开关 |
| `showVoiceBar` | `boolean` | `true` | 是否渲染 ExoVoiceBar 语音条 |

## Slots

| 名称 | 作用域参数 | 用途 |
| --- | --- | --- |
| `header` | `{ title, status }` | 替换标题栏 |
| `toolbar` | `{ voice }` | 在语音条区域追加内容；`voice` 是 VoiceChatPort |

对话状态与线程由 CopilotKit 拥有：`CopilotKitProvider` 负责 runtime 连接，
`CopilotChatConfigurationProvider` 负责 agentId/threadId，`useAgent` 暴露
`agent.messages` 与运行状态；审批通过 `useInterrupt` 走标准 interrupt/resume 协议。
审批批准以 resume 提交服务端确认 token，拒绝则取消，不会执行能力。
