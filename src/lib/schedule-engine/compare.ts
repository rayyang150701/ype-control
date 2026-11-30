/**
 * 兩個版本逐任務比較（例如「原始版本」vs「目前」）。
 *
 * - 差距一律用「日曆天」（和 Excel 手算一致）；工作日只在排程推算內部使用。
 * - 正數＝晚了（延誤），負數＝提前。
 * - 「被推遲」＝前置任務完成日延誤的天數（不超過本任務開始日延誤的天數）；
 *   「自身延誤」＝完成日差 − 被推遲。
 */
import { calendarDaysBetween, toDay } from './calendar';
import type {
  CompareInput,
  CompareResult,
  CompareTask,
  DateStr,
  LinkInput,
  ScheduleInput,
  ScheduleResult,
  TaskVariance,
} from './types';

function maxDate(a: DateStr, b: DateStr): DateStr {
  return toDay(a) >= toDay(b) ? a : b;
}

/** 目前版本用來比較的完成日：實際 → 預計 → （已過原定又沒填預計時）今天 → 推算 */
function currentFinishOf(
  cur: CompareTask,
  baselineFinish: DateStr | null,
  today: DateStr,
): { date: DateStr | null; source: TaskVariance['finishSource']; needsUpdate: boolean } {
  if (cur.done && (cur.actualFinish || cur.finish)) {
    return { date: (cur.actualFinish ?? cur.finish)!.slice(0, 10), source: 'actual', needsUpdate: false };
  }
  if (cur.forecastFinish) return { date: cur.forecastFinish.slice(0, 10), source: 'forecast', needsUpdate: false };
  const overdue = baselineFinish != null && toDay(today) > toDay(baselineFinish);
  if (cur.finish == null) return { date: overdue ? today : null, source: overdue ? 'today' : null, needsUpdate: overdue };
  const sched = cur.finish.slice(0, 10);
  if (overdue && toDay(today) > toDay(sched)) return { date: today, source: 'today', needsUpdate: true };
  return { date: sched, source: 'scheduled', needsUpdate: overdue };
}

export interface CompareOptions {
  /** 目前版本的相依（用來算「被前置推遲」）；沒給時全部算自身延誤 */
  links?: LinkInput[];
}

