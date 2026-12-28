/**
 * 檢討會／實際進度的計算（純函式；不讀資料庫，今天日期由參數傳入）。
 *
 * 規則（規格 4.5、4.6）
 * - 任務「目前完成日」：已完成 → 實際完成；未完成有預計 → 預計完成；
 *   否則用目前排程完成日，若已過今天仍未完成 → 視為今天（並提示負責人更新）。
 * - 有相依時，再用排程引擎把上面的日期往後推（reschedule.ts）：前面的任務晚了，後面的任務自動順延。
 *   沒有相依（只有日期的舊匯入檔）→ 不順延，畫面註明。
 * - 摘要任務：開始＝子任務最早、完成＝子任務最晚。
 * - 完成%（同 MS Project）：最底層任務用自己的完成%（已完成＝100）；
 *   摘要任務＝Σ(子孫底層任務工期 × 完成%) ÷ Σ 工期，四捨五入、未全部完成最多 99；工期都是 0 時取平均。總專案完成度用同一套算法。
 * - 階段延遲拆成「被前面階段推遲」與「自身延誤」；「尚有 N 天未說明原因」只算自身延誤。
 * - 延遲天數＝目前完成日 − 開案版本完成日（日曆天）；比原定早＝負數（顯示「提前」）。
 * - 開案版本之後才新增的任務：沒有原定日期，不計延誤。
 * - 階段＝第一層任務（outlineLevel 1）；若第一層只有一個摘要（整個專案包成一列，例如「○○POC專案」），
 *   改以第二層為階段，F/A、C/A 才能分階段顯示。
 * - F/A 依所屬階段彙總；同一原因（分類＋說明相同）跨多個任務只列一次，天數取最大值。
 * - 「尚有 N 天未說明」只計入決定階段完成日的任務鏈上的 F/A（2026-12-03 Ray 決定）：
 *   完成日＝階段完成日的底層任務，加上把它們往後推的前置任務（遞迴）；並行、被蓋過的任務 F/A
 *   照樣列出但標「並行，未影響完工」，不計入。寫在階段或摘要本身的 F/A 一律計入。
 */

import type {
  CorrectiveAction,
  DateStr,
  DelayReason,
  ProjectScheduleDataset,
  ReviewRecord,
  ReviewSnapshot,
  ReviewSnapshotPhase,
  SchedTask,
} from './types';
import type { CalendarInput } from '@/lib/schedule-engine';
import { DEFAULT_TAIWAN_HOLIDAYS } from '@/lib/calendar-helper';
import { diffDays, maxDate, minDate } from './dates';
import { sortFaByStartDate } from './fa-breakdown';
import { calendarFromHolidays } from './plan-engine';
import { rescheduleCurrent, type RescheduleStatus } from './reschedule';

export type CompareBase = 'baseline' | 'lastReview';

export interface DateRange {
  start: DateStr | null;
  finish: DateStr | null;
}

export interface TaskRow {
  task: SchedTask;
  depth: number;
  /** 所屬第一層階段任務的 id（階段本身＝自己） */
  phaseId: string | null;
  isLeaf: boolean;
  baseline: DateRange | null;
  current: DateRange;
  done: boolean;
  /** 未完成、已過目前排程完成日、沒填預計完成 → 需要負責人更新 */
  needsUpdate: boolean;
  /** current.finish − baseline.finish；沒有開案版本日期時為 null */
  delayDays: number | null;
  /** 被前置任務推遲的天數（日曆天，≥0）；沒有相依資料時為 0 */
  pushedDays: number;
  /** 被系統依相依自動順延（日期不是負責人自己填的） */
  autoShifted: boolean;
  addedAfterBaseline: boolean;
  /** 完成%（0–100，同 MS Project：四捨五入、未全部完成最多 99）：底層＝自己的完成%；摘要＝子孫底層任務依工期加權彙整 */
  progress: number;
}

