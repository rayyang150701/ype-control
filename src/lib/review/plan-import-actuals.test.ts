import { describe, expect, it } from 'vitest';
import { countPlanActuals, planFromImportFile, stripPlanActuals } from './plan';
import { calendarFromHolidays, planToImportFile, runPlan } from './plan-engine';
import type { ScheduleImportFile } from './types';
import { parsePlanDoc } from './validate';

const NO_HOLIDAY = calendarFromHolidays([]);

// 虛構範例：一個階段、兩個子任務，其中一個已完成、一個進行中
const FILE: ScheduleImportFile = {
  format: 'ype-schedule',
  version: 1,
  tasks: [
    { id: '1', parentId: null, wbs: '1', name: '設計階段', outlineLevel: 1, isSummary: true, durationDays: 8, start: '2026-01-05', finish: '2026-01-14', actualStart: '2026-01-05', actualFinish: null, percent: 50, owner: null },
    { id: '2', parentId: '1', wbs: '1.1', name: '需求訪談', outlineLevel: 2, isSummary: false, durationDays: 3, start: '2026-01-05', finish: '2026-01-07', actualStart: '2026-01-05', actualFinish: '2026-01-08', percent: 100, owner: null },
    { id: '3', parentId: '1', wbs: '1.2', name: '規格書', outlineLevel: 2, isSummary: false, durationDays: 5, start: '2026-01-08', finish: '2026-01-14', actualStart: '2026-01-09', actualFinish: null, percent: 40, owner: null },
    { id: '4', parentId: null, wbs: '2', name: '驗收', outlineLevel: 1, isSummary: false, durationDays: 2, start: '2026-01-15', finish: '2026-01-16', actualStart: null, actualFinish: null, percent: 0, owner: null },
  ],
  links: [
    { predId: '2', succId: '3', type: 'FS', lagDays: 0 },
    { predId: '3', succId: '4', type: 'FS', lagDays: 0 },
  ],
};

describe('匯入 XML 建立計畫：帶入實際進度', () => {
  it('withActuals 時只保留一般任務的實際進度（摘要任務不帶）', () => {
    const doc = planFromImportFile(FILE, '2026-01-05', '匯入', { withActuals: true });
    expect(countPlanActuals(doc)).toBe(2);
    const byKey = new Map(doc.tasks.map((t) => [t.key, t]));
    expect(byKey.get('1')!.actual).toBeUndefined();
    expect(byKey.get('2')!.actual).toEqual({ start: '2026-01-05', finish: '2026-01-08', percent: 100 });
    expect(byKey.get('3')!.actual).toEqual({ start: '2026-01-09', finish: null, percent: 40 });
    expect(byKey.get('4')!.actual).toBeUndefined();
    expect(parsePlanDoc(doc).ok).toBe(true);
  });

  it('沒有 withActuals（例如「從目前排程建立」）不帶實際進度', () => {
    expect(countPlanActuals(planFromImportFile(FILE, '2026-01-05', '目前排程'))).toBe(0);
  });

  it('鎖定（includeActuals）時寫入實際進度；另存新版本不寫', () => {
    const doc = planFromImportFile(FILE, '2026-01-05', '匯入', { withActuals: true });
    const run = runPlan(doc, NO_HOLIDAY);
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    const locked = planToImportFile(doc, run, 'baseline', undefined, { includeActuals: true });
    const t2 = locked.tasks.find((t) => t.id === '2')!;
    expect(t2).toMatchObject({ actualStart: '2026-01-05', actualFinish: '2026-01-08', percent: 100 });
    const t1 = locked.tasks.find((t) => t.id === '1')!;
    expect(t1).toMatchObject({ actualStart: null, actualFinish: null, percent: 0 });

    const version = planToImportFile(doc, run, 'current');
    expect(version.tasks.every((t) => t.actualStart === null && t.actualFinish === null && t.percent === 0)).toBe(true);
  });

  it('鎖定後保存的計畫移除實際進度', () => {
    const doc = planFromImportFile(FILE, '2026-01-05', '匯入', { withActuals: true });
    const saved = stripPlanActuals(doc);
    expect(countPlanActuals(saved)).toBe(0);
    expect(saved.tasks.length).toBe(doc.tasks.length);
    expect(parsePlanDoc(saved).ok).toBe(true);
  });
});
