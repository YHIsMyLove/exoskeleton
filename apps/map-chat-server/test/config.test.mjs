// CONFIG：语音助手 openai 接入契约（零新依赖，node --test 原生断言）
// 验证「默认指向 openai / your-model / reasoning_effort:none / 密钥与内网地址不硬编码」不被回归。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

const appRoot = new URL("../", import.meta.url); // apps/map-chat-server/
const opencode = readFileSync(new URL("src/opencode.ts", appRoot), "utf8");
// SSE 事件翻译已抽到 agent-server（main 线重构），reasoning 过滤断言跟着挪到实现处
const adapter = readFileSync(
  new URL("../../packages/agent-server/src/adapters/opencode-v1.ts", appRoot),
  "utf8",
);
const envExample = readFileSync(new URL("../../.env.example", appRoot), "utf8");

describe("CONFIG 语音助手 openai 接入", () => {
  it("默认 BASE_URL 用本机占位 openai /v1，真实地址走环境变量", () => {
    assert.match(opencode, /EXO_BASE_URL \?\? "http:\/\/127\.0\.0\.1:9000\/v1"/);
    assert.doesNotMatch(opencode, /192\.168\./);
  });

  it("默认模型 your-model", () => {
    assert.match(opencode, /EXO_MODEL \?\? "your-model"/);
  });

  it("密钥只从 EXO_API_KEY 读，缺省为空，不硬编码", () => {
    assert.match(opencode, /EXO_API_KEY \?\? ""/);
    assert.match(opencode, /EXO_API_KEY 未设置/); // 启动 warn
    // 源码里除 env 读取外不应出现形如 sk-xxx 的令牌串
    assert.doesNotMatch(opencode, /sk-[A-Za-z0-9]{12,}/);
  });

  it("关思考走 reasoning_effort:none，默认不发 enable_thinking", () => {
    assert.match(opencode, /EXO_REASONING_EFFORT \?\? "none"/);
    assert.match(opencode, /DISABLE_THINKING = process\.env\.EXO_DISABLE_THINKING === "1"/); // 默认 false
    assert.match(opencode, /reasoning_effort: REASONING_EFFORT/);
    // REQUEST_OPTIONS 注释明确不发 enable_thinking/thinking（默认态由 DISABLE_THINKING=false 保证）
    assert.match(opencode, /不发 enable_thinking\/thinking/);
  });

  it("reasoning 思考流不漏进正文气泡（按 part.type 过滤，比 delta 字段更稳）", () => {
    assert.match(adapter, /kind === "reasoning"/);
  });

  it(".env.example 列出 openai 地址/模型/密钥/关思考四项，无真实密钥与内网地址", () => {
    assert.match(envExample, /EXO_BASE_URL=http:\/\/127\.0\.0\.1:9000\/v1/);
    assert.match(envExample, /EXO_MODEL=your-model/);
    assert.match(envExample, /EXO_API_KEY=\s*#/);
    assert.match(envExample, /EXO_REASONING_EFFORT=none/);
    assert.doesNotMatch(envExample, /EXO_API_KEY=sk-/);
    assert.doesNotMatch(envExample, /192\.168\./);
  });
});
