import { describe, expect, it } from 'vitest';
import type { Holiday } from '@/types/businessTrip';
import { findDayOff, findHoliday, findMakeupWorkday, isMakeupWorkday } from './calendar-helper';
import { calendarFromHolidays } from './review/plan-engine';

const HOLIDAYS: Holiday[] = [
  { id: 'a', name: '國慶日', date: '2026-10-09', category: '彈性放假' },
  { id: 'b', name: '國慶日補班', date: '2026-09-26', category: '補班' },
];

describe('補班日（上班）與放假日', () => {
  it('補班日不算放假，行事曆另外標補班', () => {
    expect(findHoliday('2026-09-26', HOLIDAYS)?.name).toBe('國慶日補班');
    expect(findDayOff('2026-09-26', HOLIDAYS)).toBeUndefined();
    expect(findMakeupWorkday('2026-09-26', HOLIDAYS)?.name).toBe('國慶日補班');
    expect(findDayOff('2026-10-09', HOLIDAYS)?.name).toBe('國慶日');
    expect(findMakeupWorkday('2026-10-09', HOLIDAYS)).toBeUndefined();
    expect(isMakeupWorkday({ category: ' 補班 ' })).toBe(true);
    expect(isMakeupWorkday({ category: '公司假' })).toBe(false);
  });

  it('計畫排程的工作日曆用同一個判斷', () => {
    const cal = calendarFromHolidays(HOLIDAYS);
    expect(cal.exceptions).toEqual([
      { from: '2026-10-09', to: '2026-10-09', working: false },
      { from: '2026-09-26', to: '2026-09-26', working: true },
    ]);
  });
});
