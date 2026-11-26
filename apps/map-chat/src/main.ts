import "./style.css";

/**
 * 运行时配置：页面根目录 config.js 提供，打包后可直接改。
 * 缺省值用当前访问主机名，避免局域网打开时打到访问者本机。
 */
const runtime = (window as unknown as { __EXO_CONFIG__?: { apiBaseUrl?: string } }).__EXO_CONFIG__;
const API_BASE = runtime?.apiBaseUrl ?? `http://${window.location.hostname || "127.0.0.1"}:4098`;
const SUGGESTIONS = ["放大地图", "定位到上海", "加个图层", "换个底图"];
const WELCOME =
  "你好，我是地图助手。可以直接说“放大地图”“定位到上海”“加个图层”“换个底图”，我会读能力 wiki 再调用页面能力。" +
  "操作结果会同时出现在右侧轨迹和地图页侧栏日志里。";

type ToolState = {
  status: "pending" | "running" | "completed" | "error";
  input?: Record<string, unknown>;
  output?: string;
  error?: string;
  title?: string;
};

type ToolPart = { callID: string; tool: string; state: ToolState };

type ServerEvent =
  | { type: "delta"; messageID: string; delta: string }
  | { type: "tool"; part: ToolPart }
  | { type: "status"; status: string }
  | { type: "done" }
  | { type: "error"; message: string };

function el<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`页面缺少元素：${selector}`);
  return node;
}

const notice = el<HTMLParagraphElement>("#notice");
const messages = el<HTMLUListElement>("#messages");
const form = el<HTMLFormElement>("#form");
const input = el<HTMLTextAreaElement>("#input");
const send = el<HTMLButtonElement>("#send");
const cards = el<HTMLDivElement>("#cards");
const traceEmpty = el<HTMLParagraphElement>("#trace-empty");

let sessionId: string | null = null;
let source: EventSource | null = null;
let busy = false;
/** 助手气泡按 messageID 归位；正文靠 delta 追加，done 后不再改。 */
const bubbles = new Map<string, HTMLElement>();
const toolCards = new Map<string, HTMLDetailsElement>();

function showNotice(message: string): void {
  notice.textContent = message;
  notice.hidden = false;
}

function clearNotice(): void {
  notice.hidden = true;
}

function addBubble(role: "user" | "assistant", text: string): HTMLElement {
  const item = document.createElement("li");
  item.className = `bubble ${role}`;
  const body = document.createElement("p");
  body.textContent = text;
  item.append(body);
  messages.append(item);
  item.scrollIntoView({ block: "end" });
  return body;
}

function bubbleFor(messageID: string): HTMLElement {
  const existing = bubbles.get(messageID);
  if (existing) return existing;
  const body = addBubble("assistant", "");
  bubbles.set(messageID, body);
  return body;
}

function setBusy(value: boolean): void {
  busy = value;
  send.disabled = value;
  send.textContent = value ? "思考中…" : "发送";
}

function statusLabel(state: ToolState): { text: string; cls: string } {
  switch (state.status) {
    case "completed":
      return { text: "成功", cls: "ok" };
    case "error":
      return { text: "失败", cls: "bad" };
    case "running":
      return { text: "调用中", cls: "wait" };
    default:
      return { text: "准备中", cls: "wait" };
  }
}

/** 只展示演示要看的关键项：能力 id + 参数 / read 的文件名。 */
function describeArgs(input: Record<string, unknown> | undefined): string {
  if (!input) return "（参数解析中）";
  const id = typeof input.id === "string" ? input.id : "";
  if (id) {
    const params = input.params && typeof input.params === "object" ? input.params : null;
    const args = params && Object.keys(params).length > 0 ? JSON.stringify(params) : "";
    return `id: ${id}${args ? ` ${args}` : ""}`;
  }
  const file = typeof input.filePath === "string" ? input.filePath : "";
  if (file) return file.split(/[\\/]/).slice(-2).join("/");
  return JSON.stringify(input).slice(0, 120);
}

