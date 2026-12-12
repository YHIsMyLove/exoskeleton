import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type Config, createOpencode, type OpencodeClient } from "@opencode-ai/sdk";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

/** 读仓库根的 .env.local / .env（可选）；已存在的环境变量优先，文件缺失静默跳过。 */
function loadLocalEnv(): void {
  for (const name of [".env.local", ".env"]) {
    try {
      process.loadEnvFile(path.join(ROOT, name));
    } catch {
      // 没有这个文件是常态：部署环境直接注入环境变量。
    }
  }
}

/** 地址没有内网默认值：缺了直接报可读错误，避免悄悄连本地端口空转。 */
function requiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`请设置 ${name}（见 .env.example，可复制为 .env.local）`);
  return value;
}

/** 旧 V2 CLI 在 PATH 前面，必须前置 v1.19.3 本体目录（sdk-probe 实测）；缺失时直接报可读错误。 */
function opencodeBinDir(): string {
  const dir = process.env.OPENCODE_BIN?.trim();
  if (!dir)
    throw new Error("请设置 OPENCODE_BIN 指向 opencode v1.19.3 的 bin 目录（见 .env.example）");
  return dir;
}
/** 全局 opencode.json 的 V2 permissions 会让 v1.19.3 校验失败，用空 XDG 目录隔离。 */
const XDG_DIR = path.join(ROOT, "apps/chat-server/.xdg");
const MCP_ENTRY = path.join(ROOT, "packages/mcp/dist/index.js");
const WIKI_DIR = path.join(ROOT, "integration/fixtures/gen-auto");

export const MODEL = { providerID: "qwen166", modelID: "qwen3.5-4b" } as const;
/** 接口 wiki 的绝对路径：模型必须用 read 工具按 SKILL.md 的顺序读到 id，再拿去调 call_api。 */
export const SYSTEM_PROMPT =
  "你是 newapi 后台的只读 API 助手。回答必须极短（两句话内），禁止长篇推理。" +
  `接口 wiki 在 ${WIKI_DIR}。顺序是固定的：先 read ${WIKI_DIR}/SKILL.md，` +
  `再 read ${WIKI_DIR}/index.md 找域，然后 read ${WIKI_DIR}/domains/<domain>.md 找接口，` +
  `最后 read ${WIKI_DIR}/apis/<id>.md 拿 id。` +
  "调用 exo_call_api 时必须传 id（不要传 method/path），id 只能来自 apis/ 目录里的文件名。" +
  "不要凭记忆猜 id。只做 GET 查询，禁止任何写操作。查到数据后用一两句中文说结论。";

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
  loadLocalEnv();
  fs.mkdirSync(path.join(XDG_DIR, "opencode"), { recursive: true });
  fs.writeFileSync(path.join(XDG_DIR, "opencode", "opencode.json"), "{}");
  process.env.PATH = [opencodeBinDir(), process.env.PATH ?? ""].join(path.delimiter);
  process.env.XDG_CONFIG_HOME = XDG_DIR;

  const config: Config = {
    model: `${MODEL.providerID}/${MODEL.modelID}`,
    small_model: `${MODEL.providerID}/${MODEL.modelID}`,
    enabled_providers: [MODEL.providerID],
    provider: {
      [MODEL.providerID]: {
        name: "qwen166",
        npm: "@ai-sdk/openai-compatible",
        options: {
          baseURL: requiredEnv("QWEN_BASE_URL"),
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
      exo: {
        type: "local",
        command: [process.execPath, MCP_ENTRY],
        environment: { EXO_BASE_URL: requiredEnv("NEWAPI_BASE_URL"), EXO_WIKI_DIR: WIKI_DIR },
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
