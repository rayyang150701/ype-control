import { describe, expect, it } from 'vitest';
import { buildDemoDatasets } from './__fixtures__/demo-data';
import { computeProjectReview } from './calc';
import { demoLockPlan, demoPublishPlan, demoSavePlanDraft, demoUpdateProgress } from './demo-mutations';
import {
  blankPlan,
  copyPlan,
  deleteTask,
  ensureFreshKeys,
  indentTask,
  insertTask,
  moveTaskDown,
  moveTaskUp,
  outdentTask,
  parsePredecessors,
  planFromImportFile,
  planFromTemplate,
  predecessorText,
  setPredecessors,
  updateTask,
  wbsNumbers,
  type PlanDoc,
} from './plan';
import { calendarFromHolidays, planToImportFile, runPlan } from './plan-engine';
import { canEditPlan } from './permissions';
import { PLAN_TEMPLATES } from './templates';
import { parsePlanDoc } from './validate';

const START = '2026-12-01'; // 週二
const NO_HOLIDAY = calendarFromHolidays([]);
const tpl = () => planFromTemplate(PLAN_TEMPLATES[0], START);
const ok = (doc: PlanDoc, cal = NO_HOLIDAY) => {
  const r = runPlan(doc, cal);
  if (!r.ok) throw new Error(r.message);
  return r;
};
const row = (doc: PlanDoc, name: string) => doc.tasks.findIndex((t) => t.name === name);

describe('從範本建立', () => {
  it('暫定範本：第一層就是檢討頁的階段，日期由引擎推算', () => {
    const doc = tpl();
    expect(doc.tasks.filter((t) => t.level === 1).map((t) => t.name)).toEqual([
      '專案開案',
      '簽呈／合約',
      '設計',
      '備料',
      '安裝',
      '驗證',
      '教育訓練',
      '驗收',
    ]);
    expect(parsePlanDoc(doc).ok).toBe(true);
    const r = ok(doc);
    const contract = r.rows[row(doc, '簽呈／合約')];
    expect([contract.start, contract.finish]).toEqual(['2026-12-01', '2026-12-14']); // 10 個工作日
    const design = r.rows[row(doc, '設計')];
    expect(design.summary).toBe(true);
    expect([design.start, design.finish]).toEqual(['2026-12-15', '2027-01-11']);
    expect(r.rows[0].milestone).toBe(true);
    expect(r.projectFinish).toBe('2027-04-19');
    // 要徑：硬體設計 → 備料 …；軟體設計有浮時
    expect(r.rows[row(doc, '硬體設計')].critical).toBe(true);
    expect(r.rows[row(doc, '軟體設計')].critical).toBe(false);
  });

  it('範本的列號前置任務換成 uid，插入列之後相依不會跑掉', () => {
    let doc = tpl();
    expect(predecessorText(doc, doc.tasks[row(doc, '驗證')].uid)).toBe('4, 7');
    doc = insertTask(doc, 0, { name: '前置作業' });
    expect(predecessorText(doc, doc.tasks[row(doc, '驗證')].uid)).toBe('5, 8');
  });
});

describe('改工期與相依 → 日期移動', () => {
  it('工期加 2 天，後面全部順延 2 個工作日', () => {
    const before = ok(tpl());
    const doc = updateTask(tpl(), tpl().tasks[1].uid, { duration: 12 });
    const after = ok(doc);
    expect(after.rows[1].finish).toBe('2026-12-16');
    expect(after.projectFinish).toBe('2027-04-21');
    expect(before.projectFinish).toBe('2027-04-19');
  });

  it('前置任務 SS＋延後', () => {
    let doc = tpl();
    const install = doc.tasks[row(doc, '安裝')];
    const parsed = parsePredecessors('6SS+5', doc.tasks.length, row(doc, '安裝') + 1);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    doc = setPredecessors(doc, install.uid, parsed.items);
    const r = ok(doc);
    const prep = r.rows[row(doc, '備料')];
    expect(prep.start).toBe('2027-01-05');
    expect(r.rows[row(doc, '安裝')].start).toBe('2027-01-12'); // 備料開始後 5 個工作日
  });

  it('假日放假、「補班」那天上班', () => {
    const doc = tpl();
    expect(ok(doc, calendarFromHolidays([{ date: '2026-12-02', category: '國定假日' }])).rows[1].finish).toBe('2026-12-15');
    const both = calendarFromHolidays([
      { date: '2026-12-02', category: '國定假日' },
      { date: '2026-12-05', category: '補班' }, // 週六補班
    ]);
    expect(ok(doc, both).rows[1].finish).toBe('2026-12-14');
  });

  it('限制：不早於…開始', () => {
    const doc = updateTask(tpl(), tpl().tasks[1].uid, { constraintType: 'SNET', constraintDate: '2026-12-10' });
    expect(ok(doc).rows[1].start).toBe('2026-12-10');
  });
});