export interface PhaseFa {
  key: string;
  ids: string[];
  category: string;
  description: string;
  days: number;
  taskNames: string[];
  reasons: DelayReason[];
  /** 這條原因只寫在並行、未決定階段完成日的任務上 → 不計入「尚有 N 天未說明」 */
  parallel?: boolean;
}

export interface PhaseChange {
  prevDelayDays: number | null;
  /** 這次 − 上次；任一邊沒有數字時為 null */
  delta: number | null;
  newFa: PhaseFa[];
  removedFa: { id: string; description: string; days: number }[];
  newCa: CorrectiveAction[];
  completedCa: CorrectiveAction[];
}

export interface PhaseView {
  row: TaskRow;
  fa: PhaseFa[];
  faTotal: number;
  /** 延遲裡「被前面階段推遲」的天數（≥0，不超過延遲天數）；被推遲的天數不需要 F/A 說明 */
  pushedDays: number;
  /** 推遲來自哪個階段（延誤最多的那個前置所在的階段） */
  pushedBy: string | null;
  /** 自身延誤＝延遲（只算晚的部分）− 被推遲；null：沒有開案版本日期 */
  ownDelayDays: number | null;
  /**
   * 自身延誤 − F/A 合計。
   * > 0：尚有 N 天未說明原因；< 0：F/A 合計比自身延誤多；null：沒有開案版本日期。
   */
  unexplainedDays: number | null;
  ca: CorrectiveAction[];
  change: PhaseChange | null;
}

export interface ProjectSummary {
  hasBaseline: boolean;
  hasSchedule: boolean;
  progress: number;
  baselineFinish: DateStr | null;
  forecastFinish: DateStr | null;
  delayDays: number | null;
  mainReason: { category: string; description: string; days: number } | null;
  maxDelayTask: { name: string; delayDays: number } | null;
  /** 延誤最多的階段（多產線時看得出是哪一條產線）；沒有延誤＝null */
  latePhase: { name: string; delayDays: number } | null;
  needsUpdateCount: number;
  openCaCount: number;
  lastReviewDate: DateStr | null;
  /** 與上次檢討比，預估完工移動幾天 */
  forecastMovedDays: number | null;
}

export interface ProjectReviewView {
  /** 'engine'＝有相依、已依相依自動順延；'no-links'＝沒有相依資料；'error'＝引擎推不動（message 說明） */
  reschedule: { status: RescheduleStatus; message?: string };
  rows: TaskRow[];
  phases: PhaseView[];
  summary: ProjectSummary;
  lastReview: ReviewRecord | null;
}

// ─────────────────────────────────────────────

function isTaskDone(t: SchedTask): boolean {
  return !!t.actualFinish || t.percent >= 100;
}

function leafCurrent(t: SchedTask, today: DateStr): { range: DateRange; done: boolean; needsUpdate: boolean } {
  const done = isTaskDone(t);
  const start = t.actualStart ?? t.start;
  if (done) {
    return { range: { start, finish: t.actualFinish ?? t.forecastFinish ?? t.finish }, done, needsUpdate: false };
  }
  if (t.forecastFinish) {
    return { range: { start, finish: t.forecastFinish }, done, needsUpdate: false };
  }
  if (t.finish && t.finish < today) {
    return { range: { start, finish: today }, done, needsUpdate: true };
  }
  return { range: { start, finish: t.finish }, done, needsUpdate: false };
}

/**
 * 「尚有 N 天未說明原因」要用哪一段延誤算：
 * - 'own'（2026-11-30 Ray 決定）：只算自身延誤，被前面階段推遲的天數不用 F/A 說明。
 * - 'total'：用整段延誤（舊做法，被推遲的天數也要說明）。
 */
export const FA_COVERS = 'own' as 'own' | 'total';

/** 預設工作日曆：週一～五＋內建國定假日（正式資料由伺服器帶公司假日進 ds.calendar） */
const DEFAULT_CALENDAR: CalendarInput = calendarFromHolidays(DEFAULT_TAIWAN_HOLIDAYS);

