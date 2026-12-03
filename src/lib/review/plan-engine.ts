/**
 * 計畫排程 ↔ 排程引擎（src/lib/schedule-engine/）的轉接（純函式）。
 *
 * - 工作日曆：週一～五上班＋公司假日資料（getHolidays()）。
 *   假日的類別（Holiday.category）是「補班」→ 那天上班；其他類別一律當放假。
 * - 鎖定後重排：把「實際進度」已填的實際開始／完成一起交給引擎，已完成的任務日期固定，後面的任務跟著移動。
 * - 錯誤（循環相依、摘要接自己的子任務…）一律換成「第 N 列「名稱」」的說法。
 */
import {
  CycleError,
  ScheduleInputError,
  schedule,
  type CalendarInput,
  type ScheduleResult,
  type TaskInput,
} from '@/lib/schedule-engine';
import { MAKEUP_WORKDAY_CATEGORY } from '@/lib/calendar-helper';
import { isDateStr } from './dates';
import { isSummaryAt, parentIndex, wbsNumbers, type PlanDoc } from './plan';
import type { DateStr, ScheduleImportFile, ScheduleImportKind } from './types';

export { MAKEUP_WORKDAY_CATEGORY };

export interface CalendarHoliday {
  date: string;
  name?: string;
  category?: string;
}

export function calendarFromHolidays(holidays: CalendarHoliday[]): CalendarInput {
  return {
    workWeek: [1, 2, 3, 4, 5],
    exceptions: holidays
      .filter((h) => isDateStr(h.date))
      .map((h) => ({ from: h.date, to: h.date, working: (h.category || '').trim() === MAKEUP_WORKDAY_CATEGORY })),
  };
}

/** 鎖定後已填的實際資料（key＝PlanTask.key＝sched_tasks.source_uid） */
export interface PlanActual {
  actualStart: DateStr | null;
  actualFinish: DateStr | null;
  percent: number;
}

export interface PlanRowResult {
  uid: number;
  row: number;
  wbs: string;
  summary: boolean;
  milestone: boolean;
  start: DateStr;
  finish: DateStr;
  /** 工期（工作日）；摘要＝推算 */
  duration: number;
  critical: boolean;
  totalFloat: number;
  percent: number;
  actualStart: DateStr | null;
  actualFinish: DateStr | null;
}

export type PlanRun =
  | {
      ok: true;
      rows: PlanRowResult[];
      byUid: Map<number, PlanRowResult>;
      projectStart: DateStr;
      projectFinish: DateStr;
      warnings: string[];
    }
  | {
      ok: false;
      message: string;
      /** 有問題的列號（1 起算） */
      badRows: number[];
      cycle: boolean;
    };

const d10 = (d: string) => d.slice(0, 10);

function engineInput(doc: PlanDoc, calendar: CalendarInput, actuals?: Map<string, PlanActual>) {
  const tasks: TaskInput[] = doc.tasks.map((t, i) => {
    const summary = isSummaryAt(doc.tasks, i);
    const p = parentIndex(doc.tasks, i);
    const a = summary ? undefined : actuals?.get(t.key);
    return {
      id: t.uid,
      name: t.name,
      outlineLevel: t.level,
      parentId: p >= 0 ? doc.tasks[p].uid : null,
      summary,
      mode: 'auto',
      duration: summary ? 0 : t.duration,
      milestone: !summary && t.duration === 0,
      constraintType: t.constraintType,
      constraintDate: t.constraintType === 'ASAP' ? null : t.constraintDate,
      actualStart: a?.actualStart ?? (a?.actualFinish ? a.actualFinish : null),
      actualFinish: a?.actualFinish ?? null,
      percentComplete: a ? (a.actualFinish ? 100 : a.percent) : 0,
      owner: t.owner || null,
    };
  });
  const links = doc.links.map((l) => ({ pred: l.pred, succ: l.succ, type: l.type, lag: l.lag }));
  // 保留原時段的摘要：加一個不顯示的框架子任務（原本的工期與限制），
  // 沒有自己前置的直屬子任務以 SS 接在框架之後（不早於框架開始）
  const hasPred = new Set(doc.links.map((l) => l.succ));
  const extra: TaskInput[] = [];
  doc.tasks.forEach((t, i) => {
    if (!t.keepFrame || !isSummaryAt(doc.tasks, i)) return;
    const fid = FRAME_ID_BASE + t.uid;
    const a = actuals?.get(t.key);
    extra.push({
      id: fid,
      name: `${t.name}（原時段）`,
      outlineLevel: t.level + 1,
      parentId: t.uid,
      summary: false,
      mode: 'auto',
      duration: t.duration,
      milestone: t.duration === 0,
      constraintType: t.constraintType,
      constraintDate: t.constraintType === 'ASAP' ? null : t.constraintDate,
      actualStart: a?.actualStart ?? (a?.actualFinish ? a.actualFinish : null),
      actualFinish: a?.actualFinish ?? null,
      percentComplete: a ? (a.actualFinish ? 100 : a.percent) : 0,
      owner: null,
    });
    for (let k = i + 1; k < doc.tasks.length && doc.tasks[k].level > t.level; k++) {
      const c = doc.tasks[k];
      if (c.level === t.level + 1 && !hasPred.has(c.uid) && c.constraintType === 'ASAP') {
        links.push({ pred: fid, succ: c.uid, type: 'SS', lag: 0 });
      }
    }
  });
  return {
    projectStart: doc.projectStart,
    calendar,
    tasks: [...tasks, ...extra],
    links,
  };
}