describe('循環相依要擋下並指出任務', () => {
  it('回傳有問題的列號', () => {
    let doc = tpl();
    doc = setPredecessors(doc, doc.tasks[1].uid, [{ row: 10, type: 'FS', lag: 0 }]);
    const r = runPlan(doc, NO_HOLIDAY);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.cycle).toBe(true);
    expect(r.badRows).toContain(2);
    expect(r.badRows).toContain(10);
    expect(r.message).toMatch(/循環相依.*第 \d+ 列/);
  });
});

describe('前置任務文字', () => {
  it('支援 FS/SS/FF/SF、延後／提前、全形', () => {
    const r = parsePredecessors('3FS+2, 5SS、4ff－1  2 SF + 3天', 10, 7);
    expect(r).toEqual({
      ok: true,
      items: [
        { row: 3, type: 'FS', lag: 2 },
        { row: 5, type: 'SS', lag: 0 },
        { row: 4, type: 'FF', lag: -1 },
        { row: 2, type: 'SF', lag: 3 },
      ],
    });
  });
  it('錯誤：不存在的列、自己、重複、看不懂', () => {
    const r = parsePredecessors('11, 7, 3, 3, abc', 10, 7);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.join('|')).toMatch(/沒有第 11 列/);
    expect(r.errors.join('|')).toMatch(/自己/);
    expect(r.errors.join('|')).toMatch(/重複/);
    expect(r.errors.join('|')).toMatch(/看不懂/);
  });
});

describe('表格操作', () => {
  it('降級／升級／上下移動／刪除', () => {
    let doc = blankPlan(START);
    doc = insertTask(doc, 1, { name: 'A' });
    doc = insertTask(doc, 2, { name: 'B' });
    doc = insertTask(doc, 3, { name: 'C' });
    doc = indentTask(doc, 2); // B 變成 A 的子任務
    expect(wbsNumbers(doc.tasks)).toEqual(['1', '2', '2.1', '3']);
    expect(indentTask(doc, 2)).toBe(doc); // 不能跳兩層
    doc = moveTaskUp(doc, 1); // A（含 B）移到最前面
    expect(doc.tasks.map((t) => t.name)).toEqual(['A', 'B', '專案開案', 'C']);
    doc = moveTaskDown(doc, 0);
    expect(doc.tasks.map((t) => t.name)).toEqual(['專案開案', 'A', 'B', 'C']);
    doc = outdentTask(doc, 2);
    expect(wbsNumbers(doc.tasks)).toEqual(['1', '2', '3', '4']);
    doc = indentTask(doc, 2);
    doc = deleteTask(doc, 1); // 刪 A 連同 B
    expect(doc.tasks.map((t) => t.name)).toEqual(['專案開案', 'C']);
  });

  it('降級後，摘要和自己子任務之間的相依會被拿掉', () => {
    let doc = blankPlan(START);
    doc = insertTask(doc, 1, { name: 'A' });
    doc = setPredecessors(doc, doc.tasks[1].uid, [{ row: 1, type: 'FS', lag: 0 }]);
    doc = indentTask(doc, 1);
    expect(doc.links).toEqual([]);
    expect(runPlan(doc, NO_HOLIDAY).ok).toBe(true);
  });
});

