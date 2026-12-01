/**
 * 「匯入回覆」的解析與比對（純函式；畫面解析 Excel、伺服器端比對都用這裡）。
 *
 * Excel 格式＝「匯出 Excel」的格式，多一欄「建議回覆」（例如 Claude 先擬的回覆）。
 * 規則（2026-12-01 使用者確認）
 *   - 以 id 欄對應題目；沒有 id 或對不到時改用「編號」。
 *   - 「億威回覆」有內容 → 寫入回覆；空白但「建議回覆」有內容 → 用建議回覆。
 *   - 「狀態」有值 → 必須是合法狀態（中文名稱或代碼）才套用；不合法的列整列擋下不寫入。
 *     沒有值 → 設為「回覆草稿」（TPM 看不到，確認後再發布）；有回覆卻填「待回覆」也改為回覆草稿。
 *   - 回覆和狀態都沒有 → 略過；內容與目前完全相同 → 不更新。
 */
import { FEEDBACK_STATUSES, FEEDBACK_REPLY_MAX, type FeedbackStatus } from './constants';

export interface ReplyImportRow {
  rowNumber: number; // Excel 列號（1 起算，含標題列），預覽時告訴使用者是哪一列
  id: string;
  seq: string;
  reply: string;
  suggestedReply: string;
  status: string;
}

export interface ReplyImportUpdate {
  rowNumber: number;
  id: string;
  seq: number;
  reply: string;
  status: FeedbackStatus;
  replyChanged: boolean;
  statusChanged: boolean;
  source: 'reply' | 'suggested' | 'none';
}

export interface ReplyImportPlan {
  updates: ReplyImportUpdate[];
  unmatched: { rowNumber: number; key: string }[];
  invalidStatus: { rowNumber: number; seq: number | null; value: string }[];
  duplicates: { rowNumber: number; seq: number }[];
  skipped: { rowNumber: number; seq: number; reason: string }[];
  unchanged: number;
}

export interface ImportTarget {
  id: string;
  seq: number;
  reply: string | null;
  status: string;
}

export const MAX_IMPORT_ROWS = 2000;

/** 狀態欄：空白 → null；中文名稱或代碼 → 代碼；其他 → 'invalid' */
export function parseImportStatus(value: string): FeedbackStatus | null | 'invalid' {
  const v = (value || '').trim();
  if (!v) return null;
  const hit = FEEDBACK_STATUSES.find((s) => s.label === v || s.value === v.toLowerCase());
  return hit ? hit.value : 'invalid';
}

const HEADER_ALIASES: Record<keyof Omit<ReplyImportRow, 'rowNumber'>, string[]> = {
  id: ['id', '題目id', '題目 id'],
  seq: ['編號'],
  reply: ['億威回覆'],
  suggestedReply: ['建議回覆'],
  status: ['狀態'],
};

const cellText = (v: unknown) => (v === null || v === undefined ? '' : String(v)).trim();

/**
 * 工作表（二維陣列，第一個含「編號」或 id 的列視為標題列）→ 匯入列。
 * 找不到標題列時回傳 error。
 */
export function rowsFromSheet(aoa: unknown[][]): { rows: ReplyImportRow[] } | { error: string } {
  const norm = (v: unknown) => cellText(v).toLowerCase().replace(/\s+/g, ' ');
  const headerIdx = aoa.findIndex((r) => Array.isArray(r) && r.some((c) => ['編號', 'id'].includes(norm(c))));
  if (headerIdx < 0) return { error: '找不到標題列（需要「編號」或「id」欄）' };
  const header = aoa[headerIdx].map(norm);
  const col = {} as Record<keyof typeof HEADER_ALIASES, number>;
  for (const [k, names] of Object.entries(HEADER_ALIASES) as [keyof typeof HEADER_ALIASES, string[]][]) {
    col[k] = header.findIndex((h) => names.includes(h));
  }
  if (col.reply < 0 && col.suggestedReply < 0 && col.status < 0) {
    return { error: '找不到「億威回覆」、「建議回覆」或「狀態」欄' };
  }
  const get = (r: unknown[], i: number) => (i >= 0 ? cellText(r[i]) : '');
  const rows: ReplyImportRow[] = [];
  for (let i = headerIdx + 1; i < aoa.length; i++) {
    const r = aoa[i] || [];
    const row: ReplyImportRow = {
      rowNumber: i + 1,
      id: get(r, col.id),
      seq: get(r, col.seq),
      reply: get(r, col.reply),
      suggestedReply: get(r, col.suggestedReply),
      status: get(r, col.status),
    };
    if (row.id || row.seq || row.reply || row.suggestedReply || row.status) rows.push(row);
  }
  return { rows };
}

