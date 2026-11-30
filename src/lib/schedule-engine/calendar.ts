/**
 * 公司工作日曆：工作日加減、例外日（放假／補班）。
 *
 * 內部把日期換成「日序號」（1970-01-01 起算的天數，UTC），避免時區問題。
 * 不使用 new Date() 取今天；所有日期都由呼叫端傳入。
 */
import type { CalendarInput, DateStr } from './types';

const MS_PER_DAY = 86_400_000;

/** 'YYYY-MM-DD'（可帶 'THH:MM'）→ 日序號 */
export function toDay(date: DateStr): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date);
  if (!m) throw new Error(`日期格式錯誤：${date}`);
  return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / MS_PER_DAY);
}

/** 日序號 → 'YYYY-MM-DD' */
export function fromDay(day: number): DateStr {
  const d = new Date(day * MS_PER_DAY);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
  const da = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${da}`;
}

/** 日期字串後面的時間（'08:00'／'17:00'），沒寫就回傳 null */
export function timeOf(date: DateStr): string | null {
  const m = /T(\d{2}:\d{2})/.exec(date);
  return m ? m[1] : null;
}

/** ISO 星期（1＝週一 … 7＝週日） */
export function isoWeekday(day: number): number {
  // 1970-01-01 是週四
  return ((((day + 3) % 7) + 7) % 7) + 1;
}

/** 兩個日期相差的日曆天（b − a） */
export function calendarDaysBetween(a: DateStr, b: DateStr): number {
  return toDay(b) - toDay(a);
}

export class WorkCalendar {
  private readonly week: Set<number>;
  private readonly exceptions = new Map<number, boolean>();

  constructor(input: CalendarInput) {
    this.week = new Set(input.workWeek?.length ? input.workWeek : [1, 2, 3, 4, 5]);
    for (const e of input.exceptions ?? []) {
      const a = toDay(e.from);
      const b = toDay(e.to);
      if (b < a) throw new Error(`例外日起迄顛倒：${e.from}～${e.to}`);
      for (let d = a; d <= b; d++) this.exceptions.set(d, e.working);
    }
    if (this.week.size === 0 && ![...this.exceptions.values()].some(Boolean)) {
      throw new Error('日曆沒有任何工作日');
    }
  }

  isWorkingDay(day: number): boolean {
    const ex = this.exceptions.get(day);
    if (ex !== undefined) return ex;
    return this.week.has(isoWeekday(day));
  }

  /** 當天或之後的第一個工作日 */
  nextWorkingDay(day: number): number {
    let d = day;
    for (let guard = 0; !this.isWorkingDay(d); guard++, d++) {
      if (guard > 3660) throw new Error('十年內找不到工作日');
    }
    return d;
  }

  /** 當天或之前的最後一個工作日 */
  prevWorkingDay(day: number): number {
    let d = day;
    for (let guard = 0; !this.isWorkingDay(d); guard++, d--) {
      if (guard > 3660) throw new Error('十年內找不到工作日');
    }
    return d;
  }

  /**
   * 從工作日 day 往後（n>0）或往前（n<0）移動 n 個工作日。
   * 若 day 不是工作日，先移到下一個工作日再開始算。
   */
  addWorkingDays(day: number, n: number): number {
    let d = this.nextWorkingDay(day);
    const step = n >= 0 ? 1 : -1;
    let left = Math.abs(n);
    while (left > 0) {
      d += step;
      if (this.isWorkingDay(d)) left--;
    }
    return d;
  }

  /** [a, b) 之間的工作日數；b < a 時為負 */
  workingDaysBetween(a: number, b: number): number {
    if (b < a) return -this.workingDaysBetween(b, a);
    let n = 0;
    for (let d = a; d < b; d++) if (this.isWorkingDay(d)) n++;
    return n;
  }

  /** 字串版：工期 n 個工作日的任務從 start 開始，哪一天完成（n≥1） */
  finishOf(start: DateStr, duration: number): DateStr {
    const s = this.nextWorkingDay(toDay(start));
    return fromDay(duration <= 0 ? s : this.addWorkingDays(s, duration - 1));
  }
}

/**
 * 工作時間軸：把日期換成「工作日邊界」的整數點。
 *
 * - 點 p 是第 p 個工作日（以 anchor 為 0）的上班開始（08:00），
 *   也等於第 p−1 個工作日的下班（17:00）。
 * - 為了和 MS Project 一樣分辨「17:00 完成的里程碑」與「隔天 08:00」，
 *   對外用「鍵值」：偶數 2p＝第 p 天 08:00；奇數 2p−1＝第 p−1 天 17:00。
 *   鍵值越大時間越晚，可以直接比大小。
 */
export class WorkTimeline {
  readonly cal: WorkCalendar;
  private readonly anchor: number;
  /** 工作日序列 days[k] 的點號＝k − offset */
  private days: number[] = [];
  private offset = 0;
  private lo: number;
  private hi: number;

  constructor(cal: WorkCalendar, anchorDay: number) {
    this.cal = cal;
    this.anchor = anchorDay;
    this.lo = anchorDay;
    this.hi = anchorDay - 1;
    this.ensure(anchorDay - 400, anchorDay + 800);
  }

  private ensure(lo: number, hi: number) {
    if (lo >= this.lo && hi <= this.hi) return;
    const nlo = Math.min(lo, this.lo);
    const nhi = Math.max(hi, this.hi);
    const days: number[] = [];
    let before = 0;
    for (let d = nlo; d <= nhi; d++) {
      if (this.cal.isWorkingDay(d)) {
        if (d < this.anchor) before++;
        days.push(d);
      }
    }
    this.days = days;
    this.offset = before;
    this.lo = nlo;
    this.hi = nhi;
  }

  /** 日期當天 08:00 的點（非工作日＝下一個工作日 08:00） */
  startPoint(day: number): number {
    this.ensure(day - 10, day + 10);
    // 第一個 ≥ day 的工作日索引
    let a = 0;
    let b = this.days.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (this.days[m] < day) a = m + 1;
      else b = m;
    }
    return a - this.offset;
  }

  /** 日期當天 17:00 的點（非工作日＝前一個工作日 17:00） */
  endPoint(day: number): number {
    return this.startPoint(day + 1);
  }

  /** 點號 p 對應的工作日 */
  dayOfPoint(p: number): number {
    let k = p + this.offset;
    while (k < 0 || k >= this.days.length) {
      const span = this.hi - this.lo + 1;
      this.ensure(this.lo - (k < 0 ? span : 0), this.hi + (k >= 0 ? span : 0));
      k = p + this.offset;
    }
    return this.days[k];
  }

  // ---- 鍵值 ----
  static startKey(p: number): number {
    return 2 * p;
  }
  static endKey(p: number): number {
    return 2 * p - 1;
  }
  static pointOf(key: number): number {
    return Math.ceil(key / 2);
  }

  /** 日期字串 → 鍵值；沒寫時間時用 defaultTime */
  keyOf(date: DateStr, defaultTime: '08:00' | '17:00'): number {
    const t = timeOf(date) ?? defaultTime;
    const day = toDay(date);
    if (t === '08:00') return WorkTimeline.startKey(this.startPoint(day));
    if (t === '17:00') return WorkTimeline.endKey(this.endPoint(day));
    throw new Error(`只支援 08:00／17:00：${date}`);
  }

  /** 鍵值 → 顯示日期 */
  dateOfKey(key: number): DateStr {
    const p = WorkTimeline.pointOf(key);
    return fromDay(this.dayOfPoint(key % 2 === 0 ? p : p - 1));
  }
}
