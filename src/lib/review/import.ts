/**
 * 匯入檔 → 系統任務的轉換（純函式，伺服器與展示模式共用）。
 *
 * 合併規則（重新匯入「目前排程」時）
 * - 用任務 id（uid）對齊；已存在的任務沿用原本的資料列 id，F/A、C/A 不會斷掉。
 * - 計畫欄位（名稱、WBS、層級、工期、開始、完成）一律用匯入檔的值。
 *   在「實際進度」頁手動改過的任務名稱也會被匯入檔的名稱覆蓋（重新匯入＝以匯入檔為準）。
 * - 實際開始／完成：系統裡已填的值優先，空白才用匯入檔的值。
 * - 完成%：負責人在系統改過就保留，否則用匯入檔的值。
 * - 預計完成日只在系統裡填，匯入不覆蓋。
 * - 匯入檔裡已經沒有的任務：回傳在 removed，由呼叫端決定封存。
 */
import type { ScheduleImportFile, SchedTask } from './types';

export interface ImportMergeResult {
  tasks: SchedTask[];
  removed: SchedTask[];
  added: number;
  updated: number;
}

export function mergeImportedTasks(
  file: ScheduleImportFile,
  existing: SchedTask[],
  newId: (uid: string) => string,
): ImportMergeResult {
  const byUid = new Map(existing.map((t) => [t.uid, t]));
  const seen = new Set<string>();
  let added = 0;
  let updated = 0;

  const tasks: SchedTask[] = file.tasks.map((it, idx) => {
    seen.add(it.id);
    const prev = byUid.get(it.id);
    if (prev) updated++;
    else added++;
    const actualStart = prev?.actualStart ?? it.actualStart ?? null;
    const actualFinish = prev?.actualFinish ?? it.actualFinish ?? null;
    // 完成%：負責人在系統改過（updatedBy 有值）就保留系統的值，否則用匯入值
    const percent = actualFinish ? 100 : prev?.updatedBy ? prev.percent : it.percent ?? 0;
    return {
      id: prev?.id ?? newId(it.id),
      uid: it.id,
      parentUid: it.parentId,
      sort: idx,
      wbs: it.wbs ?? '',
      name: it.name,
      outlineLevel: it.outlineLevel,
      isSummary: it.isSummary,
      durationDays: it.durationDays,
      start: it.start,
      finish: it.finish,
      actualStart,
      actualFinish,
      forecastFinish: actualFinish ? null : prev?.forecastFinish ?? null,
      percent,
      owner: it.owner ?? '',
      updatedAt: prev?.updatedAt ?? null,
      updatedBy: prev?.updatedBy ?? null,
    };
  });

  const removed = existing.filter((t) => !seen.has(t.uid));
  return { tasks, removed, added, updated };
}
