import { describe, expect, it } from 'vitest';
import { calendarFromHolidays } from './plan-engine';
import { rescheduleCurrent } from './reschedule';
import type { SchedTask } from './types';

const CAL = calendarFromHolidays([{ date: '2027-01-01', name: '元旦', category: '國定假日' } as any]);

function task(p: Partial<SchedTask> & Pick<SchedTask, 'uid' | 'name'>, sort: number): SchedTask {
  return {
    id: `row-${p.uid}`, parentUid: null, sort, wbs: '', outlineLevel: 1, isSummary: false, durationDays: 3,
    start: null, finish: null, actualStart: null, actualFinish: null, forecastFinish: null, percent: 0, owner: '',
    updatedAt: null, updatedBy: null, ...p,
  };
}

// 虛構：馬達整改（預計 12/31 完成）→ PLC 調校（3 天）。PLC 存的原定日期是發布時連同實際進度推算的 11/26～11/30。
const tasks = [
  task({ uid: 'm', name: '馬達整改', durationDays: 61, start: '2026-07-15', finish: '2026-10-12', forecastFinish: '2026-12-31' }, 0),
  task({ uid: 'plc', name: 'PLC 調校', start: '2026-11-26', finish: '2026-11-30' }, 1),
];
const links = [{ predId: 'm', succId: 'plc', type: 'FS' as const, lagDays: 0 }];

describe('自動順延：系統計畫排程的專案直接採用引擎日期', () => {
  it('前置預計 12/31 完成 → PLC 從 1/4 開始（跳過元旦）、1/6 完成', () => {
    const r = rescheduleCurrent(tasks, links, CAL, '2026-12-03', { engineDates: true });
    expect(r.moved.get('plc')).toEqual({ start: '2027-01-04', finish: '2027-01-06' });
  });
});
