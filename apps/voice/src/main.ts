import "./style.css";

const DEFAULT_QUERY = "帮我查一下用户列表接口";
const SECURE_HINT = "请用 Chrome 或 Edge，通过 localhost 或 HTTPS 访问。";

const ERROR_MESSAGES: Record<string, string> = {
  "not-allowed": "麦克风权限被拒绝：请在地址栏的站点设置里允许麦克风，然后重试。",
  "service-not-allowed": "浏览器拒绝了语音识别服务，请检查站点权限后重试。",
  "audio-capture": "没有检测到可用的麦克风，请检查设备是否连接。",
  "no-speech": "没有听到声音，请靠近麦克风再说一次。",
  network: "语音识别服务网络异常，请检查网络后重试。",
};

function el<T extends HTMLElement>(selector: string): T {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`页面缺少元素：${selector}`);
  return node;
}

const button = el<HTMLButtonElement>("#toggle");
const notice = el<HTMLParagraphElement>("#notice");
const finalText = el<HTMLSpanElement>("#final");
const interimText = el<HTMLSpanElement>("#interim");
const output = el<HTMLTextAreaElement>("#output");
const copyButton = el<HTMLButtonElement>("#copy");
const example = el<HTMLPreElement>("#example");

const Recognition = window.SpeechRecognition ?? window.webkitSpeechRecognition;

let recognition: SpeechRecognition | null = null;
let committed = "";
let interim = "";
let flashTimer = 0;

function showNotice(message: string): void {
  notice.textContent = message;
  notice.hidden = false;
}

function renderTranscript(): void {
  finalText.textContent = committed;
  interimText.textContent = interim;
  interimText.hidden = interim === "";
}

function renderExample(query: string): void {
  const q = JSON.stringify(query.trim() || DEFAULT_QUERY);
  example.textContent = [
    "call_api(",
    '  method="GET",',
    '  path="/api/search",',
    `  query={q: ${q}}`,
    ")",
  ].join("\n");
}

function setListening(listening: boolean): void {
  button.textContent = listening ? "停止" : "开始说话";
  button.dataset.listening = String(listening);
}

function flash(text: string): void {
  copyButton.textContent = text;
  window.clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => {
    copyButton.textContent = "复制";
  }, 1500);
}

function onResult(event: SpeechRecognitionEvent): void {
  interim = "";
  for (let i = event.resultIndex; i < event.results.length; i += 1) {
    const result = event.results[i];
    if (result.isFinal) committed += result[0].transcript;
    else interim = result[0].transcript;
  }
  renderTranscript();
}

function onError(event: SpeechRecognitionErrorEvent): void {
  showNotice(ERROR_MESSAGES[event.error] ?? `识别出错（${event.error}），请重试。`);
}

function onEnd(): void {
  recognition = null;
  interim = "";
  renderTranscript();
  output.value = committed;
  renderExample(committed);
  setListening(false);
}

function start(): void {
  if (!Recognition) return;
  clearTimeout(flashTimer);
  notice.hidden = true;
  committed = output.value;
  interim = "";
  renderTranscript();

  const instance = new Recognition();
  instance.lang = "zh-CN";
  instance.continuous = true;
  instance.interimResults = true;
  instance.onresult = onResult;
  instance.onerror = onError;
  instance.onend = onEnd;

  try {
    instance.start();
  } catch {
    showNotice("启动语音识别失败，请稍后重试。");
    return;
  }
  recognition = instance;
  setListening(true);
}

function toggle(): void {
  if (recognition) recognition.stop();
  else start();
}

async function copy(): Promise<void> {
  const text = output.value.trim();
  if (!text) {
    flash("还没有文本");
    return;
  }
  try {
    await navigator.clipboard.writeText(text);
    flash("已复制");
  } catch {
    output.select();
    flash("请手动复制");
  }
}

// ponytail: UA 嗅探只为满足"Safari 走降级提示"，浏览器补齐标准 API 后删掉这段。
function isSafari(): boolean {
  const ua = navigator.userAgent;
  return /Safari/.test(ua) && !/Chrome|Chromium|Edg|CriOS|FxiOS/.test(ua);
}

function unsupportedReason(): string | null {
  if (!window.isSecureContext)
    return `当前页面不是安全上下文（${location.origin}）。${SECURE_HINT}`;
  if (isSafari()) return `Safari 的语音识别支持不完整，${SECURE_HINT}`;
  if (!Recognition) return `当前浏览器不支持语音识别。${SECURE_HINT}`;
  return null;
}

function init(): void {
  const reason = unsupportedReason();
  if (reason) {
    showNotice(reason);
    button.disabled = true;
    button.textContent = "无法使用语音识别";
    return;
  }
  button.addEventListener("click", toggle);
  copyButton.addEventListener("click", () => void copy());
  output.addEventListener("input", () => renderExample(output.value));
  renderExample("");
}

init();
