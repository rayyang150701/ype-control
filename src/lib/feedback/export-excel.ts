'use client';

import * as XLSX from 'xlsx-js-style';
import { saveAs } from 'file-saver';
import { formatInTimeZone } from 'date-fns-tz';
import { categoryLabel, priorityLabel, statusLabel, type FeedbackQuestion } from './constants';
import { rowsFromSheet, type ReplyImportRow } from './import';

const TZ = 'Asia/Taipei';
export const fmtTime = (iso?: string | null) => (iso ? formatInTimeZone(new Date(iso), TZ, 'yyyy/MM/dd HH:mm') : '');

const border = { top: { style: 'thin' }, bottom: { style: 'thin' }, left: { style: 'thin' }, right: { style: 'thin' } };
const headerStyle = {
  font: { bold: true, color: { rgb: 'FFFFFF' } },
  fill: { fgColor: { rgb: '305496' } },
  alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
  border,
};
const cellStyle = { alignment: { wrapText: true, vertical: 'top', horizontal: 'left' }, border };

export const FEEDBACK_EXPORT_HEADERS = [
  '編號', '提問時間', '提問人', '分類', '頁碼', '急迫性', '問題內容', '狀態', '億威回覆', '回覆人', '回覆時間', 'id',
];

export function feedbackExportRows(questions: FeedbackQuestion[]): (string | number)[][] {
  return questions.map((q) => [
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
  ]);
}

export function exportFeedbackToExcel(questions: FeedbackQuestion[], fileBase: string) {
  const aoa = [FEEDBACK_EXPORT_HEADERS, ...feedbackExportRows(questions)];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = [6, 17, 14, 16, 8, 12, 60, 12, 60, 12, 17, 38].map((wch) => ({ wch }));
  const range = XLSX.utils.decode_range(ws['!ref'] || 'A1');
  for (let r = range.s.r; r <= range.e.r; r++) {
    for (let c = range.s.c; c <= range.e.c; c++) {
      const ref = XLSX.utils.encode_cell({ r, c });
      if (ws[ref]) ws[ref].s = r === 0 ? headerStyle : cellStyle;
    }
  }
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: 0, c: range.e.c } }) };
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '問題回饋');
  const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const stamp = formatInTimeZone(new Date(), TZ, 'yyyyMMdd_HHmm');
  saveAs(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${fileBase}_${stamp}.xlsx`);
}

/** 讀取「匯入回覆」的 Excel（第一個工作表；格式＝匯出 Excel＋「建議回覆」欄） */
export async function readReplyImportFile(file: File): Promise<{ rows: ReplyImportRow[] } | { error: string }> {
  try {
    const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
    const ws = wb.Sheets[wb.SheetNames[0]];
    if (!ws) return { error: '檔案裡沒有工作表' };
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, raw: false, defval: '' });
    return rowsFromSheet(aoa);
  } catch {
    return { error: '無法讀取這個檔案，請確認是 .xlsx 格式' };
  }
}