/** 目前排程的相依：sched_links（ds.links）沒有時，用開案版本快照裡的相依 */
export function currentLinks(ds: ProjectScheduleDataset) {
  return ds.links?.length ? ds.links : ds.baseline?.snapshot.links ?? [];
}

/**
 * 任務依 sort 排序後建立樹狀列（深度優先，與 MS Project 列順序相同）。
 * moved：依相依自動順延後的日期（reschedule.ts），沒有就照原本規則。
 */
/** 階段所在的層級：第一層只有一個摘要時為 2，否則為 1 */
export function phaseLevelOf(rows: TaskRow[]): number {
  const top = rows.filter((r) => r.depth === 1);
  return top.length === 1 && !top[0].isLeaf ? 2 : 1;
}

export function buildTaskRows(
  ds: ProjectScheduleDataset,
  today: DateStr,
  moved?: Map<string, { start: DateStr | null; finish: DateStr }>,
): TaskRow[] {
  const tasks = ds.tasks.filter((t) => t.outlineLevel >= 1).slice().sort((a, b) => a.sort - b.sort);
  const byUid = new Map(tasks.map((t) => [t.uid, t]));
  const children = new Map<string, SchedTask[]>();
  for (const t of tasks) {
    const p = t.parentUid && byUid.has(t.parentUid) ? t.parentUid : '__root__';
    if (!children.has(p)) children.set(p, []);
    children.get(p)!.push(t);
  }

  const baseMap = new Map<string, DateRange>();
  for (const bt of ds.baseline?.snapshot.tasks ?? []) baseMap.set(bt.id, { start: bt.start, finish: bt.finish });

  const rows: TaskRow[] = [];
  // 第一層只有一個摘要（整個專案包成一列）→ 以第二層為階段
  const roots = children.get('__root__') ?? [];
  const phaseLevel = roots.length === 1 && (children.get(roots[0].uid)?.length ?? 0) > 0 ? 2 : 1;

  /** dur/pts：底層任務工期與「工期×完成%」的總和；count/pctSum：工期都是 0 時改用平均 */
  type Agg = { current: DateRange; baseline: DateRange | null; done: boolean; dur: number; pts: number; count: number; pctSum: number };
  const visit = (t: SchedTask, phaseId: string | null): Agg => {
    const kids = children.get(t.uid) ?? [];
    const myPhase = t.outlineLevel === phaseLevel ? t.id : phaseId;
    const row: TaskRow = {
      task: t,
      depth: t.outlineLevel,
      phaseId: myPhase,
      isLeaf: kids.length === 0,
      baseline: baseMap.get(t.uid) ?? null,
      current: { start: null, finish: null },
      done: false,
      needsUpdate: false,
      delayDays: null,
      pushedDays: 0,
      autoShifted: false,
      addedAfterBaseline: !!ds.baseline && !baseMap.has(t.uid),
      progress: 0,
    };
    rows.push(row);
    let dur = 0;
    let pts = 0;
    let count = 0;
    let pctSum = 0;

    if (kids.length === 0) {
      const c = leafCurrent(t, today);
      row.current = c.range;
      row.done = c.done;
      row.needsUpdate = c.needsUpdate;
      const m = moved?.get(t.uid);
      if (m && c.range.finish && m.finish > c.range.finish) {
        row.current = { start: m.start ?? c.range.start, finish: m.finish };
        row.autoShifted = true;
      }
      const pct = c.done ? 100 : Math.max(0, Math.min(100, t.percent || 0));
      dur = Math.max(t.durationDays, 0);
      pts = dur * pct;
      count = 1;
      pctSum = pct;
    } else {
      const aggs = kids.map((k) => visit(k, myPhase));
      row.current = {
        start: minDate(...aggs.map((a) => a.current.start)),
        finish: maxDate(...aggs.map((a) => a.current.finish)),
      };
      row.done = aggs.every((a) => a.done);
      for (const a of aggs) {
        dur += a.dur;
        pts += a.pts;
        count += a.count;
        pctSum += a.pctSum;
      }
      // 摘要的開案版本日期：快照裡有就用快照（MS Project 會存摘要列），沒有就用子任務彙總
      if (!row.baseline || !row.baseline.finish) {
        const bs = aggs.map((a) => a.baseline).filter((b): b is DateRange => !!b);
        if (bs.length) {
          row.baseline = { start: minDate(...bs.map((b) => b.start)), finish: maxDate(...bs.map((b) => b.finish)) };
        }
      }
    }

    if (row.baseline?.finish && row.current.finish) {
      row.delayDays = diffDays(row.baseline.finish, row.current.finish);
    }
    row.progress = rollupPercent(dur, pts, count, pctSum, row.done);
    return { current: row.current, baseline: row.baseline, done: row.done, dur, pts, count, pctSum };
  };

  for (const t of children.get('__root__') ?? []) visit(t, null);
  return rows;
}

