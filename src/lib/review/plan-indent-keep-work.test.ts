import { describe, expect, it } from 'vitest';
import { blankPlan, indentTask, insertTask, isSummaryAt, newTask, normalizePlan, outdentTask, updateTask, type PlanDoc } from './plan';
import { calendarFromHolidays, runPlan } from './plan-engine';
import { parsePlanDoc } from './validate';

const CAL = calendarFromHolidays([]);
const START = '2026-04-22';

/** 開工 → 改裝（61 天、不早於 7/15 開始）→ 測試（10 天）→ 結案 */
function base(): PlanDoc {
  const doc = blankPlan(START);
  return normalizePlan({
    ...doc,
    tasks: [
      newTask(1, { key: 'k1', name: '開工', level: 1, duration: 0 }),
      newTask(2, { key: 'k2', name: '天車改裝', level: 1, duration: 61, constraintType: 'SNET', constraintDate: '2026-07-15' }),
      newTask(3, { key: 'k3', name: '測試', level: 1, duration: 10 }),
      newTask(4, { key: 'k4', name: '結案', level: 1, duration: 1 }),
    ],
    links: [
      { pred: 1, succ: 2, type: 'FS', lag: 0 },
      { pred: 2, succ: 3, type: 'FS', lag: 0 },
      { pred: 3, succ: 4, type: 'FS', lag: 0 },
    ],
    nextUid: 5,
  });
}

const run = (doc: PlanDoc) => {
  const r = runPlan(doc, CAL);
  if (!r.ok) throw new Error(r.message);
  return r;
};

describe('子任務放在既有任務下：母項目時程不變（保留原時段）', () => {
  const split = () => indentTask(insertTask(base(), 2), 2);

  it('不會多出列；母項目沿用原本代號並標記保留原時段', () => {
    const doc = split();
    expect(doc.tasks.map((t) => t.name)).toEqual(['開工', '天車改裝', '新任務', '測試', '結案']);
    expect(isSummaryAt(doc.tasks, 1)).toBe(true);
    expect(doc.tasks[1]).toMatchObject({ key: 'k2', keepFrame: true, duration: 61, constraintType: 'SNET' });
    expect(parsePlanDoc(doc).ok).toBe(true);
  });

  it('母項目時程與專案完工日不變；新子任務排在框架內（不早於 7/15）', () => {
    const before = run(base());
    const r = run(split());
    expect(r.projectFinish).toBe(before.projectFinish);
    expect(r.rows[1].start).toBe(before.rows[1].start);
    expect(r.rows[1].finish).toBe(before.rows[1].finish);
    expect(r.rows[2].start! >= '2026-07-15').toBe(true);
  });

  it('子任務超出框架時，母項目與後續任務才順延', () => {
    const before = run(base());
    let doc = split();
    doc = updateTask(doc, doc.tasks[2].uid, { duration: 80 });
    const r = run(doc);
    expect(r.rows[1].finish! > before.rows[1].finish!).toBe(true);
    expect(r.projectFinish > before.projectFinish).toBe(true);
  });

  it('剛新增、沒有工作內容的任務不標記', () => {
    let d = normalizePlan({
      ...blankPlan(START),
      tasks: [newTask(1, { key: 'a', name: '設計階段', level: 1, duration: 1 }), newTask(2, { key: 'b', name: '圖面', level: 1, duration: 5 })],
      links: [],
      nextUid: 3,
    });
    d = indentTask(d, 1);
    expect(d.tasks[0].keepFrame).toBeUndefined();
  });

  it('升級使後面的同層任務變成子任務時也一樣保留', () => {
    let d = normalizePlan({
      ...blankPlan(START),
      tasks: [
        newTask(1, { key: 'p', name: '階段', level: 1, duration: 0 }),
        newTask(2, { key: 'x', name: '工作 X', level: 2, duration: 8 }),
        newTask(3, { key: 'y', name: '工作 Y', level: 2, duration: 3 }),
      ],
      links: [],
      nextUid: 4,
    });
    d = outdentTask(d, 1);
    expect(d.tasks.map((t) => t.name)).toEqual(['階段', '工作 X', '工作 Y']);
    expect(d.tasks[1]).toMatchObject({ keepFrame: true, duration: 8 });
  });
});
