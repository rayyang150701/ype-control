import { describe, expect, it } from 'vitest';
import { buildDemoDatasets } from './__fixtures__/demo-data';
import { buildTaskRows, computeProjectReview, rollupPercent } from './calc';
import type { ProjectScheduleDataset, SchedTask } from './types';

const TODAY = '2026-06-01';

function task(p: Partial<SchedTask> & Pick<SchedTask, 'uid' | 'name' | 'outlineLevel'>, sort: number): SchedTask {
  return {
    id: `row-${p.uid}`,
    parentUid: null,
    sort,
    wbs: '',
    isSummary: false,
    durationDays: 0,
    start: '2026-01-05',
    finish: '2026-01-05',
    actualStart: null,
    actualFinish: null,
    forecastFinish: null,
    percent: 0,
    owner: '',
    updatedAt: null,
    updatedBy: null,
    ...p,
  };
}

// 虛構：階段「施工」底下有「安裝」(10天, 已完成) 與「天車改裝」摘要（拆成 2 個子項：馬達更換 4 天 50%、測試 6 天 0%）
function dataset(): ProjectScheduleDataset {
  const base = buildDemoDatasets()[0];
  const tasks: SchedTask[] = [
    task({ uid: 'P', name: '施工', outlineLevel: 1, isSummary: true }, 0),
    task({ uid: 'A', name: '安裝', outlineLevel: 2, parentUid: 'P', durationDays: 10, actualFinish: '2026-01-10', percent: 100 }, 1),
    task({ uid: 'C', name: '天車改裝', outlineLevel: 2, parentUid: 'P', isSummary: true }, 2),
    task({ uid: 'C1', name: '馬達更換', outlineLevel: 3, parentUid: 'C', durationDays: 4, percent: 50 }, 3),
    task({ uid: 'C2', name: '測試', outlineLevel: 3, parentUid: 'C', durationDays: 6, percent: 0 }, 4),
  ];
  return { ...base, tasks, baseline: null, links: [], delayReasons: [], correctiveActions: [], reviews: [] };
}

describe('完成% 依工期加權彙整（同 MS Project）', () => {
  it('底層用自己的完成%，已完成＝100', () => {
    const rows = buildTaskRows(dataset(), TODAY);
    const by = new Map(rows.map((r) => [r.task.uid, r]));
    expect(by.get('A')!.progress).toBe(100);
    expect(by.get('C1')!.progress).toBe(50);
    expect(by.get('C2')!.progress).toBe(0);
  });

  it('中間摘要與階段由子孫底層任務彙整', () => {
    const by = new Map(buildTaskRows(dataset(), TODAY).map((r) => [r.task.uid, r]));
    // 天車改裝：(4×50 + 6×0) / 10 = 20
    expect(by.get('C')!.progress).toBe(20);
    // 施工：(10×100 + 4×50 + 6×0) / 20 = 60
    expect(by.get('P')!.progress).toBe(60);
  });

  it('總專案完成度與第一層彙整一致', () => {
    const view = computeProjectReview(dataset(), TODAY);
    expect(view.summary.progress).toBe(60);
  });

  it('同 MS Project：四捨五入、未全部完成最多 99；工期都是 0 時取平均', () => {
    expect(rollupPercent(0, 0, 3, 250, false)).toBe(83);
    expect(rollupPercent(100, 7060, 2, 0, false)).toBe(71); // 70.6 → 71
    expect(rollupPercent(10, 999, 2, 0, false)).toBe(99); // 99.9 但未全部完成 → 99
    expect(rollupPercent(10, 1000, 2, 0, true)).toBe(100);
    expect(rollupPercent(0, 0, 0, 0, false)).toBe(0);
  });

  it('示範資料：每個階段的完成% 都在 0–100', () => {
    for (const ds of buildDemoDatasets()) {
      for (const r of computeProjectReview(ds, TODAY).rows) {
        expect(r.progress).toBeGreaterThanOrEqual(0);
        expect(r.progress).toBeLessThanOrEqual(100);
      }
    }
  });
});