function renderTool(part: ToolPart): void {
  const state = part.state ?? { status: "pending" };
  let card = toolCards.get(part.callID);
  if (!card) {
    traceEmpty.hidden = true;
    card = document.createElement("details");
    // call_capability 是演示主角：强调边 + 默认展开；read wiki 默认折叠。
    card.className = part.tool.includes("call_capability") ? "card primary" : "card";
    card.open = part.tool.includes("call_capability");
    cards.append(card);
    toolCards.set(part.callID, card);
  }

  const label = statusLabel(state);
  card.innerHTML = "";

  const summary = document.createElement("summary");
  const name = document.createElement("code");
  name.textContent = part.tool;
  const badge = document.createElement("span");
  badge.className = `badge ${label.cls}`;
  badge.textContent = label.text;
  const args = document.createElement("span");
  args.className = "args";
  args.textContent = describeArgs(state.input);
  summary.append(name, badge, args);

  const result = document.createElement("pre");
  result.className = "result";
  const text = state.output ?? state.error ?? "";
  const LIMIT = 4000;
  result.textContent = text
    ? text.slice(0, LIMIT) + (text.length > LIMIT ? "\n…（已截断）" : "")
    : "等待结果…";

  card.append(summary, result);
}

/** 会话事件订阅：一个会话只开一次 EventSource，重连由浏览器自带（带 Last-Event-ID）。 */
function subscribe(id: string): void {
  if (source) source.close();
  source = new EventSource(`${API_BASE}/api/events?sessionId=${encodeURIComponent(id)}`);

  source.onmessage = (event) => {
    const data = JSON.parse(event.data) as ServerEvent;
    switch (data.type) {
      case "delta":
        bubbleFor(data.messageID).textContent += data.delta;
        break;
      case "tool":
        renderTool(data.part);
        break;
      case "done":
        setBusy(false);
        break;
      case "error":
        showNotice(`模型出错：${data.message}`);
        setBusy(false);
        break;
      default:
        break;
    }
  };

  source.onerror = () => {
    if (source?.readyState === EventSource.CLOSED) {
      showNotice("与后端的连接已断开，请确认 map-chat-server 仍在运行，然后刷新页面。");
      setBusy(false);
    }
  };
}

async function postChat(text: string): Promise<void> {
  const response = await fetch(`${API_BASE}/api/chat`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ sessionId, message: text }),
  });
  const body = (await response.json()) as { sessionId?: string; error?: string };
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
  if (!body.sessionId) throw new Error("后端没有返回 sessionId");

  sessionId = body.sessionId;
  if (!source) subscribe(body.sessionId);
}

async function submit(): Promise<void> {
  const text = input.value.trim();
  if (!text || busy) return;
  clearNotice();
  addBubble("user", text);
  input.value = "";
  setBusy(true);
  try {
    await postChat(text);
  } catch (error) {
    setBusy(false);
    const reason = error instanceof Error ? error.message : String(error);
    showNotice(`发送失败：${reason}。请确认 map-chat-server 已在 4098 端口运行。`);
  }
}

function renderWelcome(): void {
  const body = addBubble("assistant", WELCOME);
  const list = document.createElement("div");
  list.className = "suggestions";
  for (const text of SUGGESTIONS) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "chip";
    button.textContent = text;
    button.addEventListener("click", () => {
      input.value = text;
      input.focus();
      void submit();
    });
    list.append(button);
  }
  body.after(list);
}

async function checkHealth(): Promise<void> {
  try {
    const response = await fetch(`${API_BASE}/api/health`);
    const body = (await response.json()) as {
      ready: boolean;
      mcp?: Record<string, string>;
      mcpError?: string | null;
    };
    if (!body.ready) {
      showNotice(
        `后端已启动但 MCP 未连接（${JSON.stringify(body.mcp ?? {})}${
          body.mcpError ? ` · ${body.mcpError}` : ""
        }）。稍后刷新页面重试。`,
      );
    }
  } catch {
    showNotice(`连不上后端 ${API_BASE}。请先在 apps/map-chat-server 运行 pnpm dev。`);
  }
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  void submit();
});

input.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    void submit();
  }
});

renderWelcome();
void checkHealth();
