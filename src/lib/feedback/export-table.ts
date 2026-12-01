/**
 * 匯出 Excel 的欄位與內容（純函式；由 server action 依角色產生，瀏覽器只負責存成檔案）。
 *
 * - 內部版（admin／億威 PM）：含回覆草稿、回覆人、id（匯入回覆用）。
 * - TPM 版（monitor）：只含已發布的回覆（已回覆、列入簡報修改）；其他狀態的題目照列、狀態照實顯示，
 *   但回覆與回覆時間留空；不含回覆人、id 等內部欄位。
 */
import { formatInTimeZone } from 'date-fns-tz';
import { categoryLabel, isPublishedStatus, priorityLabel, statusLabel, type FeedbackQuestion } from './constants';

const TZ = 'Asia/Taipei';
export const fmtTime = (iso?: string | null) => (iso ? formatInTimeZone(new Date(iso), TZ, 'yyyy/MM/dd HH:mm') : '');

export type ExportAudience = 'internal' | 'asker';

export interface FeedbackExportTable {
  headers: string[];
  rows: (string | number)[][];
  colWidths: number[];
}

export const INTERNAL_EXPORT_HEADERS = [
  '編號', '提問時間', '提問人', '分類', '頁碼', '急迫性', '問題內容', '狀態', '億威回覆', '回覆人', '回覆時間', 'id',
];
export const ASKER_EXPORT_HEADERS = [
  '編號', '提問時間', '提問人', '分類', '頁碼', '急迫性', '問題內容', '狀態', '億威回覆', '回覆時間',
];

export function buildFeedbackExportTable(questions: FeedbackQuestion[], audience: ExportAudience): FeedbackExportTable {
  if (audience === 'internal') {
    return {
      headers: INTERNAL_EXPORT_HEADERS,
      colWidths: [6, 17, 14, 16, 8, 12, 60, 12, 60, 12, 17, 38],
      rows: questions.map((q) => [
        q.seq,
        fmtTime(q.createdAt),
        q.createdByName,
        categoryLabel(q.category),
        q.slidePage,
        priorityLabel(q.priority),
        q.content,
        statusLabel(q.status),
        q.reply,
        q.repliedByName,
        fmtTime(q.repliedAt),
        q.id, // 匯入回覆時用來穩定對應題目
      ]),
    };
  }
  return {
    headers: ASKER_EXPORT_HEADERS,
    colWidths: [6, 17, 14, 16, 8, 12, 60, 12, 60, 17],
    rows: questions.map((q) => {
      // 傳進來的資料已在伺服器端過濾過草稿；這裡再依狀態擋一次，確保未發布的回覆不會寫進檔案
      const published = isPublishedStatus(q.status);
      return [
        q.seq,
        fmtTime(q.createdAt),
        q.createdByName,
        categoryLabel(q.category),
        q.slidePage,
        priorityLabel(q.priority),
        q.content,
        statusLabel(q.status),
        published ? q.reply : '',
        published ? fmtTime(q.repliedAt) : '',
      ];
    }),
  };
}
