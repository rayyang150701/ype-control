import { describe, expect, it } from 'vitest';
import { blankPlan, indentTask, insertTask, isSummaryAt, newTask, normalizePlan, outdentTask, type PlanDoc } from './plan';
import { calendarFromHolidays, runPlan } from './plan-engine';
import { parsePlanDoc } from './validate';

const CAL = calendarFromHolidays([]);
const START = '2026-04-22';

/** 開工 → 改裝（61 天、不早於 7/15 開始）→ 測試（10 天）→ 結案 */
function base(): PlanDoc {
  const doc = blankPlan(START);
  const tasks = [
    newTask(1, { key: 'k1', name: '開工', level: 1, duration: 0 }),
    newTask(2, { key: 'k2', name: '天車改裝', level: 1, duration: 61, constraintType: 'SNET', constraintDate: '2026-07-15' }),
    newTask(3, { key: 'k3', name: '測試', level: 1, duration: 10 }),
    newTask(4, { key: 'k4', name: '結案', level: 1, duration: 1 }),
  ];
  return normalizePlan({
    ...doc,
    tasks,
    links: [
      { pred: 1, succ: 2, type: 'FS', lag: 0 },
      { pred: 2, succ: 3, type: 'FS', lag: 0 },
      { pred: 3, succ: 4, type: 'FS', lag: 0 },
    ],
    nextUid: 5,
  });
}

const finishOf = (doc: PlanDoc) => {
  const r = runPlan(doc, CAL);
  if (!r.ok) throw new Error(r.message);
  return r.projectFinish;
};

describe('降級使一般任務變成摘要時，保留它原本的工作', () => {
  it('在「天車改裝」下方新增任務並降級：專案完工日不變', () => {
    const before = base();
    const finishBefore = finishOf(before);
    let doc = insertTask(before, 2); // 在「測試」上方插入 → 第 2 列（緊接天車改裝）
    expect(finishOf(doc)).toBe(finishBefore);
    doc = indentTask(doc, 2);

    const names = doc.tasks.map((t) => t.name);
    expect(names).toEqual(['開工', '天車改裝', '天車改裝（原工項）', '新任務', '測試', '結案']);
    expect(isSummaryAt(doc.tasks, 1)).toBe(true);
    expect(finishOf(doc)).toBe(finishBefore);
    expect(parsePlanDoc(doc).ok).toBe(true);
  });

  it('原工項沿用原本的工期、限制與任務代號；前置相依留在摘要', () => {
    let doc = insertTask(base(), 2);
    doc = indentTask(doc, 2);
    const orig = doc.tasks[2];
    const parent = doc.tasks[1];
    expect(orig).toMatchObject({ key: 'k2', duration: 61, constraintType: 'SNET', constraintDate: '2026-07-15', level: 2 });
    expect(parent.key).not.toBe('k2');
    expect(parent).toMatchObject({ uid: 2, duration: 0, constraintType: 'ASAP' });
    // 前置與後續相依都留在摘要（摘要的前置條件會套用到所有子任務）
    expect(doc.links).toContainEqual({ pred: 1, succ: 2, type: 'FS', lag: 0 });
    expect(doc.links).toContainEqual({ pred: 2, succ: 3, type: 'FS', lag: 0 });
  });

  it('新增的子任務在摘要的前置完成後才開始，不會跑到專案開始日', () => {
    const before = base();
    // 讓「開工」有 20 天工期，前置完成日明顯晚於專案開始日
    before.tasks[0] = { ...before.tasks[0], duration: 20 };
    let doc = insertTask(before, 2);
    doc = indentTask(doc, 2);
    const r = runPlan(doc, CAL);
    if (!r.ok) throw new Error(r.message);
    const rowOf = (name: string) => r.rows[doc.tasks.findIndex((t) => t.name === name)];
    const kickoffFinish = rowOf('開工').finish!;
    // 新任務沒有自己的前置，但繼承摘要的前置（開工 FS）→ 在開工完成後才開始
    expect(rowOf('新任務').start! > kickoffFinish).toBe(true);
    expect(rowOf('新任務').start! > START).toBe(true);
    // 摘要開始＝子任務最早開始，不會早於前置完成
    expect(rowOf('天車改裝').start! > kickoffFinish).toBe(true);
  });

  it('原本沒有工作內容的任務不會多出原工項', () => {
    const doc = blankPlan(START);
    let d = normalizePlan({
      ...doc,
      tasks: [newTask(1, { key: 'a', name: '設計階段', level: 1, duration: 0 }), newTask(2, { key: 'b', name: '圖面', level: 1, duration: 5 })],
      links: [],
      nextUid: 3,
    });
    d = indentTask(d, 1);
    expect(d.tasks.map((t) => t.name)).toEqual(['設計階段', '圖面']);
  });

  it('升級使後面的同層任務變成子任務時也一樣保留', () => {
    // 新任務在第 2 層 → 升級後，後面的同層任務會變成它的子任務
    const doc = blankPlan(START);
    let d = normalizePlan({
      ...doc,
      tasks: [
        newTask(1, { key: 'p', name: '階段', level: 1, duration: 0 }),
        newTask(2, { key: 'x', name: '工作 X', level: 2, duration: 8 }),
        newTask(3, { key: 'y', name: '工作 Y', level: 2, duration: 3 }),
      ],
      links: [],
      nextUid: 4,
    });
    d = outdentTask(d, 1);
    expect(d.tasks.map((t) => t.name)).toEqual(['階段', '工作 X', '工作 X（原工項）', '工作 Y']);
    expect(d.tasks[2]).toMatchObject({ key: 'x', duration: 8 });
  });
});
