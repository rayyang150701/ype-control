/**
 * F/A 延誤原因分段日期計算與責任歸屬拆分工具（純函式）。
 *
 * 區間資訊直接以 `[YYYY/MM/DD~YYYY/MM/DD]` 前綴存於 description 中，
 * 不需要更動資料庫結構，且在檢討頁、多專案總表、PDF 與歷史快照皆可直接閱讀。
 */
import { addDays, diffDays, isDateStr, maxDate } from './dates';
import type { DateStr } from './types';

const RANGE_PREFIX_RE =
  /^\[(\d{4})[/-](\d{2})[/-](\d{2})\s*[~～\-–至]\s*(\d{4})[/-](\d{2})[/-](\d{2})\]\s*/;

export interface ParsedFaDescription {
  start: DateStr | null;
  end: DateStr | null;
  /** 去掉日期區間前綴後的純說明文字 */
  text: string;
}

/** 解析 description 開頭的 `[YYYY/MM/DD~YYYY/MM/DD]` 區間前綴 */
export function parseFaDateRange(description: string): ParsedFaDescription {
  const raw = String(description ?? '');
  const m = raw.match(RANGE_PREFIX_RE);
  if (!m) return { start: null, end: null, text: raw };
  const s = `${m[1]}-${m[2]}-${m[3]}`;
  const e = `${m[4]}-${m[5]}-${m[6]}`;
  if (!isDateStr(s) || !isDateStr(e)) return { start: null, end: null, text: raw };
  return { start: s, end: e, text: raw.slice(m[0].length) };
}

/** 將起訖日期組回 description（未填完整區間時保留純文字） */
export function formatFaDescriptionWithRange(text: string, start: string, end: string): string {
  const clean = text.trim();
  const s = start.trim();
  const e = end.trim();
  if (isDateStr(s) && isDateStr(e)) {
    const label = `[${s.replace(/-/g, '/')}~${e.replace(/-/g, '/')}]`;
    return clean ? `${label} ${clean}` : label;
  }
  return clean;
}

/** 計算兩個日期之間的日曆天數（end − start）；任一無效回傳 null */
export function calcRangeDays(start: string, end: string): number | null {
  const s = start.trim();
  const e = end.trim();
  if (!isDateStr(s) || !isDateStr(e)) return null;
  return diffDays(s, e);
}

/** 依起始日期與天數推算結束日期（start + days）；無效或天數為負回傳 null */
export function calcEndDateFromDays(start: string, days: number): DateStr | null {
  const s = start.trim();
  if (!isDateStr(s) || !Number.isFinite(days) || days < 0) return null;
  return addDays(s, Math.round(days));
}

/** 依結束日期與天數反推起始日期（end − days）；無效或天數為負回傳 null */
export function calcStartDateFromDays(end: string, days: number): DateStr | null {
  const e = end.trim();
  if (!isDateStr(e) || !Number.isFinite(days) || days < 0) return null;
  return addDays(e, -Math.round(days));
}

/** 從多筆既有的 F/A 說明中找出最晚的區間結束日（供下一段自動接續） */
export function latestRangeEndDate(reasons: { description: string }[]): DateStr | null {
  const ends = reasons.map((r) => parseFaDateRange(r.description).end);
  return maxDate(...ends);
}

/**
 * 新增下一段 F/A 時的建議起始日：
 * 1. 若同任務已有帶日期區間的 F/A → 直接接續最晚那一段的結束日
 * 2. 否則 → 優先用開案原定完成日（延誤起算點），再退回實際開始日
 */
export function suggestNextStartDate(
  reasons: { description: string }[],
  baselineFinish: DateStr | null | undefined,
  actualStart?: DateStr | null,
): DateStr | '' {
  const lastEnd = latestRangeEndDate(reasons);
  if (lastEnd) return lastEnd;
  if (baselineFinish && isDateStr(baselineFinish)) return baselineFinish;
  if (actualStart && isDateStr(actualStart)) return actualStart;
  return '';
}

export interface FaCategorySlice {
  category: string;
  days: number;
  /** 占基準總天數的百分比（0–100，四捨五入） */
  pct: number;
}

export interface FaBreakdownSummary {
  targetDays: number;
  allocatedDays: number;
  /** 尚未分配天數（≥0） */
  remainingDays: number;
  /** 超出基準天數（≥0） */
  overDays: number;
  slices: FaCategorySlice[];
}

/** 依責任分類彙總多筆 F/A 的天數與占比 */
export function computeFaCategoryBreakdown(
  items: { category: string; days: number }[],
  targetDays: number,
): FaBreakdownSummary {
  const safeTarget = Math.max(0, Math.round(targetDays || 0));
  const byCat = new Map<string, number>();
  let allocated = 0;
  for (const it of items) {
    const d = Math.max(0, Math.round(it.days || 0));
    if (d <= 0) continue;
    allocated += d;
    byCat.set(it.category, (byCat.get(it.category) ?? 0) + d);
  }
  const denom = Math.max(safeTarget, allocated, 1);
  const slices: FaCategorySlice[] = Array.from(byCat.entries())
    .map(([category, days]) => ({
      category,
      days,
      pct: Math.round((days / denom) * 100),
    }))
    .sort((a, b) => b.days - a.days);

  return {
    targetDays: safeTarget,
    allocatedDays: allocated,
    remainingDays: Math.max(0, safeTarget - allocated),
    overDays: Math.max(0, allocated - safeTarget),
    slices,
  };
}

/**
 * 比較兩筆 F/A 的顯示順序：
 * - 有 `[YYYY/MM/DD~YYYY/MM/DD]` 區間前綴者排前面，並依起始日期由早到晚排序（起始相同則比結束日）
 * - 都沒有日期前綴者回傳 0，交由呼叫端的 fallback 順序決定
 */
export function compareFaByStartDate(
  a: { description: string },
  b: { description: string },
): number {
  const pa = parseFaDateRange(a.description);
  const pb = parseFaDateRange(b.description);
  if (pa.start && pb.start) {
    if (pa.start !== pb.start) return pa.start.localeCompare(pb.start);
    if (pa.end && pb.end && pa.end !== pb.end) return pa.end.localeCompare(pb.end);
    return 0;
  }
  if (pa.start) return -1;
  if (pb.start) return 1;
  return 0;
}

/** 依起始日期由早到晚排序（不修改原陣列；無日期者維持原順序或依 fallbackCompare） */
export function sortFaByStartDate<T extends { description: string }>(
  items: readonly T[],
  fallbackCompare?: (a: T, b: T) => number,
): T[] {
  return [...items].sort((a, b) => {
    const cmp = compareFaByStartDate(a, b);
    if (cmp !== 0) return cmp;
    return fallbackCompare ? fallbackCompare(a, b) : 0;
  });
}
