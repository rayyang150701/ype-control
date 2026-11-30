import { describe, expect, it } from 'vitest';
import { buildDemoDatasets } from './__fixtures__/demo-data';
import { computeProjectReview } from './calc';
import { demoLockPlan, demoPublishPlan, demoSavePlanDraft, demoUpdateProgress } from './demo-mutations';
import {
  blankPlan,
  copyPlan,
  deleteTask,
  duplicateBlock,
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
import { PLAN_TEMPLATES, findPlanTemplate, type PlanTemplate } from './templates';
import { parsePlanDoc } from './validate';

const START = '2026-12-01'; // 週二
const NO_HOLIDAY = calendarFromHolidays([]);
/** 測試用的小範本（和公司範本分開，公司範本改版不影響這些引擎測試） */
const TEST_TEMPLATE: PlanTemplate = {
  id: 'test',
  name: '測試範本',
  description: '',
  tasks: [
    { key: 'start', name: '專案開案', level: 1, duration: 0 },
    { key: 'contract', name: '簽呈／合約', level: 1, duration: 10, after: ['start'] },
    { key: 'design', name: '設計', level: 1, duration: 0 },
    { key: 'sw', name: '軟體設計', level: 2, duration: 20, after: ['contract'] },
    { key: 'hw', name: '硬體設計', level: 2, duration: 15, after: ['contract'] },
    { key: 'prep', name: '備料', level: 1, duration: 30, after: ['hw'] },
    { key: 'install', name: '安裝', level: 1, duration: 15, after: ['prep'] },
    { key: 'verify', name: '驗證', level: 1, duration: 20, after: ['install', 'sw'] },
    { key: 'train', name: '教育訓練', level: 1, duration: 5, after: ['verify'] },
    { key: 'accept', name: '驗收', level: 1, duration: 5, after: ['train'] },
  ],
};
const tpl = () => planFromTemplate(TEST_TEMPLATE, START);
const ok = (doc: PlanDoc, cal = NO_HOLIDAY) => {
  const r = runPlan(doc, cal);
  if (!r.ok) throw new Error(r.message);
  return r;
};
const row = (doc: PlanDoc, name: string) => doc.tasks.findIndex((t) => t.name === name);

describe('從範本建立', () => {
  it('第一層就是檢討頁的階段，日期由引擎推算', () => {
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

describe('公司標準範本（定案版）', () => {
  const A = findPlanTemplate('equipment')!;
  const B = findPlanTemplate('development')!;
  const names = (doc: PlanDoc) => doc.tasks.filter((t) => t.level === 1).map((t) => t.name);
  const predNames = (doc: PlanDoc, name: string) => {
    const t = doc.tasks.find((x) => x.name === name)!;
    return doc.links.filter((l) => l.succ === t.uid).map((l) => doc.tasks.find((x) => x.uid === l.pred)!.name);
  };

  it('A 型：不含 POC、一條產線＝147 個工作天；B 型＝274（同軌道 A 的定案說明）', () => {
    const a = planFromTemplate(A, START);
    expect(names(a)).toEqual(['專案開案', '簽呈／合約／訂單', '備料階段', '施工與驗收階段', '教材／操作手冊製作', '教育訓練']);
    expect(parsePlanDoc(a).ok).toBe(true);
    const ra = ok(a);
    expect(ra.projectFinish).toBe('2027-06-23'); // 12/01 起第 147 個工作天
    const b = planFromTemplate(B, START);
    expect(parsePlanDoc(b).ok).toBe(true);
    expect(ok(b).projectFinish).toBe('2027-12-17'); // 第 274 個工作天
    // 參考範圍放在備註
    expect(a.tasks.find((t) => t.name === '物料齊料')!.note).toBe('參考 24–56 天');
  });

  it('POC：沒勾 → 簽呈接開案；勾了 → 簽呈接 POC 階段', () => {
    const no = planFromTemplate(A, START);
    expect(no.tasks.some((t) => t.name.startsWith('POC'))).toBe(false);
    expect(predNames(no, '簽呈／合約／訂單')).toEqual(['專案開案']);
    const yes = planFromTemplate(A, START, { options: ['poc'] });
    expect(yes.tasks.filter((t) => t.name.startsWith('POC')).length).toBe(6);
    expect(predNames(yes, '簽呈／合約／訂單')).toEqual(['POC 驗證階段']);
    expect(ok(yes).projectFinish > ok(no).projectFinish).toBe(true);
    // B 型沒勾 POC：簽呈接評估階段
    expect(predNames(planFromTemplate(B, START), '簽呈／合約')).toEqual(['評估階段']);
  });

  it('多產線：每條產線各自一張階段卡（安裝～驗收），教材等全部產線驗收完', () => {
    const doc = planFromTemplate(A, START, { lines: 3 });
    expect(names(doc)).toEqual([
      '專案開案',
      '簽呈／合約／訂單',
      '備料階段',
      '產線 1：施工與驗收階段',
      '產線 2：施工與驗收階段',
      '產線 3：施工與驗收階段',
      '教材／操作手冊製作',
      '教育訓練',
    ]);
    expect(doc.tasks.filter((t) => t.name === '專案驗收').length).toBe(3);
    expect(predNames(doc, '教材／操作手冊製作').sort()).toEqual([
      '產線 1：施工與驗收階段',
      '產線 2：施工與驗收階段',
      '產線 3：施工與驗收階段',
    ]);
    // 每條產線都接在備料後面
    for (const n of [1, 2, 3]) expect(predNames(doc, `產線 ${n}：施工與驗收階段`)).toEqual(['備料階段']);
    expect(new Set(doc.tasks.map((t) => t.key)).size).toBe(doc.tasks.length);
    expect(parsePlanDoc(doc).ok).toBe(true);
    // 產線 2 的驗證拉長 → 教材跟著延後
    let slow = doc;
    const verify2 = slow.tasks.filter((t) => t.name === '驗證')[1];
    slow = updateTask(slow, verify2.uid, { duration: 50 });
    const r1 = ok(doc);
    const r2 = ok(slow);
    const manualRow = doc.tasks.findIndex((t) => t.name === '教材／操作手冊製作');
    expect(r2.rows[manualRow].start > r1.rows[manualRow].start).toBe(true);
  });

  it('B 型多廠區：程式開發 → 系統整合測試的相依跟著每一份複製', () => {
    const doc = planFromTemplate(B, START, { lines: 2, lineLabel: '廠區' });
    expect(names(doc)).toContain('廠區 2：安裝與驗收階段');
    const sits = doc.tasks.filter((t) => t.name === '系統整合測試');
    expect(sits.length).toBe(2);
    const dev = doc.tasks.find((t) => t.name === '程式開發')!;
    for (const s of sits) expect(doc.links.some((l) => l.pred === dev.uid && l.succ === s.uid)).toBe(true);
  });

  it('計畫排程頁的「複製此區塊」：沒有產線代號 → 變成產線 1／產線 2；已有 → 下一個號碼，放在同名區塊最後', () => {
    let doc = planFromTemplate(A, START);
    const i = doc.tasks.findIndex((t) => t.name === '施工與驗收階段');
    doc = duplicateBlock(doc, i);
    expect(names(doc)).toContain('產線 1：施工與驗收階段');
    expect(names(doc)).toContain('產線 2：施工與驗收階段');
    doc = duplicateBlock(doc, doc.tasks.findIndex((t) => t.name === '產線 1：施工與驗收階段'));
    const lv1 = names(doc);
    expect(lv1.slice(3, 6)).toEqual(['產線 1：施工與驗收階段', '產線 2：施工與驗收階段', '產線 3：施工與驗收階段']);
    expect(predNames(doc, '教材／操作手冊製作').length).toBe(3);
    expect(ok(doc).ok).toBe(true);
  });

  it('範本資料：key 不重複、前置都存在', () => {
    for (const t of PLAN_TEMPLATES) {
      const keys = t.tasks.map((x) => x.key);
      expect(new Set(keys).size).toBe(keys.length);
      for (const x of t.tasks) for (const p of x.after ?? []) expect(keys).toContain(typeof p === 'string' ? p : p.key);
      for (const opts of [{}, { options: ['poc'] }, { lines: 4 }]) expect(parsePlanDoc(planFromTemplate(t, START, opts)).ok).toBe(true);
    }
  });
});

describe('自動順延：預計完成晚了 → 後續任務與專案完工跟著順延', () => {
  const lockA = () => {
    const base = { ...buildDemoDatasets().find((d) => d.project.id === 'sample-d')!, calendar: NO_HOLIDAY };
    const doc = planFromTemplate(findPlanTemplate('equipment')!, START);
    const locked = demoLockPlan(base, doc, NO_HOLIDAY);
    if (!locked.success) throw new Error(locked.message);
    return locked.data;
  };
  const phaseOf = (v: ReturnType<typeof computeProjectReview>, name: string) => v.phases.find((p) => p.row.task.name === name)!;

  it('物料齊料預計晚 10 個工作日 → 施工與驗收、教材、教育訓練、專案完工都晚 10 個工作日；被推遲的天數不用 F/A', () => {
    let ds = lockA();
    const before = computeProjectReview(ds, START);
    expect(before.reschedule.status).toBe('engine');
    expect(before.summary.delayDays).toBe(0);

    const arrive = ds.tasks.find((t) => t.name === '物料齊料')!;
    expect(arrive.finish).toBe('2027-01-27');
    const res = demoUpdateProgress(ds, arrive.id, { actualStart: null, actualFinish: null, forecastFinish: '2027-02-10', percent: 0 });
    if (!res.success) throw new Error(res.message);
    ds = res.data;
    const v = computeProjectReview(ds, START);

    const row = (name: string) => v.rows.find((r) => r.task.name === name)!;
    expect(row('支架／機構件製作').current.start).toBe('2027-02-11'); // 原 01/28
    expect(row('支架／機構件製作').autoShifted).toBe(true);
    expect(row('教育訓練').current.finish).toBe('2027-07-07'); // 原 06/23，+10 個工作日
    expect(v.summary.forecastFinish).toBe('2027-07-07');

    const prep = phaseOf(v, '備料階段');
    expect(prep.row.delayDays).toBe(14);
    expect(prep.pushedDays).toBe(0);
    expect(prep.unexplainedDays).toBe(14); // 備料自己晚，要 F/A

    const lines = phaseOf(v, '施工與驗收階段');
    expect(lines.row.delayDays).toBe(14);
    expect(lines.pushedDays).toBe(14);
    expect(lines.pushedBy).toBe('備料階段');
    expect(lines.ownDelayDays).toBe(0);
    expect(lines.unexplainedDays).toBe(0); // 被推遲的不用說明
    expect(phaseOf(v, '教育訓練').pushedDays).toBe(14);

    // 開案版本不變
    expect(ds.baseline!.snapshot.tasks.find((t) => t.name === '物料齊料')!.finish).toBe('2027-01-27');
  });

  it('已過原定完成日又沒填預計 → 至少到今天，後面的任務也跟著往後', () => {
    let ds = lockA();
    const kickoff = ds.tasks.find((t) => t.name === '專案開案')!;
    const done = demoUpdateProgress(ds, kickoff.id, { actualStart: START, actualFinish: START, forecastFinish: null, percent: 100 });
    if (!done.success) throw new Error(done.message);
    ds = done.data;
    const v = computeProjectReview(ds, '2026-12-10'); // 簽呈 12/01 應完成卻沒填
    const sign = v.rows.find((r) => r.task.name === '簽呈／合約／訂單')!;
    expect(sign.needsUpdate).toBe(true);
    expect(sign.current.finish).toBe('2026-12-10');
    const partno = v.rows.find((r) => r.task.name === '建立料號')!;
    expect((partno.current.start ?? '') > '2026-12-10').toBe(true);
    expect(partno.autoShifted).toBe(true);
  });

  it('沒有相依的舊匯入資料：不順延，維持原本做法', () => {
    const ds = lockA();
    const noLinks = { ...ds, links: [], baseline: { ...ds.baseline!, snapshot: { ...ds.baseline!.snapshot, links: [] } } };
    const arrive = noLinks.tasks.find((t) => t.name === '物料齊料')!;
    const res = demoUpdateProgress(noLinks, arrive.id, { actualStart: null, actualFinish: null, forecastFinish: '2027-02-10', percent: 0 });
    if (!res.success) throw new Error(res.message);
    const v = computeProjectReview(res.data, START);
    expect(v.reschedule.status).toBe('no-links');
    expect(v.rows.find((r) => r.task.name === '支架／機構件製作')!.current.start).toBe('2027-01-28');
    expect(v.phases.every((p) => p.pushedDays === 0)).toBe(true);
  });
});
