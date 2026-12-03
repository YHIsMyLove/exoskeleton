// SDK 协议实测：验证 createOpencode 配置注入 + SSE 事件结构 + MCP 调用
// 只写临时目录，不改全局配置 / packages/**，不装包。
// 依赖 chat-server 的 @opencode-ai/sdk；OPENCODE_BIN 指向 opencode v1.19.3 的 bin 目录。
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { createOpencode } = await import(
  pathToFileURL(path.join(ROOT, 'apps/chat-server/node_modules/@opencode-ai/sdk/dist/index.js')).href
);

// 关键绕行（不改全局 opencode.json）：
// 1) spawn("opencode") 会命中 PATH 前部的旧 V2 CLI，必须用 OPENCODE_BIN 前置 v1.19.3 本体目录；
// 2) V1 本体仍会校验 ~/.config/opencode/opencode.json（V2 的 permissions 会报错），
//    用 XDG_CONFIG_HOME 指向空目录让它读不到该文件；注入配置走 OPENCODE_CONFIG_CONTENT。
const OPENCODE_BIN = process.env.OPENCODE_BIN?.trim();
if (!OPENCODE_BIN) throw new Error('请设置 OPENCODE_BIN 指向 opencode v1.19.3 的 bin 目录');
process.env.PATH = [OPENCODE_BIN, process.env.PATH ?? ''].join(path.delimiter);
const EMPTY_XDG = path.join(os.tmpdir(), 'opencode', 'probe-emptycfg');
const EMPTY_CFG = path.join(EMPTY_XDG, 'opencode');
fs.mkdirSync(EMPTY_CFG, { recursive: true });
fs.writeFileSync(path.join(EMPTY_CFG, 'opencode.json'), '{}');
process.env.XDG_CONFIG_HOME = EMPTY_XDG;

const TAG = '[probe]';
const log = (...a) => console.log(TAG, ...a);

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => resolve(p));
    });
  });
}

const PORT = await freePort();
const WIKI_DIR = path.join(ROOT, 'integration/fixtures/gen-auto');
const MCP_INDEX = path.join(ROOT, 'packages/mcp/dist/index.js');
const QWEN_BASE_URL = process.env.QWEN_BASE_URL ?? 'http://127.0.0.1:8090/v1';
const NEWAPI_BASE_URL = process.env.NEWAPI_BASE_URL ?? 'http://127.0.0.1:9000';

// 注入配置：只开 qwen166 + read + 我们的 MCP；thinking 双保险（provider options + system prompt）
const config = {
  model: 'qwen166/qwen3.5-4b',
  small_model: 'qwen166/qwen3.5-4b',
  enabled_providers: ['qwen166'],
  provider: {
    qwen166: {
      name: 'qwen166',
      npm: '@ai-sdk/openai-compatible',
      options: {
        baseURL: QWEN_BASE_URL,
        apiKey: 'none',
        chat_template_kwargs: { enable_thinking: false },
      },
      models: {
        'qwen3.5-4b': {
          name: 'qwen3.5-4b',
          options: { chat_template_kwargs: { enable_thinking: false } },
          limit: { context: 32768, output: 2048 },
          cost: { input: 0, output: 0 },
        },
      },
    },
  },
  mcp: {
    exo: {
      type: 'local',
      command: [process.execPath, MCP_INDEX],
      environment: {
        EXO_BASE_URL: NEWAPI_BASE_URL,
        EXO_WIKI_DIR: WIKI_DIR,
      },
      enabled: true,
    },
  },
  tools: {
    write: false, edit: false, patch: false, bash: false,
    webfetch: false, glob: false, grep: false, lsp: false,
    todowrite: false, todoread: false, batch: false,
  },
};

log('port', PORT);
log('inject config:', JSON.stringify({
  model: config.model, enabled_providers: config.enabled_providers,
  mcp: Object.keys(config.mcp), tools: config.tools,
}));

