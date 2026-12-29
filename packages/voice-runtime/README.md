# @exoskeleton/voice-runtime

语音 provider 的组合根。网关与后端只通过 `resolveVoiceAdapter(env)` 获取 `VoiceAdapter`，**不直接装配任何具体语音厂商**；与大模型一样，provider、地址、模型、密钥全部由外部环境变量决定。

## 外部配置

```ts
import { resolveVoiceAdapter } from "@exoskeleton/voice-runtime";

const adapter = await resolveVoiceAdapter(process.env);
```

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `EXO_VOICE_PROVIDER` | `qwen` | 已注册的 provider id（内置 `qwen` / `dashscope`） |
| `EXO_VOICE_ADAPTER_MODULE` | 空 | 外部 adapter 模块路径或 npm 包名，设置后优先于 provider 且完全绕过内置实现 |
| `EXO_VOICE_API_KEY` | 空 | 语音服务密钥（兼容 `DASHSCOPE_API_KEY` / `QWEN_VOICE_API_KEY` / `QWEN_API_KEY`） |
| `EXO_VOICE_BASE_URL` | `https://dashscope.aliyuncs.com` | 服务端点根地址（兼容 `DASHSCOPE_BASE_URL`） |
| `EXO_VOICE_ASR_URL` / `EXO_VOICE_TTS_URL` | 空（按 baseUrl 推导） | 完整 ASR / TTS 端点，可指向任意 OpenAI 兼容服务 |
| `EXO_VOICE_ASR_MODEL` / `EXO_VOICE_TTS_MODEL` / `EXO_VOICE_TTS_VOICE` | `qwen3-asr-flash` / `qwen3-tts-flash` / `Cherry` | 模型与音色 |
| `EXO_VOICE_TIMEOUT_MS` | `60000` | 单次语音请求超时 |

## 接入新语音厂商

方式一：环境变量指向任意兼容端点（无需改代码），例如自建 OpenAI 兼容 ASR/TTS：

```env
EXO_VOICE_PROVIDER=qwen
EXO_VOICE_API_KEY=<你的密钥>
EXO_VOICE_ASR_URL=http://127.0.0.1:8101/compatible-mode/v1/chat/completions
EXO_VOICE_TTS_URL=http://127.0.0.1:8102/api/v1/services/aigc/multimodal-generation/generation
EXO_VOICE_ASR_MODEL=your-asr-model
EXO_VOICE_TTS_MODEL=your-tts-model
```

方式二：完全自定义的实现（豆包 / 自建实时模型等），导出工厂函数即可：

```js
// my-voice-adapter.mjs
export function createVoiceAdapter(env) {
  return {
    info: () => ({ provider: "my-vendor", configured: true, asrModel: "a", ttsModel: "t", voice: "v" }),
    transcribe: async ({ audio, sampleRate }) => "识别文本",
    synthesize: async ({ text, signal }) => ({ audio: new Uint8Array(), mimeType: "audio/wav" }),
  };
}
```

```env
EXO_VOICE_ADAPTER_MODULE=./my-voice-adapter.mjs
```

方式三：嵌入场景直接调用 `registerVoiceAdapter("my-vendor", (env) => adapter)`，再设 `EXO_VOICE_PROVIDER=my-vendor`。

浏览器与网关之间始终是 EXO Voice Protocol（`@exoskeleton/voice-core`），换厂商不改前端与 `/voice` 协议编排。