/**
 * 依工期加權的完成%，規則同 MS Project（排程引擎以 289 個真實 .mpp 驗證過）：
 * 四捨五入；子任務沒有全部完成時最多 99；工期都是 0 時取平均。
 */
export function rollupPercent(dur: number, pts: number, count: number, pctSum: number, allDone: boolean): number {
  if (count === 0) return 0;
  const p = Math.round((dur > 0 ? pts / dur : pctSum / count) + 1e-9);
  return p >= 100 && !allDone ? 99 : Math.min(100, p);
}

function faKey(r: Pick<DelayReason, 'category' | 'description'>): string {
  return `${r.category}｜${r.description.trim().replace(/\s+/g, ' ')}`;
}

function groupFa(reasons: DelayReason[], taskName: (id: string) => string): PhaseFa[] {
  const map = new Map<string, PhaseFa>();
  for (const r of reasons) {
    const key = faKey(r);
    const g = map.get(key);
    const tn = taskName(r.taskId);
    if (!g) {
      map.set(key, {
        key,
        ids: [r.id],
        category: r.category,
        description: r.description.trim(),
        days: r.days,
        taskNames: tn ? [tn] : [],
        reasons: [r],
      });
    } else {
      g.ids.push(r.id);
      g.reasons.push(r);
      g.days = Math.max(g.days, r.days);
      if (tn && !g.taskNames.includes(tn)) g.taskNames.push(tn);
    }
  }
  return sortFaByStartDate(Array.from(map.values()), (a, b) => b.days - a.days);
}

/**
 * 決定階段完成日的任務鏈：完成日＝階段完成日的底層任務，
 * 加上把它們往後推的前置任務（只看同一階段內、完成日最晚的前置，遞迴）。
 */
export function drivingTaskIds(
  phase: TaskRow,
  rows: TaskRow[],
  links: { predId: string; succId: string }[],
): Set<string> {
  const leaves = rows.filter((r) => r.isLeaf && r.phaseId === phase.task.id);
  const finish = phase.current.finish;
  const out = new Set<string>();
  if (!finish) return out;
  const byUid = new Map(leaves.map((r) => [r.task.uid, r]));
  const stack = leaves.filter((r) => r.current.finish === finish);
  while (stack.length) {
    const r = stack.pop()!;
    if (out.has(r.task.id)) continue;
    out.add(r.task.id);
    if (r.pushedDays <= 0 && !r.autoShifted) continue;
    const preds = links
      .filter((l) => l.succId === r.task.uid)
      .map((l) => byUid.get(l.predId))
      .filter((p): p is TaskRow => !!p && !!p.current.finish);
    if (!preds.length) continue;
    const latest = maxDate(...preds.map((p) => p.current.finish));
    for (const p of preds) if (p.current.finish === latest) stack.push(p);
  }
  return out;
}

function prevPhase(snapshot: ReviewSnapshot | undefined, uid: string): ReviewSnapshotPhase | undefined {
  return snapshot?.phases.find((p) => p.uid === uid);
}

