import { describe, expect, it } from 'vitest';
import { buildDemoDatasets } from './__fixtures__/demo-data';
import { computeProjectReview } from './calc';
import type { DelayReason, ProjectScheduleDataset, SchedTask } from './types';

const TODAY = '2026-12-03';

function task(p: Partial<SchedTask> & Pick<SchedTask, 'uid' | 'name' | 'outlineLevel'>, sort: number): SchedTask {
  return {
    id: `row-${p.uid}`,
    parentUid: null,
    sort,
    wbs: '',
    isSummary: false,
    durationDays: 60,
    start: '2026-07-15',
    finish: '2026-10-12',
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

function reason(id: string, taskUid: string, days: number, description: string): DelayReason {
  return { id, taskId: `row-${taskUid}`, category: '客戶端', description, days, createdBy: null, createdAt: '2026-12-01T00:00:00Z' };
}

// 虛構：施工階段 → 天車改裝（摘要）→ 吊具請購（預計 2027/01/23，+103）與馬達整改（預計 2026/12/31，+80）並行
function dataset(reasons: DelayReason[]): ProjectScheduleDataset {
  const base = buildDemoDatasets()[0];
  const tasks: SchedTask[] = [
    task({ uid: 'P', name: '施工', outlineLevel: 1, isSummary: true }, 0),
    task({ uid: 'C', name: '天車改裝', outlineLevel: 2, parentUid: 'P', isSummary: true }, 1),
    task({ uid: 'C1', name: '吊具請購', outlineLevel: 3, parentUid: 'C', forecastFinish: '2027-01-23' }, 2),
    task({ uid: 'C2', name: '馬達整改', outlineLevel: 3, parentUid: 'C', forecastFinish: '2026-12-31' }, 3),
  ];
  const snapTask = (t: SchedTask) => ({
    id: t.uid, parentId: t.parentUid, wbs: '', name: t.name, outlineLevel: t.outlineLevel, isSummary: t.isSummary,
    durationDays: t.durationDays, start: t.start, finish: t.finish, actualStart: null, actualFinish: null, percent: 0, owner: null,
  });
  return {
    ...base,
    tasks,
    links: [],
    baseline: {
      ...(base.baseline ?? ({} as any)),
      id: 'v1',
      isBaseline: true,
      snapshot: { format: 'ype-schedule', version: 1, tasks: tasks.map(snapTask), links: [] },
    } as any,
    delayReasons: reasons,
    correctiveActions: [],
    reviews: [],
  };
}

describe('並行子項目的 F/A 只計入決定完工日的任務鏈', () => {
  it('階段延誤取最晚（+103），只計入吊具請購的 F/A', () => {
    const view = computeProjectReview(
      dataset([reason('r1', 'C1', 103, '吊具整改延後'), reason('r2', 'C2', 80, '馬達損壞')]),
      TODAY,
    );
    const phase = view.phases[0];
    expect(phase.row.delayDays).toBe(103);
    expect(phase.faTotal).toBe(103);
    expect(phase.unexplainedDays).toBe(0);
    const motor = phase.fa.find((g) => g.description === '馬達損壞')!;
    const hoist = phase.fa.find((g) => g.description === '吊具整改延後')!;
    expect(motor.parallel).toBe(true);
    expect(hoist.parallel).toBe(false);
  });

  it('只寫了並行任務的 F/A → 仍顯示決定完工日的那條還沒說明', () => {
    const phase = computeProjectReview(dataset([reason('r2', 'C2', 80, '馬達損壞')]), TODAY).phases[0];
    expect(phase.faTotal).toBe(0);
    expect(phase.unexplainedDays).toBe(103);
  });

  it('寫在階段本身的 F/A 一律計入', () => {
    const r = { ...reason('r3', 'P', 103, '整體延誤'), taskId: 'row-P' };
    const phase = computeProjectReview(dataset([r]), TODAY).phases[0];
    expect(phase.faTotal).toBe(103);
  });

  it('第一層只有一個專案總列時，以第二層為階段（F/A 分階段顯示）', () => {
    const view = computeProjectReview(dataset([reason('r1', 'C1', 103, '吊具整改延後')]), TODAY);
    expect(view.phases.map((p) => p.row.task.name)).toEqual(['天車改裝']);
    expect(view.phases[0].fa.map((g) => g.description)).toEqual(['吊具整改延後']);
  });
});
