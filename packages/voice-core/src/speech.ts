/**
 * 语音播报分句：把一条助手回复切成适合逐句合成/播放的短句。
 *
 * - 在句末标点（。！？!?；;…）与换行处切分，句末跟随的引号/括号归入前句；
 * - 超长句（> maxChars）再按逗号/顿号/冒号切，仍超长则硬切；
 * - 空文本返回空数组；每句都 trim，不保留空白句。
 */

const TERMINATORS = new Set(["。", "！", "？", "!", "?", "；", ";", "…"]);
const CLOSERS = new Set(["”", "’", "」", "』", "）", ")", "】", "》", '"', "'"]);
const SOFT_BREAKS = new Set(["，", ",", "、", "：", ":", "—"]);

function chunkLong(sentence: string, maxChars: number): string[] {
  if (sentence.length <= maxChars) return [sentence];
  const out: string[] = [];
  let rest = sentence;
  while (rest.length > maxChars) {
    let cut = -1;
    for (
      let index = Math.min(rest.length - 1, maxChars);
      index >= Math.floor(maxChars * 0.4);
      index -= 1
    ) {
      if (SOFT_BREAKS.has(rest[index] ?? "")) {
        cut = index + 1;
        break;
      }
    }
    if (cut <= 0) cut = maxChars;
    const piece = rest.slice(0, cut).trim();
    if (piece !== "") out.push(piece);
    rest = rest.slice(cut).trim();
  }
  if (rest !== "") out.push(rest);
  return out;
}

export function splitSpeechSentences(text: string, maxChars = 120): string[] {
  const trimmed = text.trim();
  if (trimmed === "") return [];
  const raw: string[] = [];
  let current = "";
  const chars = Array.from(trimmed);
  for (let index = 0; index < chars.length; index += 1) {
    const ch = chars[index] ?? "";
    if (ch === "\n" || ch === "\r") {
      const piece = current.trim();
      if (piece !== "") raw.push(piece);
      current = "";
      continue;
    }
    current += ch;
    if (!TERMINATORS.has(ch)) continue;
    // 连续标点、句末标点后的引号/括号都并入当前句
    while (index + 1 < chars.length) {
      const next = chars[index + 1] ?? "";
      if (TERMINATORS.has(next) || CLOSERS.has(next)) {
        current += next;
        index += 1;
        continue;
      }
      break;
    }
    const piece = current.trim();
    if (piece !== "") raw.push(piece);
    current = "";
  }
  const tail = current.trim();
  if (tail !== "") raw.push(tail);
  return raw.flatMap((sentence) => chunkLong(sentence, maxChars));
}
