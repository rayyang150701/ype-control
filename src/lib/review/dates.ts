/**
 * 'YYYY-MM-DD' 日期工具。全部以 UTC 午夜計算，避免時區造成 ±1 天。
 * 差距天數一律日曆天（規格 4.5）。
 */
import type { DateStr } from './types';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isDateStr(v: unknown): v is DateStr {
  if (typeof v !== 'string') return false;
  const m = v.match(DATE_RE);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

/** 接受 'YYYY-MM-DD' 或 ISO 時間字串，回傳 'YYYY-MM-DD'；無效回 null */
export function toDateStr(v: unknown): DateStr | null {
  if (!v) return null;
  if (typeof v === 'string') {
    const head = v.slice(0, 10);
    if (isDateStr(head)) return head;
  }
  return null;
}

export function dateToMs(d: DateStr): number {
  const m = d.match(DATE_RE)!;
  return Date.UTC(+m[1], +m[2] - 1, +m[3]);
}

export function msToDate(ms: number): DateStr {
  const d = new Date(ms);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

const DAY_MS = 86_400_000;

/** b − a（日曆天） */
export function diffDays(a: DateStr, b: DateStr): number {
  return Math.round((dateToMs(b) - dateToMs(a)) / DAY_MS);
}

export function addDays(d: DateStr, n: number): DateStr {
  return msToDate(dateToMs(d) + n * DAY_MS);
}

export function maxDate(...ds: (DateStr | null | undefined)[]): DateStr | null {
  let best: DateStr | null = null;
  for (const d of ds) if (d && (!best || d > best)) best = d;
  return best;
}

export function minDate(...ds: (DateStr | null | undefined)[]): DateStr | null {
  let best: DateStr | null = null;
  for (const d of ds) if (d && (!best || d < best)) best = d;
  return best;
}

/** 台灣時間的今天 */
export function todayInTaipei(now: Date = new Date()): DateStr {
  return msToDate(now.getTime() + 8 * 3_600_000);
}

/** 2025-07-08 → 2025/07/08 */
export function fmtDate(d: DateStr | null | undefined): string {
  return d ? d.replace(/-/g, '/') : '—';
}

/** 2025-07-08 → 25/07/08（窄螢幕用） */
export function fmtDateShort(d: DateStr | null | undefined): string {
  return d ? d.slice(2).replace(/-/g, '/') : '—';
}
