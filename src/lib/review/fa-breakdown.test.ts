import { describe, expect, it } from 'vitest';
import {
  calcEndDateFromDays,
  calcRangeDays,
  calcStartDateFromDays,
  computeFaCategoryBreakdown,
  formatFaDescriptionWithRange,
  latestRangeEndDate,
  parseFaDateRange,
  sortFaByStartDate,
  suggestNextStartDate,
} from './fa-breakdown';

describe('F/A 分段日期計算與責任拆分', () => {
  it('可正確計算日期區間天數並串接多段總合', () => {
    // 2025-10-21 → 2026-12-28 總延誤 433 天，分成三段
    const d1 = calcRangeDays('2025-10-21', '2026-02-06');
    const d2 = calcRangeDays('2026-02-06', '2026-07-14');
    const d3 = calcRangeDays('2026-07-14', '2026-12-28');
    expect(d1).toBe(108);
    expect(d2).toBe(158);
    expect(d3).toBe(167);
    expect((d1 ?? 0) + (d2 ?? 0) + (d3 ?? 0)).toBe(433);
    // 起始＋天數 → 推算結束日；結束＋天數 → 反推起始日
    expect(calcEndDateFromDays('2026-11-30', 121)).toBe('2027-03-31');
    expect(calcStartDateFromDays('2027-03-31', 121)).toBe('2026-11-30');
    expect(calcEndDateFromDays('2026-11-30', -5)).toBeNull();
  });

  it('區間前綴可無損格式化與回讀解析', () => {
    const desc = formatFaDescriptionWithRange('意外撞擊停工', '2025-10-21', '2026-02-06');
    expect(desc).toBe('[2025/10/21~2026/02/06] 意外撞擊停工');
    expect(parseFaDateRange(desc)).toEqual({
      start: '2025-10-21',
      end: '2026-02-06',
      text: '意外撞擊停工',
    });
    expect(parseFaDateRange('沒有日期的舊紀錄')).toEqual({
      start: null,
      end: null,
      text: '沒有日期的舊紀錄',
    });
  });

  it('新增下一段會優先接續前一段結束日，否則帶入原定完成日', () => {
    expect(suggestNextStartDate([], '2025-10-21', '2025-10-07')).toBe('2025-10-21');
    const existing = [
      { description: '[2025/10/21~2026/02/06] 第一段事件' },
      { description: '[2026/02/06~2026/07/14] 第二段事件' },
    ];
    expect(latestRangeEndDate(existing)).toBe('2026-07-14');
    expect(suggestNextStartDate(existing, '2025-10-21', '2025-10-07')).toBe('2026-07-14');
  });

  it('責任分類彙總正確計算已分配、剩餘與超額天數', () => {
    const res = computeFaCategoryBreakdown(
      [
        { category: '客戶端', days: 108 },
        { category: '客戶端', days: 158 },
        { category: '廠商/供應商', days: 100 },
      ],
      433,
    );
    expect(res.allocatedDays).toBe(366);
    expect(res.remainingDays).toBe(67);
    expect(res.overDays).toBe(0);
    expect(res.slices[0]).toEqual({ category: '客戶端', days: 266, pct: 61 });
    expect(res.slices[1]).toEqual({ category: '廠商/供應商', days: 100, pct: 23 });
  });

  it('可依起始日期由早到晚排序，無日期者排後並保留 fallback 順序', () => {
    const input = [
      { description: '[2026/02/06~2026/07/04] 第二段', days: 148 },
      { description: '無日期舊紀錄', days: 50 },
      { description: '[2026/09/05~2026/12/28] 第四段', days: 114 },
      { description: '[2025/10/21~2026/02/02] 第一段', days: 104 },
      { description: '[2026/07/04~2026/09/05] 第三段', days: 63 },
    ];
    const sorted = sortFaByStartDate(input, (a, b) => b.days - a.days);
    expect(sorted.map((x) => x.days)).toEqual([104, 148, 63, 114, 50]);
  });
});
