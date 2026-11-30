/**
 * 排程引擎試算頁的資料處理（純函式，不碰畫面）：
 * 套用使用者的修改、重算、和 MS Project 標準答案對照。
 */
import {
  CycleError,
  ScheduleInputError,
  calendarDaysBetween,
  schedule,
  type LinkInput,
  type LinkType,
  type ScheduleInput,
  type ScheduleResult,
} from '@/lib/schedule-engine';
import type { FixtureCase } from '@/lib/schedule-engine/__fixtures__/check';

export type { FixtureCase };

/** 頁面一開始拿到的案例清單（不含內容，內容選了才載入） */
export interface CaseIndexItem {
  file: string; // case-01.json
  num: string; // 01
  name: string; // 專案 A-v1
  project: string; // 專案 A
  tasks: number;
}

export interface LabEdits {
  /** 任務 id → 新工期 */
  duration: Record<number, number>;
  /** 任務 id → 新實際完成日；null＝清除實際日期（改回未開始） */
  actualFinish: Record<number, string | null>;
  /** `${pred}-${succ}` → 新延後天數 */
  lag: Record<string, number>;
  /** 使用者新增的相依 */
  extraLinks: LinkInput[];
}

export const EMPTY_EDITS: LabEdits = { duration: {}, actualFinish: {}, lag: {}, extraLinks: [] };

export function hasEdits(e: LabEdits): boolean {
  return (
    Object.keys(e.duration).length > 0 ||
    Object.keys(e.actualFinish).length > 0 ||
    Object.keys(e.lag).length > 0 ||
    e.extraLinks.length > 0
  );
}

export const linkKey = (l: Pick<LinkInput, 'pred' | 'succ'>) => `${l.pred}-${l.succ}`;

/** 把修改套到案例輸入上 */
export function applyEdits(c: FixtureCase, e: LabEdits): ScheduleInput {
  const tasks = c.tasks.map((t) => {
    const out = { ...t };
    if (e.duration[t.id] !== undefined) {
      out.duration = e.duration[t.id];
      out.actualDuration = null;
    }
    if (t.id in e.actualFinish) {
      const af = e.actualFinish[t.id];
      if (af) {
        out.actualFinish = af;
        out.percentComplete = 100;
        out.actualDuration = null;
      } else {
        out.actualStart = null;
        out.actualFinish = null;
        out.percentComplete = 0;
        out.actualDuration = null;
      }
    }
    return out;
  });
  const links = [
    ...c.links.map((l) => (e.lag[linkKey(l)] !== undefined ? { ...l, lag: e.lag[linkKey(l)] } : l)),
    ...e.extraLinks,
  ];
  return { projectStart: c.projectStart, calendar: c.calendar, tasks, links };
}

export type RunOutcome =
  | { ok: true; result: ScheduleResult }
  | { ok: false; cycle: number[]; message: string }
  | { ok: false; cycle: null; message: string };

export function run(input: ScheduleInput): RunOutcome {
  try {
    return { ok: true, result: schedule(input) };
  } catch (err) {
    if (err instanceof CycleError) return { ok: false, cycle: err.taskIds, message: err.message };
    if (err instanceof ScheduleInputError) return { ok: false, cycle: null, message: err.message };
    return { ok: false, cycle: null, message: err instanceof Error ? err.message : String(err) };
  }
}

/** 大綱編號（1、1.1、1.2.1…），依任務順序與層級推出 */
export function wbsNumbers(c: FixtureCase): Record<number, string> {
  const counters: number[] = [];
  const out: Record<number, string> = {};
  for (const t of c.tasks) {
    const lvl = Math.max(1, t.outlineLevel);
    counters.length = lvl;
    counters[lvl - 1] = (counters[lvl - 1] ?? 0) + 1;
    for (let i = 0; i < lvl - 1; i++) if (!counters[i]) counters[i] = 1;
    out[t.id] = counters.slice(0, lvl).join('.');
  }
  return out;
}

/** 前置任務寫法：4FS+2、7SS、3FF-1 */
export function linkLabel(l: { pred: number; type: LinkType; lag: number }): string {
  const lag = l.lag > 0 ? `+${l.lag}` : l.lag < 0 ? `${l.lag}` : '';
  return `${l.pred}${l.type}${lag}`;
}

export function calDiff(a: string | null | undefined, b: string | null | undefined): number | null {
  if (!a || !b) return null;
  return calendarDaysBetween(a.slice(0, 10), b.slice(0, 10));
}

export function signed(n: number): string {
  return n > 0 ? `+${n}` : `${n}`;
}

/** 案例名稱「專案 A-v1」→ 分組「專案 A」 */
export function projectOf(name: string): string {
  return name.replace(/-v\d+$/, '');
}