describe('複製既有專案排程', () => {
  it('匯入檔 → 計畫：保留結構與相依，沒有前置的任務用「不早於」保持原本的形狀', () => {
    const ds = buildDemoDatasets().find((d) => d.baseline && d.baseline.snapshot.links.length > 0)!;
    const file = ds.baseline!.snapshot;
    const start = file.tasks.map((t) => t.start).filter(Boolean).sort()[0]!;
    const src = planFromImportFile(file, start, 'x');
    expect(parsePlanDoc(src).ok).toBe(true);
    const copied = copyPlan(src, '2027-03-01', 'x');
    expect(copied.tasks.length).toBe(src.tasks.length);
    expect(copied.links.length).toBe(src.links.length);
    const r = runPlan(copied, NO_HOLIDAY);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.projectStart).toBe('2027-03-01');
  });

  it('專案已有匯入的任務時，任務代號不和既有任務撞到', () => {
    const doc = ensureFreshKeys(tpl(), ['p1', 'p2']);
    const keys = doc.tasks.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).not.toContain('p1');
    expect(keys).not.toContain('p2');
  });
});

describe('鎖定 → 實際進度可填 → 另存新版本（展示模式）', () => {
  it('完整流程', () => {
    const base = buildDemoDatasets().find((d) => d.project.id === 'sample-d')!;
    expect(base.tasks.length).toBe(0);
    let doc = tpl();

    const saved = demoSavePlanDraft(base, doc, NO_HOLIDAY);
    expect(saved.success).toBe(true);
    if (!saved.success) return;
    expect(saved.data.plan?.published).toBeNull();
    expect(saved.data.tasks.length).toBe(0); // 草稿不影響目前排程

    const locked = demoLockPlan(saved.data, doc, NO_HOLIDAY);
    expect(locked.success).toBe(true);
    if (!locked.success) return;
    let ds = locked.data;
    expect(ds.baseline?.isBaseline).toBe(true);
    expect(ds.tasks.length).toBe(doc.tasks.length);
    expect(demoLockPlan(ds, doc, NO_HOLIDAY).success).toBe(false); // 開案版本只能一次

    // 實際進度可填
    const contract = ds.tasks.find((t) => t.name === '簽呈／合約')!;
    const prog = demoUpdateProgress(ds, contract.id, { actualStart: '2026-12-01', actualFinish: '2026-12-18', forecastFinish: null, percent: 100 });
    expect(prog.success).toBe(true);
    if (!prog.success) return;
    ds = prog.data;
    const review = computeProjectReview(ds, '2026-12-20');
    expect(review.phases.find((p) => p.row.task.name === '簽呈／合約')!.row.delayDays).toBe(4);

    // 另存新版本：原因必填；已填的實際日期保留；引擎用實際完成日把後面的任務往後推
    doc = updateTask(doc, doc.tasks[row(doc, '備料')].uid, { duration: 35 });
    expect(demoPublishPlan(ds, doc, '', NO_HOLIDAY).success).toBe(false);
    const pub = demoPublishPlan(ds, doc, '供應商交期延長', NO_HOLIDAY);
    expect(pub.success).toBe(true);
    if (!pub.success) return;
    const after = pub.data.tasks.find((t) => t.uid === contract.uid)!;
    expect(after.actualFinish).toBe('2026-12-18');
    const prep = pub.data.tasks.find((t) => t.name === '備料')!;
    expect(prep.durationDays).toBe(35);
    // 開案版本不變
    expect(pub.data.baseline).toEqual(ds.baseline);
    const sw = pub.data.tasks.find((t) => t.name === '軟體設計')!;
    expect(sw.start).toBe('2026-12-21'); // 合約實際 12/18（週五）完成 → 下週一開始
  });

  it('匯出的匯入檔通過既有的匯入檢查', () => {
    const doc = tpl();
    const r = ok(doc);
    const file = planToImportFile(doc, r, 'baseline');
    expect(file.tasks.every((t) => t.start && t.finish)).toBe(true);
    expect(file.links.length).toBe(doc.links.length);
  });
});

describe('計畫排程權限開關', () => {
  const me = { displayName: '人員 A', email: 'a@example.com' };
  it('目前只有 admin', () => {
    expect(canEditPlan('admin', '人員 A', me)).toBe(true);
    expect(canEditPlan('management', '人員 A', me)).toBe(false);
    expect(canEditPlan('execution', '人員 A', me)).toBe(false);
    expect(canEditPlan('monitor', '人員 A', me)).toBe(false);
  });
  it('改成 responsible-pm 後，負責 PM 可以改', () => {
    expect(canEditPlan('management', '人員 A', me, 'responsible-pm')).toBe(true);
    expect(canEditPlan('management', '人員 B', me, 'responsible-pm')).toBe(false);
    expect(canEditPlan('monitor', '人員 A', me, 'responsible-pm')).toBe(false);
  });
});
