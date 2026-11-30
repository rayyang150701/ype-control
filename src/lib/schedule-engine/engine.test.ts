import { describe, expect, it } from 'vitest';
import {
  CycleError,
  ScheduleInputError,
  WorkCalendar,
  calendarDaysBetween,
  compareVersions,
  findCycle,
  fromDay,
  rollupPercent,
  schedule,
  toCompareTasks,
  toDay,
  type ScheduleInput,
  type TaskInput,
} from './index';

const cal = {
  workWeek: [1, 2, 3, 4, 5],
  exceptions: [
    { from: '2025-01-27', to: '2025-01-31', working: false }, // 春節
    { from: '2025-02-08', to: '2025-02-08', working: true }, // 週六補班
  ],
};

function task(id: number, duration: number, extra: Partial<TaskInput> = {}): TaskInput {
  return { id, name: `任務 ${id}`, outlineLevel: 1, parentId: null, mode: 'auto', duration, ...extra };
}

describe('calendar', () => {
  const c = new WorkCalendar(cal);
  it('週末、國定假日不上班，補班日上班', () => {
    expect(c.isWorkingDay(toDay('2025-01-25'))).toBe(false); // 週六
    expect(c.isWorkingDay(toDay('2025-01-29'))).toBe(false); // 春節
    expect(c.isWorkingDay(toDay('2025-02-08'))).toBe(true); // 補班
    expect(c.isWorkingDay(toDay('2025-02-03'))).toBe(true);
  });
  it('工作日加減會跳過假日、算入補班', () => {
    expect(fromDay(c.addWorkingDays(toDay('2025-01-24'), 1))).toBe('2025-02-03');
    expect(fromDay(c.addWorkingDays(toDay('2025-02-07'), 1))).toBe('2025-02-08');
    expect(fromDay(c.addWorkingDays(toDay('2025-02-03'), -1))).toBe('2025-01-24');
    expect(c.finishOf('2025-02-03', 5)).toBe('2025-02-07');
    expect(c.finishOf('2025-02-03', 6)).toBe('2025-02-08');
    expect(c.workingDaysBetween(toDay('2025-01-20'), toDay('2025-02-10'))).toBe(11);
  });
  it('日曆天差', () => {
    expect(calendarDaysBetween('2025-01-01', '2025-03-01')).toBe(59);
  });
});

