import { describe, expect, it } from 'vitest';
import { summarizeVersionHistory } from './version-diff';
import type { SchedVersion } from './types';

function mkVersion(overrides: Partial<SchedVersion> & { id: string; createdAt: string }): SchedVersion {
  return {
    name: '版本',
    isBaseline: false,
    reason: '',
    createdBy: 'Tester',
    snapshot: {
      format: 'ype-schedule',
      version: 1,
      tasks: [],
      links: [],
    },
    ...overrides,
  };
}

describe('version-diff', () => {
  it('正確編號開案版本與另存新版本，並列出新增／刪除／工期與完工日異動', () => {
    const v1 = mkVersion({
      id: 'v1',
      isBaseline: true,
      name: '開案版本',
      createdAt: '2026-12-01T00:00:00Z',
      snapshot: {
        format: 'ype-schedule',
        version: 1,
        tasks: [
          { id: 't1', parentId: null, wbs: '1', name: '備料', outlineLevel: 1, isSummary: false, durationDays: 10, start: '2026-12-01', finish: '2026-12-14', actualStart: null, actualFinish: null, percent: 0, owner: null },
          { id: 't2', parentId: null, wbs: '2', name: '舊任務', outlineLevel: 1, isSummary: false, durationDays: 3, start: '2026-12-15', finish: '2026-12-17', actualStart: null, actualFinish: null, percent: 0, owner: null },
        ],
        links: [{ predId: 't1', succId: 't2', type: 'FS', lagDays: 0 }],
      },
    });
    const v2 = mkVersion({
      id: 'v2',
      isBaseline: false,
      name: '計畫排程 2026-12-05',
      reason: '供應商延後交期並新增驗收',
      createdAt: '2026-12-05T00:00:00Z',
      snapshot: {
        format: 'ype-schedule',
        version: 1,
        tasks: [
          { id: 't1', parentId: null, wbs: '1', name: '備料', outlineLevel: 1, isSummary: false, durationDays: 15, start: '2026-12-01', finish: '2026-12-21', actualStart: null, actualFinish: null, percent: 0, owner: null },
          { id: 't3', parentId: null, wbs: '2', name: '現場驗收', outlineLevel: 1, isSummary: false, durationDays: 5, start: '2026-12-22', finish: '2026-12-28', actualStart: null, actualFinish: null, percent: 0, owner: null },
        ],
        links: [{ predId: 't1', succId: 't3', type: 'FS', lagDays: 0 }],
      },
    });

    const hist = summarizeVersionHistory([v2, v1]); // 故意倒序傳入
    expect(hist).toHaveLength(2);
    expect(hist[0].versionNo).toBe(1);
    expect(hist[0].label).toBe('v1 開案版本');
    expect(hist[0].finishDeltaDays).toBeNull();

    expect(hist[1].versionNo).toBe(2);
    expect(hist[1].label).toBe('v2 另存新版本');
    expect(hist[1].finishDeltaDays).toBe(11); // 12-17 -> 12-28
    expect(hist[1].addedTasks.map((t) => t.name)).toEqual(['現場驗收']);
    expect(hist[1].removedTasks.map((t) => t.name)).toEqual(['舊任務']);
    expect(hist[1].changedTasks[0].changes).toEqual(['工期 10d→15d', '完工 12/14→12/21']);
    expect(hist[1].linkAddedCount).toBe(1);
    expect(hist[1].linkRemovedCount).toBe(1);
  });
});
