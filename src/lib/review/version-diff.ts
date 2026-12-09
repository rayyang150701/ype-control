import { diffDays, maxDate } from './dates';
import type { DateStr, ScheduleImportTask, SchedVersion } from './types';

export interface VersionTaskDiff {
  uid: string;
  wbs: string;
  name: string;
  changes: string[];
}

export interface VersionHistoryEntry {
  version: SchedVersion;
  /** 1 = 第一版（開案版本），2, 3... = 另存新版本 */
  versionNo: number;
  label: string;
  taskCount: number;
  projectFinish: DateStr | null;
  /** 與上一版相比，專案完工日移動天數（日曆天）；v1 為 null */
  finishDeltaDays: number | null;
  addedTasks: { uid: string; wbs: string; name: string }[];
  removedTasks: { uid: string; wbs: string; name: string }[];
  changedTasks: VersionTaskDiff[];
  linkAddedCount: number;
  linkRemovedCount: number;
}

const shortDate = (d: DateStr | null) => (d ? d.slice(5).replace('-', '/') : '—');

function snapshotFinish(tasks: readonly ScheduleImportTask[]): DateStr | null {
  return maxDate(...tasks.map((t) => t.finish));
}

/**
 * 依時間舊到新整理版本歷程，並自動比對相鄰兩版改了什麼（新增／移除／工期與日期變動／完工日移動）。
 */
export function summarizeVersionHistory(versionsIn: readonly SchedVersion[]): VersionHistoryEntry[] {
  const sorted = versionsIn.slice().sort((a, b) => {
    if (a.isBaseline !== b.isBaseline) return a.isBaseline ? -1 : 1;
    return a.createdAt.localeCompare(b.createdAt);
  });

  const out: VersionHistoryEntry[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const v = sorted[i];
    const tasks = v.snapshot?.tasks ?? [];
    const links = v.snapshot?.links ?? [];
    const finish = snapshotFinish(tasks);
    const versionNo = i + 1;
    const label = v.isBaseline ? `v${versionNo} 開案版本` : `v${versionNo} 另存新版本`;

    if (i === 0) {
      out.push({
        version: v,
        versionNo,
        label,
        taskCount: tasks.length,
        projectFinish: finish,
        finishDeltaDays: null,
        addedTasks: [],
        removedTasks: [],
        changedTasks: [],
        linkAddedCount: 0,
        linkRemovedCount: 0,
      });
      continue;
    }

    const prev = sorted[i - 1];
    const prevTasks = prev.snapshot?.tasks ?? [];
    const prevLinks = prev.snapshot?.links ?? [];
    const prevFinish = snapshotFinish(prevTasks);
    const prevMap = new Map(prevTasks.map((t) => [t.id, t]));
    const curMap = new Map(tasks.map((t) => [t.id, t]));

    const addedTasks: { uid: string; wbs: string; name: string }[] = [];
    const removedTasks: { uid: string; wbs: string; name: string }[] = [];
    const changedTasks: VersionTaskDiff[] = [];

    for (const t of tasks) {
      const old = prevMap.get(t.id);
      if (!old) {
        addedTasks.push({ uid: t.id, wbs: t.wbs, name: t.name });
        continue;
      }
      const changes: string[] = [];
      if (old.name !== t.name) changes.push(`更名「${old.name}」→「${t.name}」`);
      if (!t.isSummary && Math.round(old.durationDays) !== Math.round(t.durationDays)) {
        changes.push(`工期 ${Math.round(old.durationDays)}d→${Math.round(t.durationDays)}d`);
      }
      if (!t.isSummary && old.finish !== t.finish) {
        changes.push(`完工 ${shortDate(old.finish)}→${shortDate(t.finish)}`);
      }
      if (changes.length > 0) {
        changedTasks.push({ uid: t.id, wbs: t.wbs, name: t.name, changes });
      }
    }

    for (const old of prevTasks) {
      if (!curMap.has(old.id)) {
        removedTasks.push({ uid: old.id, wbs: old.wbs, name: old.name });
      }
    }

    const linkKey = (l: { predId: string; succId: string; type: string; lagDays: number }) =>
      `${l.predId}->${l.succId}:${l.type}:${l.lagDays ?? 0}`;
    const prevLinkSet = new Set(prevLinks.map(linkKey));
    const curLinkSet = new Set(links.map(linkKey));
    let linkAddedCount = 0;
    let linkRemovedCount = 0;
    for (const k of curLinkSet) if (!prevLinkSet.has(k)) linkAddedCount += 1;
    for (const k of prevLinkSet) if (!curLinkSet.has(k)) linkRemovedCount += 1;

    out.push({
      version: v,
      versionNo,
      label,
      taskCount: tasks.length,
      projectFinish: finish,
      finishDeltaDays: prevFinish && finish ? diffDays(prevFinish, finish) : null,
      addedTasks,
      removedTasks,
      changedTasks,
      linkAddedCount,
      linkRemovedCount,
    });
  }

  return out;
}