describe('cpm', () => {
  const base = (tasks: TaskInput[], links: ScheduleInput['links'] = []): ScheduleInput => ({
    projectStart: '2025-01-20',
    calendar: cal,
    tasks,
    links,
  });

  it('FS＋延後、SS、FF', () => {
    const r = schedule(
      base(
        [task(1, 3), task(2, 2), task(3, 4), task(4, 6)],
        [
          { pred: 1, succ: 2, type: 'FS', lag: 2 },
          { pred: 1, succ: 3, type: 'SS', lag: 1 },
          { pred: 3, succ: 4, type: 'FF', lag: 0 },
        ],
      ),
    );
    expect([r.byId[1].start, r.byId[1].finish]).toEqual(['2025-01-20', '2025-01-22']);
    // 1/22 完成 → 延後 2 個工作日（1/23、1/24）→ 1/27–1/31 春節 → 2/3 開始
    expect([r.byId[2].start, r.byId[2].finish]).toEqual(['2025-02-03', '2025-02-04']);
    expect([r.byId[3].start, r.byId[3].finish]).toEqual(['2025-01-21', '2025-01-24']);
    // FF：與任務 3 同日完成，往前推 6 個工作日（受專案開始日限制）
    expect(r.byId[4].start).toBe('2025-01-20');
    // 1/20–1/24 只有 5 個工作日，第 6 天跳過春節到 2/3
    expect(r.byId[4].finish).toBe('2025-02-03');
  });

  it('摘要任務的前置條件套用到所有子任務', () => {
    const r = schedule(
      base(
        [task(1, 5), task(2, 0, { summary: true }), task(3, 2, { outlineLevel: 2, parentId: 2 }), task(4, 1, { outlineLevel: 2, parentId: 2 })],
        [{ pred: 1, succ: 2, type: 'FS', lag: 0 }],
      ),
    );
    expect(r.byId[3].start).toBe('2025-02-03');
    expect(r.byId[4].start).toBe('2025-02-03');
    expect([r.byId[2].start, r.byId[2].finish]).toEqual(['2025-02-03', '2025-02-04']);
  });

  it('SNET／FNET 限制、實際日期覆蓋、手動任務保留輸入', () => {
    const r = schedule(
      base([
        task(1, 2, { constraintType: 'SNET', constraintDate: '2025-02-05' }),
        task(2, 3, { constraintType: 'FNET', constraintDate: '2025-02-12' }),
        task(3, 3, { actualStart: '2025-01-21', actualFinish: '2025-01-24', percentComplete: 100 }),
        task(4, 3, { mode: 'manual', manualStart: '2025-03-03', manualFinish: '2025-03-05' }),
      ]),
    );
    expect([r.byId[1].start, r.byId[1].finish]).toEqual(['2025-02-05', '2025-02-06']);
    expect([r.byId[2].start, r.byId[2].finish]).toEqual(['2025-02-10', '2025-02-12']);
    expect([r.byId[3].start, r.byId[3].finish]).toEqual(['2025-01-21', '2025-01-24']);
    expect([r.byId[4].start, r.byId[4].finish]).toEqual(['2025-03-03', '2025-03-05']);
  });

  it('里程碑接在前置任務完成當天', () => {
    const r = schedule(base([task(1, 3), task(2, 0, { milestone: true }), task(3, 2)], [
      { pred: 1, succ: 2, type: 'FS', lag: 0 },
      { pred: 2, succ: 3, type: 'FS', lag: 0 },
    ]));
    expect(r.byId[2].start).toBe('2025-01-22');
    expect(r.byId[3].start).toBe('2025-01-23');
  });

  it('要徑：總浮時 ≤ 0 且未完成', () => {
    const r = schedule(
      base([task(1, 5), task(2, 2), task(3, 1)], [
        { pred: 1, succ: 3, type: 'FS', lag: 0 },
        { pred: 2, succ: 3, type: 'FS', lag: 0 },
      ]),
    );
    expect(r.byId[1].critical).toBe(true);
    expect(r.byId[2].critical).toBe(false);
    expect(r.byId[2].totalFloat).toBe(3);
    expect(r.byId[3].critical).toBe(true);
  });

  it('SF、提前（負延後）、MSO、SNLT（資料沒出現，只有單元測試）', () => {
    const r = schedule(
      base(
        [
          task(1, 5),
          task(2, 2),
          task(3, 3),
          task(4, 2, { constraintType: 'MSO', constraintDate: '2025-02-10' }),
          task(5, 2, { constraintType: 'SNLT', constraintDate: '2025-01-21' }),
        ],
        [
          { pred: 1, succ: 2, type: 'FS', lag: -2 },
          { pred: 1, succ: 3, type: 'SF', lag: 0 },
          { pred: 1, succ: 5, type: 'FS', lag: 0 },
        ],
      ),
    );
    // 1/20–1/24；提前 2 天 → 1/23 開始
    expect(r.byId[2].start).toBe('2025-01-23');
    // SF：任務 1 開始（1/20）時任務 3 才能完成 → 受專案開始限制，1/20 開始
    expect(r.byId[3].start).toBe('2025-01-20');
    expect(r.byId[4].start).toBe('2025-02-10');
    // SNLT 比相依早 → 限制優先，並提示
    expect(r.byId[5].start).toBe('2025-01-21');
    expect(r.warnings.some((w) => w.includes('任務 5'))).toBe(true);
  });

  it('循環相依會拒絕並指出任務', () => {
    const input = base([task(1, 1), task(2, 1), task(3, 1)], [
      { pred: 1, succ: 2, type: 'FS', lag: 0 },
      { pred: 2, succ: 3, type: 'FS', lag: 0 },
      { pred: 3, succ: 1, type: 'FS', lag: 0 },
    ]);
    expect(() => schedule(input)).toThrow(CycleError);
    const ids = findCycle(input)!;
    expect(new Set(ids)).toEqual(new Set([1, 2, 3]));
  });

  it('防呆：工期為負、實際完成早於實際開始', () => {
    expect(() => schedule(base([task(1, -1)]))).toThrow(ScheduleInputError);
    expect(() => schedule(base([task(1, 2, { actualStart: '2025-02-05', actualFinish: '2025-02-03' })]))).toThrow(
      ScheduleInputError,
    );
  });
});

