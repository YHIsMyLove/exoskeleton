# map-chat · 对话操作地图的前端

Vite + 原生 TS + DOM，零框架。消费 `map-chat-server`（4098）的 SSE，演示
「中文提问 → 模型读能力 wiki → `call_capability` → WS → `apps/map` 页面函数真执行」。

## 启动

```bash
pnpm --filter @exoskeleton/map-chat dev     # http://localhost:5176
```

三个进程都要开：`apps/map`（5175，页面连 WS 8099）、`map-chat-server`（4098）、本页（5176）。
地图页侧栏显示「已连接 ws://localhost:8099」才能被调用。

## 界面

- **主区对话**：用户右 / 助手左，正文按 SSE `delta` 流式追加；欢迎语带四个可点示例
  （放大地图 / 定位到上海 / 加个图层 / 换个底图）。
- **右侧工具轨迹**：`read`（读 wiki）默认折叠，`call_capability` 默认展开并带蓝色左边条，
  显示 `工具名 | 参数(id + params) | 返回 | 成败`。与地图页侧栏日志重复是有意的：
  一边看「模型怎么想」，一边看「页面真执行了什么」。
- 错误（连不上后端 / MCP 未连接）显示在对话区顶部红色提示条。
