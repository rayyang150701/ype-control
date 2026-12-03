/**
 * 關鍵路徑（決定專案完工日的任務鏈）與 AI 分析用的精簡資料。純函式，伺服器與瀏覽器共用。
 *
 * 關鍵路徑：從完成日＝專案預估完工日的底層任務往回找，若它被前置推遲（或依相依順延），
 * 就沿著「完成日最晚的前置」往前，直到不再被推遲為止。順序由前到後。
 */
import { currentLinks, type ProjectReviewView, type TaskRow } from './calc';
import { maxDate } from './dates';
import type { ProjectScheduleDataset } from './types';

export interface CriticalItem {
  wbs: string;
  name: string;
  phase: string;
  start: string | null;
  finish: string | null;
  baselineFinish: string | null;
  delayDays: number | null;
  pushedDays: number;
  ownDelayDays: number;
  done: boolean;
  percent: number;
  fa: { category: string; description: string; days: number }[];
}

const ownDelay = (r: TaskRow) => (r.delayDays !== null ? Math.max(0, r.delayDays - r.pushedDays) : 0);

export function criticalChain(view: ProjectReviewView, ds: ProjectScheduleDataset): CriticalItem[] {
  const leaves = view.rows.filter((r) => r.isLeaf);
  const finish = view.summary.forecastFinish;
  if (!finish || !leaves.length) return [];
  const byUid = new Map(leaves.map((r) => [r.task.uid, r]));
  const links = currentLinks(ds);
  const phaseName = (r: TaskRow) => view.rows.find((x) => x.task.id === r.phaseId)?.task.name ?? '';

  // 以完成最晚的那一個為終點（同一天多個時取延誤最多的）
  let cur: TaskRow | undefined = leaves
    .filter((r) => r.current.finish === finish)
    .sort((a, b) => (b.delayDays ?? 0) - (a.delayDays ?? 0))[0];
  const chain: TaskRow[] = [];
  const seen = new Set<string>();
  while (cur && !seen.has(cur.task.uid)) {
    seen.add(cur.task.uid);
    chain.push(cur);
    if (cur.pushedDays <= 0 && !cur.autoShifted) break;
    const preds = links
      .filter((l) => l.succId === cur!.task.uid)
      .map((l) => byUid.get(l.predId))
      .filter((p): p is TaskRow => !!p && !!p.current.finish);
    if (!preds.length) break;
    const latest = maxDate(...preds.map((p) => p.current.finish));
    cur = preds.filter((p) => p.current.finish === latest).sort((a, b) => (b.delayDays ?? 0) - (a.delayDays ?? 0))[0];
  }
  chain.reverse();

  return chain.map((r) => ({
    wbs: r.task.wbs,
    name: r.task.name,
    phase: phaseName(r),
    start: r.current.start,
    finish: r.current.finish,
    baselineFinish: r.baseline?.finish ?? null,
    delayDays: r.delayDays,
    pushedDays: r.pushedDays,
    ownDelayDays: ownDelay(r),
    done: r.done,
    percent: r.progress,
    fa: ds.delayReasons
      .filter((x) => x.taskId === r.task.id)
      .map((x) => ({ category: x.category, description: x.description, days: x.days })),
  }));
}

/** 給 AI 的精簡資料（不含人員帳號等不必要的欄位） */
export function buildReviewAiContext(view: ProjectReviewView, ds: ProjectScheduleDataset, today: string) {
  const s = view.summary;
  const leaves = view.rows.filter((r) => r.isLeaf);
  return {
    today,
    project: ds.project.name,
    progress: s.progress,
    baselineFinish: s.baselineFinish,
    forecastFinish: s.forecastFinish,
    delayDays: s.delayDays,
    phases: view.phases.map((p) => ({
      wbs: p.row.task.wbs,
      name: p.row.task.name,
      progress: p.row.progress,
      baselineFinish: p.row.baseline?.finish ?? null,
      forecastFinish: p.row.current.finish,
      delayDays: p.row.delayDays,
      pushedDays: p.pushedDays,
      pushedBy: p.pushedBy,
      ownDelayDays: p.ownDelayDays,
      unexplainedDays: p.unexplainedDays,
      fa: p.fa.map((g) => ({ category: g.category, description: g.description, days: g.days, tasks: g.taskNames, parallel: !!g.parallel })),
      openCa: p.ca.filter((c) => c.status === 'open' || c.status === 'in_progress').map((c) => c.description),
    })),
    criticalPath: criticalChain(view, ds),
    topOwnDelays: leaves
      .filter((r) => ownDelay(r) > 0)
      .sort((a, b) => ownDelay(b) - ownDelay(a))
      .slice(0, 8)
      .map((r) => ({ wbs: r.task.wbs, name: r.task.name, ownDelayDays: ownDelay(r), pushedDays: r.pushedDays, finish: r.current.finish, done: r.done })),
    needsUpdate: leaves.filter((r) => r.needsUpdate).map((r) => `${r.task.wbs} ${r.task.name}`),
  };
}