export function computeProjectReview(ds: ProjectScheduleDataset, today: DateStr): ProjectReviewView {
  const resched = rescheduleCurrent(ds.tasks, currentLinks(ds), ds.calendar ?? DEFAULT_CALENDAR, today, {
    engineDates: !!ds.plan?.published,
  });
  const rows = buildTaskRows(ds, today, resched.moved);
  const push = resched.status === 'engine' ? pushAnalysis(rows, resched.links) : null;
  const rowById = new Map(rows.map((r) => [r.task.id, r]));
  const taskName = (id: string) => rowById.get(id)?.task.name ?? '';
  const lastReview = ds.reviews[0] ?? null;
  const prev = lastReview?.snapshot;

  const phaseLevel = phaseLevelOf(rows);
  const phaseRows = rows.filter((r) => r.depth === phaseLevel);
  // 寫在專案總列（第二層為階段時的第一層）上的 F/A、C/A：歸到決定專案完工日的階段
  const lastFinish = maxDate(...phaseRows.map((r) => r.current.finish));
  const drivingPhaseId = phaseRows.find((r) => r.current.finish === lastFinish)?.task.id ?? phaseRows[0]?.task.id;
  const phaseOfTask = (taskId: string) => {
    const t = rowById.get(taskId);
    if (!t) return undefined;
    return t.phaseId ?? (phaseLevel === 2 ? drivingPhaseId : undefined);
  };
  const phases: PhaseView[] = phaseRows
    .map((row) => {
      const inPhase = (taskId: string) => phaseOfTask(taskId) === row.task.id;
      const driving = drivingTaskIds(row, rows, currentLinks(ds));
      const counted = (taskId: string) => {
        const t = rowById.get(taskId);
        return !t || !t.isLeaf || driving.has(taskId); // 寫在階段／摘要本身的 F/A 一律計入
      };
      const phaseReasons = ds.delayReasons.filter((r) => inPhase(r.taskId));
      const fa = groupFa(phaseReasons, taskName).map((g) => ({
        ...g,
        parallel: g.reasons.every((r) => !counted(r.taskId)),
      }));
      // 只計入決定完成日的任務鏈；同一原因跨多個任務取最大值
      const faTotal = groupFa(phaseReasons.filter((r) => counted(r.taskId)), taskName).reduce((s, g) => s + g.days, 0);
      const ca = ds.correctiveActions
        .filter((c) => c.phaseTaskId === row.task.id || (phaseLevel === 2 && row.task.id === drivingPhaseId && phaseOfTask(c.phaseTaskId) === row.task.id && rowById.get(c.phaseTaskId)?.depth === 1))
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const late = row.delayDays === null ? null : Math.max(row.delayDays, 0);
      const ext = push?.phase.get(row.task.id);
      const pushedDays = late === null || !ext ? 0 : Math.min(ext.days, late);
      const ownDelayDays = late === null ? null : late - pushedDays;
      const unexplainedDays = late === null || ownDelayDays === null ? null : (FA_COVERS === 'own' ? ownDelayDays : late) - faTotal;

      let change: PhaseChange | null = null;
      if (prev) {
        const p = prevPhase(prev, row.task.uid);
        const prevFaIds = new Set((p?.fa ?? []).map((f) => f.id));
        const curFaIds = new Set(fa.flatMap((g) => g.ids));
        const prevCa = new Map((p?.ca ?? []).map((c) => [c.id, c]));
        change = {
          prevDelayDays: p?.delayDays ?? null,
          delta: p?.delayDays != null && row.delayDays != null ? row.delayDays - p.delayDays : null,
          newFa: fa.filter((g) => g.ids.some((id) => !prevFaIds.has(id))),
          removedFa: (p?.fa ?? [])
            .filter((f) => !curFaIds.has(f.id))
            .map((f) => ({ id: f.id, description: f.description, days: f.days })),
          newCa: ca.filter((c) => !prevCa.has(c.id)),
          completedCa: ca.filter((c) => c.status === 'done' && prevCa.has(c.id) && prevCa.get(c.id)!.status !== 'done'),
        };
      }
      return { row, fa, faTotal, pushedDays, pushedBy: pushedDays > 0 ? ext?.by ?? null : null, ownDelayDays, unexplainedDays, ca, change };
    });

  // 專案彙總
  const leaves = rows.filter((r) => r.isLeaf);
  const totalDur = leaves.reduce((s, r) => s + Math.max(r.task.durationDays, 0), 0);
  const progress = rollupPercent(
    totalDur,
    leaves.reduce((s, r) => s + Math.max(r.task.durationDays, 0) * (r.done ? 100 : r.task.percent), 0),
    leaves.length,
    leaves.reduce((s, r) => s + (r.done ? 100 : r.task.percent), 0),
    leaves.every((r) => r.done),
  );
  const top = rows.filter((r) => r.depth === 1);
  const baselineFinish = maxDate(...top.map((r) => r.baseline?.finish));
  const forecastFinish = maxDate(...top.map((r) => r.current.finish));
  const delayDays = baselineFinish && forecastFinish ? diffDays(baselineFinish, forecastFinish) : null;

  const allFa = phases.flatMap((p) => p.fa).sort((a, b) => b.days - a.days);
  const maxDelayLeaf = leaves
    .filter((r) => (r.delayDays ?? 0) > 0)
    .sort((a, b) => (b.delayDays ?? 0) - (a.delayDays ?? 0))[0];

  const latePhase = phases
    .filter((p) => (p.row.delayDays ?? 0) > 0)
    .sort((a, b) => (b.row.delayDays ?? 0) - (a.row.delayDays ?? 0))[0];

  const summary: ProjectSummary = {
    hasBaseline: !!ds.baseline,
    hasSchedule: rows.length > 0,
    progress,
    baselineFinish,
    forecastFinish,
    delayDays,
    mainReason: allFa[0] ? { category: allFa[0].category, description: allFa[0].description, days: allFa[0].days } : null,
    maxDelayTask: maxDelayLeaf ? { name: maxDelayLeaf.task.name, delayDays: maxDelayLeaf.delayDays! } : null,
    latePhase: latePhase ? { name: latePhase.row.task.name, delayDays: latePhase.row.delayDays! } : null,
    needsUpdateCount: rows.filter((r) => r.needsUpdate).length,
    openCaCount: ds.correctiveActions.filter((c) => c.status === 'open' || c.status === 'in_progress').length,
    lastReviewDate: lastReview?.reviewDate ?? null,
    forecastMovedDays:
      prev?.project.forecastFinish && forecastFinish ? diffDays(prev.project.forecastFinish, forecastFinish) : null,
  };

  return {
    reschedule: { status: resched.status, message: resched.message },
    rows,
    phases,
    summary,
    lastReview,
  };
}

