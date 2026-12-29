/**
 * 明确停止意图识别：只在用户话里有清晰“停下/取消”指令时命中。
 *
 * - 必须出现在句首（允许“请 / 你先 / 快”等礼貌词），后接边界（标点/空白/句尾）；
 *   这样“停车场”“停下来看看”不会误触发“停”。
 * - 返回 rest：停止词后面若还有新命令（如“停下，定位到北京”），调用方可在打断后继续执行。
 */

export interface StopIntent {
  stop: boolean;
  /** 去掉停止指令后剩下的新命令（可能为空）。 */
  rest: string;
}

const STOP_PHRASE =
  /^(?:(?:请|你先|先|你快|快|马上|立刻|暂时|先给我|给我|麻烦你?|你)\s*)*(停下|停止播报|停止说话|停止对话|停止语音|停止|停一下|停一停|暂停一下|暂停|停|打断|别说了|别讲了|不要说了|不说了|取消|取消吧|算了|结束对话|退出对话|闭嘴|stop|cancel|pause)(?:吧|啊|呀|了|一下)?(?=$|[\s，,。.!！?？、；;])/iu;

const STRIP_LEADING = /^[\s，,。.!！?？、；;：:]+/u;

export function parseStopIntent(text: string): StopIntent {
  const trimmed = text.trim();
  const matched = STOP_PHRASE.exec(trimmed);
  if (!matched) return { stop: false, rest: trimmed };
  const rest = trimmed.slice(matched[0].length).replace(STRIP_LEADING, "").trim();
  return { stop: true, rest };
}

export function hasStopIntent(text: string): boolean {
  return parseStopIntent(text).stop;
}
