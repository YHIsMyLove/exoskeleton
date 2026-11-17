# exoskeleton / apps / voice

语音转文字 demo：一句话 → 文本 → wiki 检索意图 / `call_api` 参数（页面只做展示，不发请求）。

```bash
pnpm --filter @exoskeleton/voice dev      # http://localhost:5173
pnpm --filter @exoskeleton/voice build
```

技术栈：Vite + TypeScript + 原生 DOM，无框架、无第三方语音库。识别走浏览器内置
Web Speech API（`webkitSpeechRecognition`），语言固定 `zh-CN`。

限制：仅 Chrome / Edge，且需 localhost 或 HTTPS（安全上下文）；Firefox、Safari
会显示降级提示。麦克风权限被拒时页面给出可读错误。