export function compareVersions(input: CompareInput, options: CompareOptions = {}): CompareResult {
  const base = new Map(input.baseline.tasks.map((t) => [t.id, t]));
  const cur = new Map(input.current.tasks.map((t) => [t.id, t]));
  const today = input.today.slice(0, 10);

  // 第一輪：完成日差
  const out = new Map<number, TaskVariance>();
  const ids = [...cur.keys(), ...[...base.keys()].filter((id) => !cur.has(id))];
  for (const id of ids) {
    const b = base.get(id);
    const c = cur.get(id);
    if (!c) {
      out.set(id, {
        id,
        name: b!.name,
        status: 'removed',
        baselineStart: b!.start,
        baselineFinish: b!.finish,
        currentFinish: null,
        finishSource: null,
        finishVarianceDays: null,
        startVarianceDays: null,
        pushedDays: null,
        ownDelayDays: null,
        needsUpdate: false,
        critical: false,
        summary: !!b!.summary,
      });
      continue;
    }
    if (!b || b.finish == null) {
      out.set(id, {
        id,
        name: c.name,
        status: 'added',
        baselineStart: null,
        baselineFinish: null,
        currentFinish: c.finish,
        finishSource: c.finish ? (c.done ? 'actual' : 'scheduled') : null,
        finishVarianceDays: null,
        startVarianceDays: null,
        pushedDays: null,
        ownDelayDays: null,
        needsUpdate: false,
        critical: !!c.critical,
        summary: !!c.summary,
      });
      continue;
    }
    const cf = currentFinishOf(c, b.finish, today);
    const fv = cf.date ? calendarDaysBetween(b.finish, cf.date) : null;
    const sv = c.start && b.start ? calendarDaysBetween(b.start, c.start) : null;
    out.set(id, {
      id,
      name: c.name ?? b.name,
      status: fv == null ? 'on-time' : fv > 0 ? 'late' : fv < 0 ? 'early' : 'on-time',
      baselineStart: b.start,
      baselineFinish: b.finish,
      currentFinish: cf.date,
      finishSource: cf.source,
      finishVarianceDays: fv,
      startVarianceDays: sv,
      pushedDays: null,
      ownDelayDays: null,
      needsUpdate: cf.needsUpdate,
      critical: !!c.critical,
      summary: !!c.summary,
    });
  }

  // 第二輪：被推遲 vs 自身延誤
  const predsOf = new Map<number, number[]>();
  for (const l of options.links ?? []) {
    if (!predsOf.has(l.succ)) predsOf.set(l.succ, []);
    predsOf.get(l.succ)!.push(l.pred);
  }
  const allPreds = (id: number): number[] => {
    // 自己的前置＋所有上層摘要的前置（摘要的前置條件會傳給子任務）
    const res: number[] = [];
    const seen = new Set<number>();
    let x: number | null | undefined = id;
    while (x != null && !seen.has(x)) {
      seen.add(x);
      res.push(...(predsOf.get(x) ?? []));
      x = cur.get(x)?.parentId ?? null;
    }
    return res;
  };
  for (const v of out.values()) {
    if (v.finishVarianceDays == null) continue;
    let pushed = 0;
    for (const p of allPreds(v.id)) {
      const pv = out.get(p)?.finishVarianceDays;
      if (pv != null && pv > pushed) pushed = pv;
    }
    // 被推遲不超過本任務開始日實際延後的天數
    const sv = v.startVarianceDays ?? 0;
    pushed = Math.max(0, Math.min(pushed, sv, Math.max(v.finishVarianceDays, 0)));
    v.pushedDays = pushed;
    v.ownDelayDays = v.finishVarianceDays - pushed;
  }

  const baselineProjectFinish = input.baseline.projectFinish ?? latest(input.baseline.tasks.map((t) => t.finish));
  let currentProjectFinish = input.current.projectFinish ?? null;
  // 目前完工：取推算完工與各任務比較用完成日中最晚的
  const finishes = [...out.values()].filter((v) => v.status !== 'removed').map((v) => v.currentFinish);
  const lastTask = latest(finishes);
  if (lastTask) currentProjectFinish = currentProjectFinish ? maxDate(currentProjectFinish, lastTask) : lastTask;

  return {
    tasks: ids.map((id) => out.get(id)!),
    projectVarianceDays:
      baselineProjectFinish && currentProjectFinish ? calendarDaysBetween(baselineProjectFinish, currentProjectFinish) : null,
    baselineProjectFinish,
    currentProjectFinish,
  };
}

function latest(dates: Array<DateStr | null | undefined>): DateStr | null {
  let r: DateStr | null = null;
  for (const d of dates) if (d && (r == null || toDay(d) > toDay(r))) r = d.slice(0, 10);
  return r;
}

/** 把引擎結果轉成比較用的任務清單 */
export function toCompareTasks(
  input: ScheduleInput,
  result: ScheduleResult,
  extra: Record<number, { forecastFinish?: DateStr | null }> = {},
): CompareTask[] {
  return input.tasks.map((t) => {
    const r = result.byId[t.id];
    return {
      id: t.id,
      name: t.name,
      start: r.start,
      finish: r.finish,
      actualFinish: r.summary ? (r.percent >= 100 ? r.finish : null) : (t.actualFinish?.slice(0, 10) ?? null),
      forecastFinish: extra[t.id]?.forecastFinish ?? null,
      done: r.percent >= 100,
      critical: r.critical,
      summary: r.summary,
      parentId: t.parentId,
      duration: r.duration,
    };
  });
}
