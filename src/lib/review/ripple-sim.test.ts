import { describe, expect, it } from 'vitest';
import { runRippleSimulation } from './ripple-sim';
import type { ProjectScheduleDataset, SchedTask } from './types';

function mkTask(overrides: Partial<SchedTask> & { uid: string; name: string; wbs: string; outlineLevel: number; sort: number }): SchedTask {
  return {
    id: `id-${overrides.uid}`,
    parentUid: null,
    isSummary: false,
    durationDays: 5,
    start: '2026-12-01',
    finish: '2026-12-07',
    actualStart: null,
    actualFinish: null,
    forecastFinish: null,
    percent: 0,
    owner: '',
    ...overrides,
  };
}

function makeDataset(): ProjectScheduleDataset {
  const tasks: SchedTask[] = [
    mkTask({ uid: 'p1', wbs: '1', name: '備料階段', outlineLevel: 1, isSummary: true, sort: 1, durationDays: 0 }),
    mkTask({ uid: 't1', parentUid: 'p1', wbs: '1.1', name: '關鍵採購', outlineLevel: 2, sort: 2, durationDays: 5, start: '2026-12-01', finish: '2026-12-07', owner: 'PM-A' }),
    mkTask({ uid: 't2', parentUid: 'p1', wbs: '1.2', name: '非關鍵文件準備', outlineLevel: 2, sort: 3, durationDays: 2, start: '2026-12-01', finish: '2026-12-02', owner: 'PM-B' }),
    mkTask({ uid: 'p2', wbs: '2', name: '安裝階段', outlineLevel: 1, isSummary: true, sort: 4, durationDays: 0 }),
    mkTask({ uid: 't3', parentUid: 'p2', wbs: '2.1', name: '現場設備安裝', outlineLevel: 2, sort: 5, durationDays: 6, start: '2026-12-08', finish: '2026-12-15', owner: 'ENG-A' }),
    mkTask({ uid: 't4', parentUid: 'p2', wbs: '2.2', name: '系統驗收', outlineLevel: 2, sort: 6, durationDays: 4, start: '2026-12-16', finish: '2026-12-21', owner: 'PM-A' }),
  ];

  return {
    project: {
      id: 'proj-sim-1',
      caseNumber: 'T01',
      name: '測試模擬專案',
      clientName: '測試客戶',
      responsiblePm: 'PM-A',
    },
    baseline: null,
    tasks,
    links: [
      { predId: 't1', succId: 't3', type: 'FS', lagDays: 0 },
      { predId: 't3', succId: 't4', type: 'FS', lagDays: 0 },
    ],
    delayReasons: [],
    correctiveActions: [],
    reviews: [],
    calendar: { workWeek: [1, 2, 3, 4, 5], exceptions: [] },
  };
}

describe('ripple-sim', () => {
  it('無模擬延誤時所有任務為 unaffected 且完工日不變', () => {
    const res = runRippleSimulation(makeDataset(), '2026-12-01', {});
    expect(res.hasSchedule).toBe(true);
    expect(res.hasLinks).toBe(true);
    expect(res.hasActiveSimulation).toBe(false);
    expect(res.projectShiftCalendarDays).toBe(0);
    expect(res.affectedLeafCount).toBe(0);
    expect(res.waves).toHaveLength(0);
  });

  it('拉動關鍵任務延誤槓桿會產生多波連鎖順延、標記未受影響項目並產出緩解建議', () => {
    const res = runRippleSimulation(makeDataset(), '2026-12-01', { t1: 5 });
    expect(res.hasActiveSimulation).toBe(true);
    expect(res.projectShiftCalendarDays).toBeGreaterThanOrEqual(7); // 5 工作日跨週末＝7 日曆天
    expect(res.affectedLeafCount).toBe(3); // t1, t3, t4
    expect(res.downstreamAffectedCount).toBe(2); // t3, t4

    const byUid = new Map(res.rows.map((r) => [r.uid, r]));
    expect(byUid.get('t1')?.impactStatus).toBe('source');
    expect(byUid.get('t2')?.impactStatus).toBe('unaffected');
    expect(byUid.get('t3')?.impactStatus).toBe('critical_pushed');
    expect(byUid.get('t4')?.impactStatus).toBe('critical_pushed');

    // 骨牌因果鏈：波源 t1 → 第 1 波 t3 → 第 2 波 t4
    expect(res.waves.map((w) => w.nodes.map((n) => n.uid))).toEqual([['t1'], ['t3'], ['t4']]);

    // 智慧緩解建議應可實際追回天數
    expect(res.suggestions.length).toBeGreaterThan(0);
    const firstOp = res.suggestions[0];
    expect(firstOp.recoverableDays).toBeGreaterThan(0);

    // 套用緩解建議後，總延誤天數確實減少
    const mitigated = runRippleSimulation(makeDataset(), '2026-12-01', { t1: 5 }, [firstOp]);
    expect(mitigated.projectShiftCalendarDays).toBeLessThan(res.projectShiftCalendarDays);
  });

  it('拉動非關鍵任務小幅延誤被浮時吸收時，專案完工日不推遲', () => {
    const res = runRippleSimulation(makeDataset(), '2026-12-01', { t2: 2 });
    expect(res.hasActiveSimulation).toBe(true);
    expect(res.projectShiftCalendarDays).toBe(0);
    expect(res.affectedLeafCount).toBe(1);
    const byUid = new Map(res.rows.map((r) => [r.uid, r]));
    expect(byUid.get('t2')?.impactStatus).toBe('source');
    expect(byUid.get('t4')?.impactStatus).toBe('unaffected');
  });

  it('支援多任務延誤槓桿疊加', () => {
    const single = runRippleSimulation(makeDataset(), '2026-12-01', { t1: 3 });
    const stacked = runRippleSimulation(makeDataset(), '2026-12-01', { t1: 3, t3: 4 });
    expect(stacked.projectShiftCalendarDays).toBeGreaterThan(single.projectShiftCalendarDays);
    expect(stacked.totalSimulatedWorkdays).toBe(7);
  });

  it('歷史計畫版本模式（planOnly=true）不會把已過今天的原始計畫任務推到今天', () => {
    // 計畫為 2026-12-01 ~ 2026-12-21，但 today 設在半年後 2027-06-01
    const res = runRippleSimulation(makeDataset(), '2027-06-01', {}, [], { planOnly: true });
    expect(res.baseProjectFinish).toBe('2026-12-21');
    expect(res.simProjectFinish).toBe('2026-12-21');
    expect(res.projectShiftCalendarDays).toBe(0);

    // 在歷史計畫基準上拉動槓桿仍正常往後順延
    const pushed = runRippleSimulation(makeDataset(), '2027-06-01', { t1: 5 }, [], { planOnly: true });
    expect(pushed.baseProjectFinish).toBe('2026-12-21');
    expect(pushed.projectShiftCalendarDays).toBeGreaterThanOrEqual(7);
  });
});
