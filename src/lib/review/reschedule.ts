/**
 * 「目前排程」自動順延（規格 4.3／5；Ray 2026-11-30 決定）。
 *
 * 目前排程＝計畫版本的工期與相依＋負責人在「實際進度」填的實際開始／實際完成／預計完成，
 * 交給排程引擎（src/lib/schedule-engine/）重推：
 * - 已完成：以實際日期為準。
 * - 未完成、有預計完成日：以預計完成日為準（進行中＝實際開始～預計完成；未開始＝不早於預計完成日完成）。
 * - 未完成、已過原定完成日、沒填預計：至少到今天（和原本「視為今天」的規則一致）。
 * - 其餘：依相依與工期往後推；不會比計畫提早（每個未開始的任務都有「不早於原定開始」）。
 *
 * 為了不讓「匯入的排程」因為日曆差異（MS Project 的日曆和公司假日不完全一樣）出現假的延誤，
 * 引擎跑兩次：只有計畫（P）與計畫＋實際／預計（R）。只把 R 比 P 晚的天數加到原本的日期上；
 * 用本系統計畫排程建的專案（有已發布的計畫）直接採用 R 的日期（opts.engineDates）：
 * 原本日期是發布時連同實際進度一起推算的，和只看計畫的 P 不同，用差距相加會重複扣除、甚至落在假日。
 *
 * 沒有相依（例如只有日期的舊匯入檔）或引擎推不動（循環等）→ 不重推，維持原本做法，由畫面註明。
 * 開案版本與檢討紀錄快照完全不受影響（只改「目前」的推算）。
 */
import { CycleError, ScheduleInputError, schedule, type CalendarInput, type TaskInput } from '@/lib/schedule-engine';
import { addDays, diffDays, isDateStr } from './dates';
import type { DateStr, ScheduleImportLink, SchedTask } from './types';

export type RescheduleStatus = 'engine' | 'no-links' | 'error';

export interface RescheduleResult {
  status: RescheduleStatus;
  /** 失敗原因（status＝'error'） */
  message?: string;
  /** 自動順延的任務：uid → 順延後的開始／完成（沒順延的不在裡面） */
  moved: Map<string, { start: DateStr | null; finish: DateStr }>;
  /** 用到的相依（uid 對 uid） */
  links: ScheduleImportLink[];
}

const d10 = (d: string) => d.slice(0, 10);

function isDone(t: SchedTask) {
  return !!t.actualFinish || t.percent >= 100;
}

export function rescheduleCurrent(
  tasksIn: SchedTask[],
  linksIn: ScheduleImportLink[],
  calendar: CalendarInput,
  today: DateStr,
  opts: { engineDates?: boolean } = {},
): RescheduleResult {
  const empty = (status: RescheduleStatus, message?: string): RescheduleResult => ({ status, message, moved: new Map(), links: [] });
  const tasks = tasksIn.filter((t) => t.outlineLevel >= 1).slice().sort((a, b) => a.sort - b.sort);
  const idOf = new Map(tasks.map((t, i) => [t.uid, i + 1]));
  const links = linksIn.filter((l) => idOf.has(l.predId) && idOf.has(l.succId) && l.predId !== l.succId);
  if (!links.length) return empty('no-links');

  const hasKids = new Set(tasks.map((t) => t.parentUid).filter((p): p is string => !!p && idOf.has(p)));
  const starts = tasks.flatMap((t) => [t.start, t.actualStart]).filter((d): d is string => !!d && isDateStr(d)).sort();
  if (!starts.length) return empty('no-links');
  const projectStart = starts[0];

  const build = (withActuals: boolean): TaskInput[] =>
    tasks.map((t) => {
      const summary = hasKids.has(t.uid);
      const base: TaskInput = {
        id: idOf.get(t.uid)!,
        name: t.name,
        outlineLevel: t.outlineLevel,
        parentId: t.parentUid && idOf.has(t.parentUid) ? idOf.get(t.parentUid)! : null,
        summary,
        mode: 'auto',
        duration: summary ? 0 : Math.max(0, Math.round(t.durationDays)),
      };
      if (summary) return base;
      const planned: TaskInput = t.start ? { ...base, constraintType: 'SNET', constraintDate: t.start } : base;
      if (!withActuals) return planned;

      if (isDone(t)) {
        const af = t.actualFinish ?? t.forecastFinish ?? t.finish;
        return { ...base, actualStart: t.actualStart ?? (af && t.start && t.start <= af ? t.start : af), actualFinish: af, percentComplete: 100 };
      }
      // 未完成：目標完成日＝預計完成；沒填預計又已過原定完成日 → 今天
      const target = t.forecastFinish ?? (t.finish && t.finish < today ? today : null);
      if (t.actualStart) {
        // 進行中：開始＝實際開始；有目標完成日就固定在那天（手動任務已開始＝完成日保留輸入）
        return target
          ? { ...base, mode: 'manual', actualStart: t.actualStart, manualStart: t.actualStart, manualFinish: target < t.actualStart ? t.actualStart : target, percentComplete: t.percent }
          : { ...base, actualStart: t.actualStart, percentComplete: t.percent };
      }
      // 未開始：有目標完成日 → 不早於那天完成；否則不早於原定開始
      return target ? { ...base, constraintType: 'FNET', constraintDate: target } : planned;
    });

  const engineLinks = links.map((l) => ({ pred: idOf.get(l.predId)!, succ: idOf.get(l.succId)!, type: l.type, lag: l.lagDays ?? 0 }));
  let P, R;
  try {
    P = schedule({ projectStart, calendar, tasks: build(false), links: engineLinks });
    R = schedule({ projectStart, calendar, tasks: build(true), links: engineLinks });
  } catch (e) {
    const msg =
      e instanceof CycleError ? '相依有循環' : e instanceof ScheduleInputError ? e.message : e instanceof Error ? e.message : String(e);
    return empty('error', msg);
  }

  const moved = new Map<string, { start: DateStr | null; finish: DateStr }>();
  for (const t of tasks) {
    if (hasKids.has(t.uid) || isDone(t) || t.forecastFinish || !t.finish) continue;
    const id = idOf.get(t.uid)!;
    const p = P.byId[id];
    const r = R.byId[id];
    if (opts.engineDates) {
      // 用本系統計畫排程建立的專案：直接採用引擎推算的日期（已含工作日曆、假日與所有前置的實際／預計日期）
      const rf = d10(r.finish);
      if (rf <= t.finish) continue;
      moved.set(t.uid, { start: t.actualStart ?? d10(r.start), finish: rf });
      continue;
    }
    const shiftFinish = diffDays(d10(p.finish), d10(r.finish));
    if (shiftFinish <= 0) continue;
    const shiftStart = diffDays(d10(p.start), d10(r.start));
    moved.set(t.uid, {
      start: t.actualStart ?? (t.start ? addDays(t.start, Math.max(0, shiftStart)) : d10(r.start)),
      finish: addDays(t.finish, shiftFinish),
    });
  }
  return { status: 'engine', moved, links };
}
