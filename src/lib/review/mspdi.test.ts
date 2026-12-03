import { describe, expect, it } from 'vitest';
import { isMspdiXml, mspdiToImportFile } from './mspdi';
import { parseScheduleImport } from './validate';

// 虛構範例（不含真實專案資料）：專案摘要列 + 1 個階段 + 3 個子任務，含 Baseline、相依、指派
const SAMPLE = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Project xmlns="http://schemas.microsoft.com/project">
  <Name>sample.xml</Name>
  <Title>範例專案 &amp; 測試</Title>
  <MinutesPerDay>480</MinutesPerDay>
  <Calendars><Calendar><UID>1</UID><Name>Standard</Name></Calendar></Calendars>
  <Tasks>
    <Task><UID>0</UID><Name>範例專案</Name><OutlineLevel>0</OutlineLevel><Summary>1</Summary></Task>
    <Task>
      <UID>1</UID><Name>設計階段</Name><WBS>1</WBS><OutlineLevel>1</OutlineLevel><Summary>1</Summary>
      <Start>2026-01-05T08:00:00</Start><Finish>2026-01-16T17:00:00</Finish><Duration>PT80H0M0S</Duration>
      <PercentComplete>50</PercentComplete>
    </Task>
    <Task>
      <UID>2</UID><Name>需求訪談</Name><WBS>1.1</WBS><OutlineLevel>2</OutlineLevel><Summary>0</Summary>
      <Start>2026-01-05T08:00:00</Start><Finish>2026-01-07T17:00:00</Finish><Duration>PT24H0M0S</Duration>
      <ActualStart>2026-01-05T08:00:00</ActualStart><ActualFinish>2026-01-07T17:00:00</ActualFinish>
      <PercentComplete>100</PercentComplete>
      <Baseline><Number>0</Number><Start>2025-12-01T08:00:00</Start><Finish>2025-12-03T17:00:00</Finish><Duration>PT24H0M0S</Duration></Baseline>
    </Task>
    <Task>
      <UID>3</UID><Name>規格書</Name><WBS>1.2</WBS><OutlineLevel>2</OutlineLevel><Summary>0</Summary>
      <Start>2026-01-08T08:00:00</Start><Finish>2026-01-14T17:00:00</Finish><Duration>PT40H0M0S</Duration>
      <PercentComplete>20</PercentComplete>
      <PredecessorLink><PredecessorUID>2</PredecessorUID><Type>1</Type><LinkLag>0</LinkLag><LagFormat>7</LagFormat></PredecessorLink>
    </Task>
    <Task>
      <UID>4</UID><Name>設計審查</Name><WBS>1.3</WBS><OutlineLevel>2</OutlineLevel><Summary>0</Summary>
      <Start>2026-01-16T08:00:00</Start><Finish>2026-01-16T08:00:00</Finish><Duration>PT0H0M0S</Duration>
      <PredecessorLink><PredecessorUID>3</PredecessorUID><Type>3</Type><LinkLag>9600</LinkLag><LagFormat>7</LagFormat></PredecessorLink>
      <PredecessorLink><PredecessorUID>0</PredecessorUID><Type>1</Type><LinkLag>0</LinkLag><LagFormat>7</LagFormat></PredecessorLink>
    </Task>
    <Task><UID>5</UID><IsNull>1</IsNull></Task>
  </Tasks>
  <Resources><Resource><UID>1</UID><Name>PM 甲</Name></Resource></Resources>
  <Assignments><Assignment><UID>1</UID><TaskUID>3</TaskUID><ResourceUID>1</ResourceUID></Assignment></Assignments>
</Project>`;

describe('mspdiToImportFile', () => {
  it('辨識 MS Project XML', () => {
    expect(isMspdiXml(SAMPLE)).toBe(true);
    expect(isMspdiXml('{"format":"ype-schedule"}')).toBe(false);
  });

  it('轉成可通過檢查的匯入檔', () => {
    const r = mspdiToImportFile(SAMPLE);
    expect(r.ok).toBe(true);
    const file = r.file!;
    expect(file.projectName).toBe('範例專案 & 測試');
    // 專案摘要列 (UID 0) 與空白列 (UID 5) 略過
    expect(file.tasks.map((t) => t.id)).toEqual(['1', '2', '3', '4']);

    const check = parseScheduleImport(JSON.stringify(file));
    expect(check.ok).toBe(true);
  });

  it('階層、工期、日期與完成度', () => {
    const { tasks } = mspdiToImportFile(SAMPLE).file!;
    const [phase, interview, spec, review] = tasks;
    expect(phase).toMatchObject({ parentId: null, outlineLevel: 1, isSummary: true, durationDays: 10, wbs: '1' });
    expect(interview).toMatchObject({
      parentId: '1',
      durationDays: 3,
      start: '2026-01-05',
      finish: '2026-01-07',
      actualStart: '2026-01-05',
      actualFinish: '2026-01-07',
      percent: 100,
    });
    expect(spec).toMatchObject({ parentId: '1', durationDays: 5, percent: 20, owner: 'PM 甲' });
    expect(review).toMatchObject({ durationDays: 0, actualStart: null });
  });

  it('不會把 Baseline 的日期當成計畫日期', () => {
    const interview = mspdiToImportFile(SAMPLE).file!.tasks[1];
    expect(interview.start).toBe('2026-01-05');
  });

  it('相依類型與延遲換算；指向摘要列的相依略過', () => {
    const r = mspdiToImportFile(SAMPLE);
    expect(r.file!.links).toEqual([
      { predId: '2', succId: '3', type: 'FS', lagDays: 0 },
      { predId: '3', succId: '4', type: 'SS', lagDays: 2 }, // 9600 /10 /480 = 2 工作日
    ]);
    expect(r.warnings.some((w) => w.includes('相依'))).toBe(true);
  });

  it('不是 XML 時回報錯誤', () => {
    const r = mspdiToImportFile('hello');
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toContain('XML');
  });
});