/** 框架子任務的 id（不會和計畫任務 uid 撞到；schema 限制 uid ≤ 1e9） */
const FRAME_ID_BASE = 2_000_000_000;

export function runPlan(doc: PlanDoc, calendar: CalendarInput, actuals?: Map<string, PlanActual>): PlanRun {
  const rowOf = new Map(doc.tasks.map((t, i) => [t.uid, i + 1]));
  const label = (uid: number) => {
    const r = rowOf.get(uid);
    return r ? `第 ${r} 列「${doc.tasks[r - 1].name || '（未命名）'}」` : `任務 ${uid}`;
  };
  if (!isDateStr(doc.projectStart)) return { ok: false, message: '請填專案開始日', badRows: [], cycle: false };
  if (!doc.tasks.length) return { ok: false, message: '至少要有一個任務', badRows: [], cycle: false };
  for (const [i, t] of doc.tasks.entries()) {
    if (t.constraintType !== 'ASAP' && !isDateStr(t.constraintDate)) {
      return { ok: false, message: `第 ${i + 1} 列「${t.name}」：限制「不早於」要填日期`, badRows: [i + 1], cycle: false };
    }
  }

  let result: ScheduleResult;
  try {
    result = schedule(engineInput(doc, calendar, actuals));
  } catch (err) {
    if (err instanceof CycleError) {
      const ids = err.taskIds;
      return {
        ok: false,
        cycle: true,
        message: `循環相依（前置任務繞回自己）：${ids.map(label).join(' → ')}。請改掉其中一個前置任務。`,
        badRows: [...new Set(ids.map((id) => rowOf.get(id)).filter((r): r is number => !!r))],
      };
    }
    if (err instanceof ScheduleInputError) {
      const what = err.message.replace(/[:：].*$/, '');
      return {
        ok: false,
        cycle: false,
        message: err.taskId !== undefined ? `${label(err.taskId)}：${what}` : err.message,
        badRows: err.taskId !== undefined && rowOf.has(err.taskId) ? [rowOf.get(err.taskId)!] : [],
      };
    }
    return { ok: false, cycle: false, message: err instanceof Error ? err.message : String(err), badRows: [] };
  }

  const wbs = wbsNumbers(doc.tasks);
  const rows: PlanRowResult[] = doc.tasks.map((t, i) => {
    const r = result.byId[t.uid];
    const summary = isSummaryAt(doc.tasks, i);
    const a = summary ? undefined : actuals?.get(t.key);
    return {
      uid: t.uid,
      row: i + 1,
      wbs: wbs[i],
      summary,
      milestone: !summary && t.duration === 0,
      start: d10(r.start),
      finish: d10(r.finish),
      duration: summary ? r.duration : t.duration,
      critical: r.critical,
      totalFloat: r.totalFloat,
      percent: r.percent,
      actualStart: a?.actualStart ?? null,
      actualFinish: a?.actualFinish ?? null,
    };
  });
  return {
    ok: true,
    rows,
    byUid: new Map(rows.map((r) => [r.uid, r])),
    projectStart: d10(result.projectStart),
    projectFinish: d10(result.projectFinish),
    warnings: result.warnings,
  };
}

/** 推算結果 → 系統的匯入格式（鎖定／另存新版本時寫進 sched_versions、sched_tasks） */
export function planToImportFile(
  doc: PlanDoc,
  run: Extract<PlanRun, { ok: true }>,
  kind: ScheduleImportKind,
  projectName?: string,
  opts: { includeActuals?: boolean } = {},
): ScheduleImportFile {
  const keyOf = new Map(doc.tasks.map((t) => [t.uid, t.key]));
  return {
    format: 'ype-schedule',
    version: 1,
    kind,
    projectName,
    tasks: doc.tasks.map((t, i) => {
      const r = run.rows[i];
      const p = parentIndex(doc.tasks, i);
      return {
        id: t.key,
        parentId: p >= 0 ? doc.tasks[p].key : null,
        wbs: r.wbs,
        name: t.name.trim() || '（未命名）',
        outlineLevel: t.level,
        isSummary: r.summary,
        durationDays: r.duration,
        start: r.start,
        finish: r.finish,
        actualStart: opts.includeActuals && !r.summary ? t.actual?.start ?? null : null,
        actualFinish: opts.includeActuals && !r.summary ? t.actual?.finish ?? null : null,
        percent: opts.includeActuals && !r.summary ? t.actual?.percent ?? 0 : 0,
        owner: t.owner.trim() || null,
      };
    }),
    links: doc.links.map((l) => ({ predId: keyOf.get(l.pred)!, succId: keyOf.get(l.succ)!, type: l.type, lagDays: l.lag })),
  };
}

/** 目前排程任務 → 引擎用的實際資料 */
export function actualsFromTasks(
  tasks: { uid: string; actualStart: DateStr | null; actualFinish: DateStr | null; percent: number }[],
): Map<string, PlanActual> {
  const m = new Map<string, PlanActual>();
  for (const t of tasks) {
    if (t.actualStart || t.actualFinish || t.percent > 0) {
      m.set(t.uid, { actualStart: t.actualStart, actualFinish: t.actualFinish, percent: t.percent });
    }
  }
  return m;
}
