import type { TaskRow } from './calc';

type TreeRowLike = Pick<TaskRow, 'isLeaf'> & {
  depth?: number;
  task: Pick<TaskRow['task'], 'uid' | 'parentUid'>;
};

/** 列出所有有子任務、可收合的列 uid */
export function getCollapsibleUids(rows: readonly TreeRowLike[]): string[] {
  return rows.filter((r) => !r.isLeaf).map((r) => r.task.uid);
}

/** 列出層級 >= minDepth 且有子任務的列 uid（例：minDepth=2 時，收合後保留第 1、2 階 1.1／1.2／1.3…） */
export function getCollapsibleUidsFromDepth(rows: readonly TreeRowLike[], minDepth: number): string[] {
  return rows.filter((r) => !r.isLeaf && (r.depth ?? 1) >= minDepth).map((r) => r.task.uid);
}

/** 計算每個父任務底下共有幾個子孫任務（用於收合時提示隱藏數量） */
export function getDescendantCounts(rows: readonly TreeRowLike[]): Map<string, number> {
  const byUid = new Map(rows.map((r) => [r.task.uid, r]));
  const counts = new Map<string, number>();
  for (const r of rows) {
    let p = r.task.parentUid;
    const seen = new Set<string>([r.task.uid]);
    while (p && byUid.has(p) && !seen.has(p)) {
      seen.add(p);
      counts.set(p, (counts.get(p) ?? 0) + 1);
      p = byUid.get(p)!.task.parentUid;
    }
  }
  return counts;
}

/** 依已收合的 uid 集合過濾出目前應顯示的甘特圖列（任何祖先被收合即隱藏） */
export function filterVisibleGanttRows<T extends TreeRowLike>(
  rows: readonly T[],
  collapsedUids: ReadonlySet<string>,
): T[] {
  if (collapsedUids.size === 0) return rows.slice();
  const byUid = new Map(rows.map((r) => [r.task.uid, r]));
  return rows.filter((r) => {
    let p = r.task.parentUid;
    const seen = new Set<string>([r.task.uid]);
    while (p && byUid.has(p) && !seen.has(p)) {
      if (collapsedUids.has(p)) return false;
      seen.add(p);
      p = byUid.get(p)!.task.parentUid;
    }
    return true;
  });
}
