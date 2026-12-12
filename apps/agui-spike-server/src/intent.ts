import type { MapState } from "./map-state.js";
import type { RunAgentInput } from "./types.js";

export type PlannedOp = { id: string; params: Record<string, unknown>; at: number };

function textOfContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      typeof part === "object" && part !== null && (part as { type?: string }).type === "text"
        ? String((part as { text?: unknown }).text ?? "")
        : "",
    )
    .join("");
}

/** 只取最后一条 user 文本：AG-UI 每轮发送全量消息，spike 不维护会话记忆。 */
export function lastUserText(input: RunAgentInput): string {
  for (let i = (input.messages ?? []).length - 1; i >= 0; i -= 1) {
    const message = input.messages?.[i];
    if (message?.role === "user") return textOfContent(message.content).trim();
  }
  return "";
}

const firstIndex = (text: string, pattern: RegExp): number => text.search(pattern);

function numberAfter(text: string, pattern: RegExp, fallback: number): number {
  const match = pattern.exec(text);
  const value = match ? Number(match[1]) : Number.NaN;
  return Number.isFinite(value) ? value : fallback;
}

function removeTarget(text: string, state: MapState): string | undefined {
  return state.layers.find((name) => text.includes(name)) ?? state.layers.at(-1);
}

/**
 * 关键词编排器：spike 不接模型，把一句话拆成按出现顺序的能力调用。
 * 真实链路里这一步由 opencode 的 tool_call 决定，见方案文档映射表。
 */
export function planOps(text: string, state: MapState): PlannedOp[] {
  const ops: PlannedOp[] = [];
  const add = (id: string, pattern: RegExp, params: Record<string, unknown> = {}) => {
    const at = firstIndex(text, pattern);
    if (at >= 0) ops.push({ id, params, at });
  };

  add("zoom_in", /放大|拉近|zoom\s*in/i, {
    delta: numberAfter(text, /(?:放大|拉近)\s*(\d+)\s*级/, 1),
  });
  add("zoom_out", /缩小|拉远|zoom\s*out/i, {
    delta: numberAfter(text, /(?:缩小|拉远)\s*(\d+)\s*级/, 1),
  });
  add("add_layer", /(?:新增|添加|加|新建).{0,4}(?:图层|层)/);
  add("remove_layer", /(?:删掉|删除|移除|去掉).{0,6}(?:图层|层)/, {
    name: removeTarget(text, state),
  });
  add("draw_clear", /清空|擦掉|清除绘制/);
  add("draw_start", /画(?:个|一|条|圈)|绘制/, {
    kind: /圈|面|区域/.test(text) ? "polygon" : /线/.test(text) ? "line" : "point",
  });
  add("locate", /定位|飞到|移动到/, locateParams(text));
  add("switch_basemap", /底图|basemap|卫星|矢量|影像/i, {
    basemap: /卫星|影像/.test(text) ? "gaode" : "arcgis",
  });

  return ops.sort((a, b) => a.at - b.at);
}

function locateParams(text: string): Record<string, unknown> {
  const match = /(\d{2,3}\.\d+)[,，\s]+(\d{1,2}\.\d+)/.exec(text);
  if (!match) return {};
  return { lon: Number(match[1]), lat: Number(match[2]) };
}
