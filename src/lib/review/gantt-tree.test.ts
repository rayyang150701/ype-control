import { describe, expect, it } from 'vitest';
import { filterVisibleGanttRows, getCollapsibleUids, getCollapsibleUidsFromDepth, getDescendantCounts } from './gantt-tree';

const row = (uid: string, parentUid: string | null, isLeaf: boolean, depth = 1) => ({
  depth,
  task: { uid, parentUid },
  isLeaf,
});

const SAMPLE_ROWS = [
  row('p1', null, true, 1), // 階段 1（無子任務）
  row('p2', null, false, 1), // 階段 2
  row('t2-1', 'p2', true, 2),
  row('t2-2', 'p2', true, 2),
  row('p3', null, false, 1), // 階段 3（含三層子項目）
  row('t3-1', 'p3', false, 2),
  row('t3-1-1', 't3-1', true, 3),
  row('t3-1-2', 't3-1', true, 3),
  row('t3-2', 'p3', true, 2),
];

describe('gantt-tree', () => {
  it('找出所有可收合（非葉節點）的 uid', () => {
    expect(getCollapsibleUids(SAMPLE_ROWS)).toEqual(['p2', 'p3', 't3-1']);
  });

  it('正確計算每個父節點的子孫數量', () => {
    const counts = getDescendantCounts(SAMPLE_ROWS);
    expect(counts.get('p1')).toBeUndefined();
    expect(counts.get('p2')).toBe(2);
    expect(counts.get('p3')).toBe(4);
    expect(counts.get('t3-1')).toBe(2);
  });

  it('預設空集合時全部展開顯示', () => {
    const visible = filterVisibleGanttRows(SAMPLE_ROWS, new Set());
    expect(visible.map((r) => r.task.uid)).toEqual(SAMPLE_ROWS.map((r) => r.task.uid));
  });

  it('縮起單一階段時只隱藏該階段子任務，其餘階段仍展開', () => {
    const visible = filterVisibleGanttRows(SAMPLE_ROWS, new Set(['p2']));
    expect(visible.map((r) => r.task.uid)).toEqual(['p1', 'p2', 'p3', 't3-1', 't3-1-1', 't3-1-2', 't3-2']);
  });

  it('縮起上層階段時會連同孫任務一起隱藏', () => {
    const visible = filterVisibleGanttRows(SAMPLE_ROWS, new Set(['p3']));
    expect(visible.map((r) => r.task.uid)).toEqual(['p1', 'p2', 't2-1', 't2-2', 'p3']);
  });

  it('全部縮起時只保留最上層階段列', () => {
    const allCollapsed = new Set(getCollapsibleUids(SAMPLE_ROWS));
    const visible = filterVisibleGanttRows(SAMPLE_ROWS, allCollapsed);
    expect(visible.map((r) => r.task.uid)).toEqual(['p1', 'p2', 'p3']);
  });

  it('縮至第二階時保留第 1 與第 2 階，只收合第 3 階以下子任務', () => {
    const level2Collapse = new Set(getCollapsibleUidsFromDepth(SAMPLE_ROWS, 2));
    expect([...level2Collapse]).toEqual(['t3-1']);
    const visible = filterVisibleGanttRows(SAMPLE_ROWS, level2Collapse);
    expect(visible.map((r) => r.task.uid)).toEqual(['p1', 'p2', 't2-1', 't2-2', 'p3', 't3-1', 't3-2']);
  });

  it('遇到異常循環 parentUid 不會陷入無窮迴圈', () => {
    const cyclic = [row('a', 'b', false), row('b', 'a', false)];
    expect(() => getDescendantCounts(cyclic)).not.toThrow();
    expect(() => filterVisibleGanttRows(cyclic, new Set(['a']))).not.toThrow();
  });
});
