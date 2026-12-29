/**
 * 审批语音意图识别：只在等待确认（awaiting-approval）时调用。
 *
 * 与 stop-intent 一样保守：必须整句就是确认/拒绝指令（允许礼貌前缀、语气词与标点），
 * 避免“确认一下北京在哪”“取消明天的行程”被误判成审批决定。
 */

export type ApprovalIntent = "approve" | "reject";

const APPROVE =
  /^(?:(?:请|那|那就|你|就|现在|马上|我)?\s*)*(确认|确定|批准|同意|允许|继续|执行|可以|好的|好吧|好|没问题|是的|是|对|行|ok|okay|yes|confirm|approve)(?:吧|啊|呀|了)?(?:执行|批准|操作)?(?:吧|啊|呀|了)?[。.!！\s]*$/iu;

const REJECT =
  /^(?:(?:请|那|那就|你|就|现在|先|我)?\s*)*(取消|拒绝|不要|不行|不可以|不用|不用了|不用执行|不要执行|别做|别执行|别|算了|不同意|不批准|不同意执行|no|nope|reject|cancel)[吧了啊呀呢了]?[。.!！\s]*$/iu;

export function parseApprovalIntent(text: string): ApprovalIntent | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (APPROVE.test(trimmed)) return "approve";
  if (REJECT.test(trimmed)) return "reject";
  return null;
}
