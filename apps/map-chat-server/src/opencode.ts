import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Config, createOpencode, type OpencodeClient } from "@opencode-ai/sdk";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** 旧 V2 CLI 在 PATH 前面，必须前置 v1.19.3 本体目录（sdk-probe 实测）。 */
const OPENCODE_BIN_DIR = "C:/Program Files/nodejs/node_modules/opencode-ai/bin";
/** 全局 opencode.json 的 V2 permissions 会让 v1.19.3 校验失败，用空 XDG 目录隔离。 */
const XDG_DIR = path.join(ROOT, "apps/map-chat-server/.xdg");
const MCP_ENTRY = path.join(ROOT, "packages/capability-mcp/dist/index.js");
/** S2 产物：capability-core 生成的 wiki。predev/prestart 会先跑 gen 补齐。 */
export const WIKI_DIR = path.join(ROOT, "apps/map-chat-server/.cap-wiki");
const CAPABILITY_INDEX = path.join(WIKI_DIR, "_capability-index.json");
/** 必须与 apps/map 里的 WS_URL 一致。 */
const WS_PORT = "8099";

export const MODEL = { providerID: "local-qwen", modelID: "qwen3.5-4b" } as const;

/**
 * 一期 KR7 的坑：prompt 不写绝对路径 + 读序 + 准确工具名，模型就会臆造 id。
 * 这里三样都写死，且 id 只允许来自 apis/ 文件名。
 */
export const SYSTEM_PROMPT =
  "你是地图操作助手。回答必须极短（两句话内），禁止长篇推理。" +
  `能力 wiki 在 ${WIKI_DIR}。读序固定：先 read ${WIKI_DIR}/SKILL.md，` +
  `再 read ${WIKI_DIR}/index.md 找域，然后 read ${WIKI_DIR}/domains/<domain>.md 找能力，` +
  `最后 read ${WIKI_DIR}/apis/<id>.md 拿参数。拿到参数后立刻调用 call_capability(id, params)。` +
  '工具名就叫 call_capability，参数是 {"id":"<能力 id>","params":{...}}，' +
  "id 只能取自 apis/ 目录里的文件名，不要凭记忆猜。" +
  "地图在另一个页面，你看不到画面；调用返回 ok 就照回执用一句话说明做了什么。" +
  "没有任何能力匹配时只输出 NO_MATCH，不要编造 id，不要调用工具。";

export type Opencode = { client: OpencodeClient; url: string; close: () => void };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

/** 起一个进程级共享的 opencode server；配置经 OPENCODE_CONFIG_CONTENT 注入，不改全局文件。 */
export async function startOpencode(): Promise<Opencode> {
  fs.mkdirSync(path.join(XDG_DIR, "opencode"), { recursive: true });
  fs.writeFileSync(path.join(XDG_DIR, "opencode", "opencode.json"), "{}");
  process.env.PATH = `${OPENCODE_BIN_DIR};${process.env.PATH ?? ""}`;
  process.env.XDG_CONFIG_HOME = XDG_DIR;

  const config: Config = {
    model: `${MODEL.providerID}/${MODEL.modelID}`,
    small_model: `${MODEL.providerID}/${MODEL.modelID}`,
    enabled_providers: [MODEL.providerID],
    provider: {
      [MODEL.providerID]: {
        name: "local-qwen",
        npm: "@ai-sdk/openai-compatible",
        options: {
          baseURL: "http://127.0.0.1:8090/v1",
          apiKey: "none",
          chat_template_kwargs: { enable_thinking: false },
        },
        models: {
          [MODEL.modelID]: {
            name: MODEL.modelID,
            options: { chat_template_kwargs: { enable_thinking: false } },
            limit: { context: 32768, output: 2048 },
            cost: { input: 0, output: 0 },
          },
        },
      },
    },
    mcp: {
      "exo-cap": {
        type: "local",
        command: [process.execPath, MCP_ENTRY],
        environment: { EXO_CAPABILITY_INDEX: CAPABILITY_INDEX, EXO_WS_PORT: WS_PORT },
        enabled: true,
      },
    },
    tools: {
      write: false,
      edit: false,
      patch: false,
      bash: false,
      webfetch: false,
      glob: false,
      grep: false,
      lsp: false,
      todowrite: false,
      todoread: false,
      batch: false,
    },
  };

  const { client, server } = await createOpencode({
    port: await freePort(),
    timeout: 30000,
    config,
  });
  return { client, url: server.url, close: () => server.close() };
}
