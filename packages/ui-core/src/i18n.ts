/**
 * 两套文案：默认 zh-CN，en 只覆盖 UI 壳层。
 * 卡片里的业务文案（审批 message）来自服务端，不在这里翻译。
 */
import type { Locale } from "./types.js";

const ZH = {
  "app.title": "地图助手",
  "app.newThread": "新会话",
  "composer.placeholder": "说说你想在地图上做什么…",
  "composer.send": "发送",
  "composer.disabled": "请先处理待审批操作",
  "status.streaming": "正在回复…",
  "status.awaiting-approval": "等待确认",
  "status.reconnecting": "连接断开，正在重连…",
  "status.error": "出错了",
  "empty.hint": "例如：放大地图、定位到上海、加载图层",
  "tool.title": "工具调用",
  "tool.running": "执行中",
  "tool.completed": "已完成",
  "tool.error": "失败",
  "tool.args": "参数",
  "tool.result": "结果",
  "approval.title": "需要确认",
  "approval.write": "写操作",
  "approval.destructive": "不可撤销操作",
  "approval.approve": "批准并执行",
  "approval.reject": "拒绝",
  "approval.approved": "已批准",
  "approval.rejected": "已拒绝",
  "approval.message": "需要人工确认后才会执行",
  "approval.auto": "跳过确认",
  "approval.autoOn": "跳过确认：开",
  "approval.done": "已确认并执行",
  "approval.autoDone": "已自动确认并执行",
  "approval.failed": "已确认，但执行失败",
  "approval.autoFailed": "已自动确认，但执行失败",
  "error.AGUI_DISABLED": "AG-UI 入口已关闭（EXO_AGUI=0）",
  "error.SERVER_NOT_READY": "服务尚未就绪，请稍后重试",
  "error.AUTH": "没有访问权限",
  "error.RATE_LIMITED": "请求过于频繁，请稍后再试",
  "error.TIMEOUT": "请求超时，请重试",
  "error.NETWORK": "网络连接失败，请检查网络后重试",
  "error.SERVER_ERROR": "服务端错误，请稍后重试",
  "error.RUN_ERROR": "本轮对话失败",
  "error.STREAM_INCOMPLETE": "连接中断，回复可能不完整",
  "error.UNKNOWN": "未知错误",
  "action.retry": "重试",
} as const;

export type MessageKey = keyof typeof ZH;

const EN: Record<MessageKey, string> = {
  "app.title": "Map assistant",
  "app.newThread": "New chat",
  "composer.placeholder": "Tell me what to do on the map…",
  "composer.send": "Send",
  "composer.disabled": "Resolve the pending approval first",
  "status.streaming": "Replying…",
  "status.awaiting-approval": "Waiting for approval",
  "status.reconnecting": "Disconnected, reconnecting…",
  "status.error": "Something went wrong",
  "empty.hint": "e.g. zoom in, fly to Shanghai, load a layer",
  "tool.title": "Tool call",
  "tool.running": "Running",
  "tool.completed": "Done",
  "tool.error": "Failed",
  "tool.args": "Arguments",
  "tool.result": "Result",
  "approval.title": "Approval required",
  "approval.write": "Write operation",
  "approval.destructive": "Irreversible operation",
  "approval.approve": "Approve and run",
  "approval.reject": "Reject",
  "approval.approved": "Approved",
  "approval.rejected": "Rejected",
  "approval.message": "This runs only after a human confirms",
  "approval.auto": "Skip confirm",
  "approval.autoOn": "Skip confirm: on",
  "approval.done": "Confirmed and ran",
  "approval.autoDone": "Auto-confirmed and ran",
  "approval.failed": "Confirmed, but the action failed",
  "approval.autoFailed": "Auto-confirmed, but the action failed",
  "error.AGUI_DISABLED": "AG-UI endpoint is disabled (EXO_AGUI=0)",
  "error.SERVER_NOT_READY": "Service is not ready yet, try again shortly",
  "error.AUTH": "Access denied",
  "error.RATE_LIMITED": "Too many requests, try again later",
  "error.TIMEOUT": "Request timed out, please retry",
  "error.NETWORK": "Network error, check your connection and retry",
  "error.SERVER_ERROR": "Server error, please retry later",
  "error.RUN_ERROR": "This turn failed",
  "error.STREAM_INCOMPLETE": "Connection dropped before the reply finished",
  "error.UNKNOWN": "Unknown error",
  "action.retry": "Retry",
};

const CATALOGS: Record<Locale, Record<MessageKey, string>> = { "zh-CN": ZH, en: EN };

/** 取文案；缺键时回退 zh-CN，再回退键名，保证 UI 不会出现 undefined。 */
export function t(locale: Locale, key: MessageKey): string {
  return CATALOGS[locale]?.[key] ?? ZH[key] ?? key;
}

export function messageKeys(): MessageKey[] {
  return Object.keys(ZH) as MessageKey[];
}
