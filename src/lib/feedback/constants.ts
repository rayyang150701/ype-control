/**
 * 問題回饋（/feedback）共用常數與型別（畫面與伺服器共用，純資料）。
 */

/** 主題設定：截止說明等文字改這裡即可（不用改畫面） */
export const FEEDBACK_TOPICS: Record<string, { title: string; notice: string; subtitle?: string }> = {
  'ma-2027': {
    title: 'MA 年度整合提案（2027）問題回饋',
    subtitle: '請針對簡報內容提出問題，提問人會自動帶入您的登入帳號。',
    notice: '請於 12/4（五）前填寫，億威下週統一回覆',
  },
};
export const DEFAULT_FEEDBACK_TOPIC = 'ma-2027';

export const FEEDBACK_CATEGORIES = [
  { value: 'pricing', label: '計價與金額' },
  { value: 'labor', label: '人工費' },
  { value: 'coin', label: '億威幣規則' },
  { value: 'process', label: '作業流程與請款' },
  { value: 'parts', label: '零件／耗材／校驗' },
  { value: 'assumption', label: '報價假設' },
  { value: 'contract', label: '合約與服務水準' },
  { value: 'other', label: '其他' },
] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number]['value'];

export const FEEDBACK_PRIORITIES = [
  { value: 'normal', label: '一般' },
  { value: 'pre_meeting', label: '需會前釐清' },
] as const;
export type FeedbackPriority = (typeof FEEDBACK_PRIORITIES)[number]['value'];

export const FEEDBACK_STATUSES = [
  { value: 'pending', label: '待回覆' },
  { value: 'in_progress', label: '處理中' },
  { value: 'reply_draft', label: '回覆草稿' },
  { value: 'answered', label: '已回覆' },
  { value: 'slide_revision', label: '列入簡報修改' },
] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number]['value'];

/**
 * 提問人（monitor）看得到億威回覆的狀態。其他狀態（待回覆、處理中、回覆草稿）的回覆內容
 * 由伺服器端過濾掉，不會傳到 TPM 的瀏覽器（src/lib/feedback/actions.ts）。
 */
export const PUBLISHED_STATUSES: readonly FeedbackStatus[] = ['answered', 'slide_revision'];
export const isPublishedStatus = (s: string | null | undefined) => PUBLISHED_STATUSES.includes(s as FeedbackStatus);

const labelOf = <T extends { value: string; label: string }>(list: readonly T[], v: string | null | undefined) =>
  list.find((x) => x.value === v)?.label ?? (v || '');
export const categoryLabel = (v?: string | null) => labelOf(FEEDBACK_CATEGORIES, v);
export const priorityLabel = (v?: string | null) => labelOf(FEEDBACK_PRIORITIES, v);
export const statusLabel = (v?: string | null) => labelOf(FEEDBACK_STATUSES, v);

export const isCategory = (v: unknown): v is FeedbackCategory => FEEDBACK_CATEGORIES.some((x) => x.value === v);
export const isPriority = (v: unknown): v is FeedbackPriority => FEEDBACK_PRIORITIES.some((x) => x.value === v);
export const isStatus = (v: unknown): v is FeedbackStatus => FEEDBACK_STATUSES.some((x) => x.value === v);

export const FEEDBACK_CONTENT_MAX = 4000;
export const FEEDBACK_REPLY_MAX = 8000;

export interface FeedbackQuestion {
  id: string;
  seq: number;
  topic: string;
  projectId: string | null;
  createdBy: string;
  createdByName: string;
  category: FeedbackCategory;
  slidePage: string;
  priority: FeedbackPriority;
  content: string;
  status: FeedbackStatus;
  reply: string;
  repliedBy: string | null;
  repliedByName: string;
  repliedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FeedbackViewer {
  uid: string;
  name: string;
  canAsk: boolean;
  canReply: boolean;
  canExport: boolean;
  canDeleteAny: boolean;
}

export type FeedbackResult<T = undefined> =
  | { success: true; data: T; message?: string }
  | { success: false; message: string; needLogin?: boolean };