/**
 * 被前置推遲的天數（同排程引擎 compare.ts 的定義）：
 * 前置任務（含上層摘要的前置）完成日延誤的最大天數，但不超過本任務開始日延後的天數。
 * 階段：只看「階段外面」的前置，取階段內各任務的最大值（例如備料晚 22 天 → 安裝階段被推遲 22 天）。
 */
function pushAnalysis(rows: TaskRow[], links: { predId: string; succId: string }[]) {
  const byUid = new Map(rows.map((r) => [r.task.uid, r]));
  const byId = new Map(rows.map((r) => [r.task.id, r]));
  const predsOf = new Map<string, string[]>();
  for (const l of links) {
    if (!predsOf.has(l.succId)) predsOf.set(l.succId, []);
    predsOf.get(l.succId)!.push(l.predId);
  }
  const effectivePreds = (t: SchedTask): string[] => {
    const out: string[] = [];
    for (let cur: SchedTask | undefined = t, guard = 0; cur && guard < 50; cur = cur.parentUid ? byUid.get(cur.parentUid)?.task : undefined, guard++) {
      out.push(...(predsOf.get(cur.uid) ?? []));
    }
    return out;
  };
  const phase = new Map<string, { days: number; by: string | null }>();
  for (const r of rows) {
    if (!r.isLeaf || !r.baseline?.start || !r.current.start) continue;
    const startDelay = diffDays(r.baseline.start, r.current.start);
    if (startDelay <= 0) continue;
    let all = 0;
    let ext = 0;
    let extBy: TaskRow | null = null;
    for (const pu of effectivePreds(r.task)) {
      const p = byUid.get(pu);
      const d = p?.delayDays ?? 0;
      if (!p || d <= 0) continue;
      all = Math.max(all, d);
      if (p.phaseId !== r.phaseId && d > ext) {
        ext = d;
        extBy = p;
      }
    }
    r.pushedDays = Math.max(0, Math.min(startDelay, all, r.delayDays ?? 0)); // 不超過自己的延誤天數
    const e = Math.min(startDelay, ext);
    if (r.phaseId && e > 0 && e > (phase.get(r.phaseId)?.days ?? 0)) {
      const byPhase = extBy?.phaseId ? byId.get(extBy.phaseId)?.task.name ?? null : null;
      phase.set(r.phaseId, { days: e, by: byPhase });
    }
  }
  return { phase };
}