describe('rollup', () => {
  it('工期加權、四捨五入，未全部完成最多 99', () => {
    // (10×50 + 20×100 + 3×0) / 33 = 75.75… → 76
    expect(rollupPercent([{ duration: 10, percent: 50 }, { duration: 20, percent: 100 }, { duration: 3, percent: 0 }])).toBe(76);
    // 有實際工期時用實際工期：147 天做了 21 天（顯示 14%）
    expect(rollupPercent([{ duration: 147, percent: 14, actualDuration: 21 }, { duration: 294, percent: 0 }])).toBe(5);
    // 99.9% → 99（還沒全部完成）
    expect(rollupPercent([{ duration: 999, percent: 100 }, { duration: 1, percent: 0 }])).toBe(99);
    expect(rollupPercent([{ duration: 0, percent: 100 }])).toBe(100);
    expect(rollupPercent([])).toBe(0);
  });
});

describe('compare', () => {
  it('完成日差以日曆天計，並拆出被前置推遲與自身延誤', () => {
    const r = compareVersions(
      {
        today: '2025-03-20',
        baseline: {
          projectFinish: '2025-03-07',
          tasks: [
            { id: 1, start: '2025-02-03', finish: '2025-02-14' },
            { id: 2, start: '2025-02-17', finish: '2025-03-07' },
            { id: 3, start: '2025-02-03', finish: '2025-02-05' },
          ],
        },
        current: {
          projectFinish: '2025-03-21',
          tasks: [
            { id: 1, start: '2025-02-03', finish: '2025-02-21', done: true, actualFinish: '2025-02-21' },
            { id: 2, start: '2025-02-24', finish: '2025-03-21' },
            { id: 3, start: '2025-02-03', finish: '2025-02-04', done: true, actualFinish: '2025-02-04' },
            { id: 4, start: '2025-03-01', finish: '2025-03-02' },
          ],
        },
      },
      { links: [{ pred: 1, succ: 2, type: 'FS', lag: 0 }] },
    );
    const by = Object.fromEntries(r.tasks.map((t) => [t.id, t]));
    expect(by[1]).toMatchObject({ status: 'late', finishVarianceDays: 7, pushedDays: 0, ownDelayDays: 7 });
    expect(by[2]).toMatchObject({ status: 'late', finishVarianceDays: 14, pushedDays: 7, ownDelayDays: 7 });
    expect(by[3]).toMatchObject({ status: 'early', finishVarianceDays: -1 });
    expect(by[4]).toMatchObject({ status: 'added', finishVarianceDays: null });
    expect(r.projectVarianceDays).toBe(14);
  });

  it('未完成、已過原定完成日、沒填預計 → 用今天並提示更新', () => {
    const r = compareVersions({
      today: '2025-03-20',
      baseline: { projectFinish: null, tasks: [{ id: 1, start: '2025-03-03', finish: '2025-03-10' }] },
      current: { projectFinish: null, tasks: [{ id: 1, start: '2025-03-03', finish: '2025-03-10' }] },
    });
    expect(r.tasks[0]).toMatchObject({ finishSource: 'today', finishVarianceDays: 10, needsUpdate: true });
  });

  it('toCompareTasks 可直接接引擎結果', () => {
    const input: ScheduleInput = { projectStart: '2025-02-03', calendar: cal, tasks: [task(1, 5)], links: [] };
    const r = schedule(input);
    const tasks = toCompareTasks(input, r, { 1: { forecastFinish: '2025-02-14' } });
    const cmp = compareVersions({
      today: '2025-02-05',
      baseline: { projectFinish: r.projectFinish, tasks },
      current: { projectFinish: null, tasks },
    });
    expect(cmp.tasks[0].finishVarianceDays).toBe(7);
  });
});
