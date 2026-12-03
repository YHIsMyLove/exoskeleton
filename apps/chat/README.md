# chat · 对话操作 newapi 的前端

Vite + 原生 TS + DOM，零框架，和 `apps/voice` 同一风格。消费 `chat-server` 的 SSE，演示「中文提问 → 模型读 wiki → `call_api` → newapi 真实数据」。

## 启动

```bash
pnpm --filter @exoskeleton/chat dev     # http://localhost:5174
```

需要先启动 `apps/chat-server`（4097）。后端地址在 `src/main.ts` 的 `API_BASE`。

## 界面

- **主区对话**：用户右 / 助手左，正文按 SSE `delta` 流式追加；欢迎语带三个可点示例（查看系统状态 / 有什么公告 / 列出定价信息）。
- **右侧工具轨迹**：每个 `read`（读 wiki）与 `call_api` 各一张折叠卡，显示 `工具名 | 参数(id/path) | 返回 | 成败`。`call_api` 默认展开并带蓝色左边条——它是演示重点；`read` 默认折叠。
- **token 输入框**：只读演示无需填写；填写也会被打码回显，写操作未启用。

错误（连不上后端 / MCP 未连接）显示在对话区顶部的红色提示条。