/** 甘特圖灰條（比較基準）的日期 */
export function compareRangeFor(row: TaskRow, base: CompareBase, lastReview: ReviewRecord | null): DateRange | null {
  if (base === 'baseline') return row.baseline;
  const t = lastReview?.snapshot.tasks.find((x) => x.uid === row.task.uid);
  return t ? { start: t.start, finish: t.finish } : null;
}

/** 「存成本次檢討」的快照內容（伺服器端會用資料庫最新資料重算一次，不採信前端） */
export function buildReviewSnapshot(ds: ProjectScheduleDataset, today: DateStr, view = computeProjectReview(ds, today)): ReviewSnapshot {
  return {
    schemaVersion: 1,
    reviewDate: today,
    baselineVersionId: ds.baseline?.id ?? null,
    project: {
      progress: view.summary.progress,
      baselineFinish: view.summary.baselineFinish,
      forecastFinish: view.summary.forecastFinish,
      delayDays: view.summary.delayDays,
    },
    phases: view.phases.map((p) => ({
      uid: p.row.task.uid,
      name: p.row.task.name,
      baselineFinish: p.row.baseline?.finish ?? null,
      currentFinish: p.row.current.finish,
      delayDays: p.row.delayDays,
      pushedDays: p.pushedDays,
      fa: p.fa.flatMap((g) =>
        g.reasons.map((r) => ({
          id: r.id,
          category: r.category,
          description: r.description,
          days: r.days,
          taskName: taskNameOf(view.rows, r.taskId),
        })),
      ),
      ca: p.ca.map((c) => ({ id: c.id, description: c.description, owner: c.owner, dueDate: c.linkedDue === undefined ? c.dueDate : c.linkedDue, status: c.status })),
    })),
    tasks: view.rows.map((r) => ({ uid: r.task.uid, start: r.current.start, finish: r.current.finish, done: r.done })),
  };
}

function taskNameOf(rows: TaskRow[], id: string): string {
  return rows.find((r) => r.task.id === id)?.task.name ?? '';
}

/** 實際進度畫面「本週該更新」：未完成，且已開始或 7 天內要開始／要完成，或需要更新 */
export function needsAttentionThisWeek(row: TaskRow, today: DateStr): boolean {
  if (!row.isLeaf || row.done) return false;
  if (row.needsUpdate) return true;
  const soon = (d: DateStr | null) => !!d && diffDays(today, d) <= 7;
  return !!row.task.actualStart || soon(row.current.start) || soon(row.current.finish);
}

/** 文字化的延遲天數 */
export function delayLabel(days: number | null): string {
  if (days === null) return '—';
  if (days > 0) return `延誤 +${days} 天`;
  if (days < 0) return `提前 ${-days} 天`;
  return '準時';
}

export function signed(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? `${n}` : '±0';
}