let server;
let exitCode = 0;
try {
  const started = await createOpencode({ port: PORT, config, timeout: 20000 });
  server = started.server;
  const client = started.client;
  log('server url', server.url);

  // 验证注入：回读 config，确认 OPENCODE_CONFIG_CONTENT 生效
  try {
    const cfg = await client.config.get();
    const d = cfg.data ?? cfg;
    log('CONFIG_INJECTED', JSON.stringify({
      model: d.model,
      providers: d.provider ? Object.keys(d.provider) : [],
      mcp: d.mcp ? Object.keys(d.mcp) : [],
      qwenBaseURL: d.provider?.qwen166?.options?.baseURL,
      mcpCommand: d.mcp?.exo?.command,
      mcpEnv: d.mcp?.exo?.environment,
    }));
  } catch (e) { log('CONFIG_GET_ERR', String(e)); }

  // 验证注入：MCP 状态 + 工具列表
  try {
    const mcp = await client.mcp.status();
    log('MCP_STATUS', JSON.stringify(mcp.data ?? mcp));
  } catch (e) { log('MCP_STATUS_ERR', String(e)); }
  try {
    const tl = await client.tool.list();
    const toolNames = (tl.data ?? []).map((t) => t.name ?? t.id);
    log('TOOL_NAMES', JSON.stringify(toolNames.filter((n) => /api|call|read/i.test(String(n)))));
  } catch (e) { log('TOOL_LIST_ERR', String(e)); }

  // 建会话
  const created = await client.session.create({ body: { title: 'sdk-probe' } });
  const sessionID = created.data?.id;
  if (!sessionID) throw new Error('session.create 没返回 id: ' + JSON.stringify(created));
  log('session', sessionID);

  // 订阅 SSE
  const sub = await client.event.subscribe({});
  const stream = sub.stream;
  if (!stream) throw new Error('event.subscribe 未返回 stream');

  let rawCount = 0;
  let deltaCount = 0;
  const textChunks = [];
  const typeCount = {};
  const toolEvents = [];
  let sessionIdle = false;

  const consume = (async () => {
    for await (const ev of stream) {
      const p = ev?.payload ?? ev;
      if (rawCount < 10) {
        log(`RAW_EVENT_${rawCount + 1}`, JSON.stringify(ev));
        rawCount++;
      }
      const t = p?.type ?? '?';
      if (t === 'message.part.delta' && deltaCount < 2) {
        log(`DELTA_SAMPLE_${++deltaCount}`, JSON.stringify(ev));
      }
      typeCount[t] = (typeCount[t] || 0) + 1;
      if (t === 'message.part.updated') {
        const part = p.properties?.part;
        const delta = p.properties?.delta;
        if (part?.type === 'text') {
          textChunks.push(delta ?? part.text ?? '');
        } else if (part?.type === 'tool') {
          toolEvents.push({
            tool: part.tool,
            state: part.state?.status,
            output: part.state?.output ?? part.state?.input,
          });
        }
      }
      if (t === 'session.idle' && p.properties?.sessionID === sessionID) {
        sessionIdle = true;
        break;
      }
    }
  })();

  // 发 prompt（显式指定注入的 provider/model + 短答 system）
  const promptRes = await client.session.prompt({
    path: { id: sessionID },
    body: {
      parts: [{ type: 'text', text: '查看系统状态' }],
      model: { providerID: 'qwen166', modelID: 'qwen3.5-4b' },
      system: '你是一个简洁的 API 助手。回答必须极短（一两句话），禁止长篇推理或思考过程。需要数据时必须调用 call_api 工具，不要凭空编造。',
    },
  });
  log('PROMPT_RES', JSON.stringify({
    keys: Object.keys(promptRes),
    err: promptRes.error ?? null,
    finish: promptRes.data?.finishReason ?? null,
  }));

  // 等 SSE 收尾（idle 或 60s 保险）
  await Promise.race([
    consume,
    new Promise((r) => setTimeout(() => { log('SSE_TIMEOUT_60S'); r(); }, 60000)),
  ]);

  log('=== SUMMARY ===');
  log('EVENT_SEQ', JSON.stringify(typeCount));
  log('SESSION_IDLE', sessionIdle);
  log('TOOL_EVENTS', JSON.stringify(toolEvents, null, 2));
  log('TEXT_CHUNKS', textChunks.length);
  log('FINAL_TEXT', JSON.stringify(textChunks.join('')));

  const called = toolEvents.some((e) => String(e.tool).includes('call_api'));
  log('RESULT_CALLED_CALL_API', called);
} catch (e) {
  exitCode = 1;
  log('FATAL', e?.stack ?? String(e));
} finally {
  if (server) {
    try { server.close(); log('server.close() called'); } catch (e) { log('CLOSE_ERR', String(e)); }
  }
  // 端口释放检测（给 kill 一点时间，避免竞态误报）
  await new Promise((r) => setTimeout(r, 1000));
  await new Promise((r) => {
    const s = net.createServer();
    s.once('error', () => { log('PORT_STILL_IN_USE', PORT); r(); });
    s.listen(PORT, '127.0.0.1', () => { log('PORT_RELEASED', PORT); s.close(() => r()); });
  });
}

process.exit(exitCode);