/** 伺服器端：把前端送來的列整理成安全的形狀（防止塞奇怪的型別或超長內容） */
export function sanitizeImportRows(input: unknown): ReplyImportRow[] | null {
  if (!Array.isArray(input) || input.length > MAX_IMPORT_ROWS) return null;
  const s = (v: unknown, max: number) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, max) : '');
  return input.map((r: any, i) => ({
    rowNumber: Number.isFinite(Number(r?.rowNumber)) ? Number(r.rowNumber) : i + 2,
    id: s(r?.id, 64),
    seq: s(r?.seq, 20),
    reply: s(r?.reply, FEEDBACK_REPLY_MAX + 1),
    suggestedReply: s(r?.suggestedReply, FEEDBACK_REPLY_MAX + 1),
    status: s(r?.status, 40),
  }));
}

export function planReplyImport(rows: ReplyImportRow[], questions: ImportTarget[]): ReplyImportPlan {
  const byId = new Map(questions.map((q) => [q.id, q]));
  const bySeq = new Map(questions.map((q) => [String(q.seq), q]));
  const plan: ReplyImportPlan = { updates: [], unmatched: [], invalidStatus: [], duplicates: [], skipped: [], unchanged: 0 };
  const seen = new Set<string>();

  for (const row of rows) {
    const seqKey = row.seq.replace(/^#/, '').replace(/\.0+$/, '');
    const q = (row.id && byId.get(row.id)) || (seqKey && bySeq.get(seqKey)) || null;
    if (!q) {
      plan.unmatched.push({ rowNumber: row.rowNumber, key: row.seq || row.id || '（空白）' });
      continue;
    }
    if (seen.has(q.id)) {
      plan.duplicates.push({ rowNumber: row.rowNumber, seq: q.seq });
      continue;
    }
    seen.add(q.id);

    const parsed = parseImportStatus(row.status);
    if (parsed === 'invalid') {
      plan.invalidStatus.push({ rowNumber: row.rowNumber, seq: q.seq, value: row.status });
      continue;
    }
    const source: ReplyImportUpdate['source'] = row.reply ? 'reply' : row.suggestedReply ? 'suggested' : 'none';
    const reply = row.reply || row.suggestedReply;
    if (!reply && !parsed) {
      plan.skipped.push({ rowNumber: row.rowNumber, seq: q.seq, reason: '沒有回覆內容也沒有狀態' });
      continue;
    }
    if (reply.length > FEEDBACK_REPLY_MAX) {
      plan.skipped.push({ rowNumber: row.rowNumber, seq: q.seq, reason: `回覆超過 ${FEEDBACK_REPLY_MAX} 字` });
      continue;
    }
    // 沒填狀態 → 回覆草稿；有回覆卻填「待回覆」也視為回覆草稿（與畫面上儲存回覆的規則一致）
    const status: FeedbackStatus = !parsed || (parsed === 'pending' && reply) ? 'reply_draft' : parsed;
    const finalReply = reply || q.reply || ''; // 只給狀態時保留原本的回覆
    const replyChanged = finalReply !== (q.reply || '');
    const statusChanged = status !== q.status;
    if (!replyChanged && !statusChanged) {
      plan.unchanged++;
      continue;
    }
    plan.updates.push({ rowNumber: row.rowNumber, id: q.id, seq: q.seq, reply: finalReply, status, replyChanged, statusChanged, source });
  }
  return plan;
}
