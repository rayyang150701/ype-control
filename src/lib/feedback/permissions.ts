/**
 * 問題回饋的權限判斷（純函式；伺服器端與畫面共用，伺服器端才是真正的把關）。
 *
 * - 訪客：什麼都不能做（看不到頁籤）
 * - 其他登入者（monitor 燁輝、execution、management、admin）：可看清單
 * - 只有燁輝 TPM（monitor）可以提問（2026-12-01 使用者確認：只有燁輝 TPM 會填寫）
 * - 提問人：只能修改／刪除自己「還沒被回覆」的問題（狀態為待回覆、且沒有回覆內容）
 * - admin、億威 PM（management）：可回覆、改狀態、匯出 Excel
 * - admin：另可刪除任何問題（清重複或誤填）
 */
import type { ReviewRole } from '@/lib/review/permissions';

export type FeedbackRole = ReviewRole;

export interface QuestionOwnership {
  createdBy: string;
  status: string;
  reply?: string | null;
}

export const canViewFeedback = (role: FeedbackRole) => role !== 'guest';
export const canAskFeedback = (role: FeedbackRole) => role === 'monitor';
export const canReplyFeedback = (role: FeedbackRole) => role === 'admin' || role === 'management';
/** 匯出：admin／億威 PM（內部版）與燁輝 TPM（只含已發布回覆的版本，見 export-table.ts） */
export const canExportFeedback = (role: FeedbackRole) => canReplyFeedback(role) || role === 'monitor';

export const isUnanswered = (q: QuestionOwnership) => q.status === 'pending' && !(q.reply || '').trim();

/** 提問人修改自己的問題 */
export function canEditQuestion(role: FeedbackRole, actorUid: string, q: QuestionOwnership): boolean {
  if (!canAskFeedback(role) || !actorUid) return false;
  return q.createdBy === actorUid && isUnanswered(q);
}

export function canDeleteQuestion(role: FeedbackRole, actorUid: string, q: QuestionOwnership): boolean {
  if (role === 'admin') return true;
  return canEditQuestion(role, actorUid, q);
}
