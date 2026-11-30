/**
 * 摘要任務彙總：開始＝子任務最早、完成＝子任務最晚；完成%＝依工期加權、四捨五入（未全部完成最多 99）。
 */
import { toDay } from './calendar';
import type { DateStr } from './types';

/**
 * 摘要完成%（照 MS Project）：
 *   Σ 子任務實際工期 ÷ Σ 子任務工期 × 100，四捨五入成整數；
 *   子任務沒有全部完成時最多顯示 99（不會因為四捨五入變成 100）。
 * 「子任務」指最底層的任務（中間的摘要不重複計算）。
 * 子任務工期全為 0（例如只有里程碑）時：全部完成＝100，否則 0。
 *
 * 註：概念驗證時以為是「無條件捨去」，用 52 份案例比對後確認 MS Project 是四捨五入
 * （捨去只有 203/289 一致，四捨五入＋實際工期 277/289，其餘是 MS Project 存檔本身不一致，見 README）。
 */
export function rollupPercent(
  leaves: Array<{ duration: number; percent: number; actualDuration?: number | null }>,
  /** 摘要本身還有未完成的工作（例如 MS Project 摘要上的資源指派）→ 不算全部完成 */
  pendingOwnWork = false,
): number {
  let d = 0;
  let a = 0;
  let allDone = leaves.length > 0 && !pendingOwnWork;
  for (const l of leaves) {
    const done = l.percent >= 100;
    if (!done) allDone = false;
    d += l.duration;
    a += done ? l.duration : (l.actualDuration ?? (l.duration * l.percent) / 100);
  }
  if (d === 0) return allDone ? 100 : 0;
  // 加一點容差，避免浮點誤差（例如 0.5 變成 0.49999）
  const p = Math.round((100 * a) / d + 1e-9);
  return p >= 100 && !allDone ? 99 : Math.min(100, p);
}

/** 摘要開始／完成：子任務中最早的開始與最晚的完成 */
export function rollupDates(children: Array<{ start: DateStr; finish: DateStr }>): { start: DateStr; finish: DateStr } | null {
  if (children.length === 0) return null;
  let s = children[0].start;
  let f = children[0].finish;
  for (const c of children) {
    if (toDay(c.start) < toDay(s)) s = c.start;
    if (toDay(c.finish) > toDay(f)) f = c.finish;
  }
  return { start: s, finish: f };
}
