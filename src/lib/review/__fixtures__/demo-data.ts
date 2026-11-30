/**
 * 去識別化展示資料（專案、人員、內容皆為虛構）。
 *
 * 樣本專案 A 依規格 4.6 的檢討簡報範例建立，驗收數字：
 *   驗證階段延遲 304 天，F/A 兩條 126＋179 天（合計 305，比延遲多 1 天 → 畫面提醒）
 *   安裝階段延遲 69 天，F/A 35＋34 天（剛好吻合）
 *   C/A 負責人：PMO
 * 上次檢討（2026-11-26）的快照是用「當時狀態」實際算出來的，用來展示「與上次比」。
 *
 * 樣本 B／C／D 用來展示多專案總表（小延誤、提前、尚未匯入開案版本）。
 */
import { buildReviewSnapshot } from '../calc';
import { buildCaseDemoDatasets } from './demo-from-cases';
import { mergeImportedTasks } from '../import';
import type {
  CorrectiveAction,
  DelayReason,
  ProjectScheduleDataset,
  ScheduleImportFile,
  ScheduleImportTask,
  SchedVersion,
} from '../types';
import sampleABaseline from './sample-a.baseline.json';
import sampleACurrent from './sample-a.current.json';

/** 展示模式的「今天」（固定，截圖與數字才會一致） */
export const DEMO_TODAY = '2026-11-30';

const asFile = (x: unknown) => x as ScheduleImportFile;

function version(id: string, file: ScheduleImportFile, createdAt: string): SchedVersion {
  return { id, name: '開案版本', isBaseline: true, reason: '開案', createdAt, createdBy: '人員 A', snapshot: file };
}

function tasksFrom(file: ScheduleImportFile, prefix: string) {
  return mergeImportedTasks(file, [], (uid) => `${prefix}-t${uid}`).tasks;
}

function fa(id: string, taskId: string, category: DelayReason['category'], description: string, days: number, createdAt: string): DelayReason {
  return { id, taskId, category, description, days, createdBy: '人員 A', createdAt };
}

function ca(
  id: string,
  phaseTaskId: string,
  description: string,
  owner: string,
  dueDate: string | null,
  status: CorrectiveAction['status'],
  createdAt: string,
): CorrectiveAction {
  return { id, phaseTaskId, description, owner, dueDate, status, actionItemId: null, createdBy: '人員 A', createdAt };
}

// ── 樣本專案 A ─────────────────────────────────────────────
function buildSampleA(): ProjectScheduleDataset {
  const baselineFile = asFile(sampleABaseline);
  const currentFile = asFile(sampleACurrent);
  const tasks = tasksFrom(currentFile, 'a');
  const id = (uid: string) => `a-t${uid}`;

  const delayReasons: DelayReason[] = [
    fa('a-fa1', id('5'), '廠商/供應商', '設備交期延後', 35, '2025-05-06T09:00:00Z'),
    fa('a-fa2', id('6'), '客戶端', '等待現場施工許可', 34, '2025-07-09T09:00:00Z'),
    fa('a-fa3', id('9'), '客戶端', '等候產線停線時程安排', 126, '2026-01-15T09:00:00Z'),
    fa('a-fa4', id('9'), '內部作業', '現場影像品質問題調整', 179, '2026-11-27T09:00:00Z'),
    fa('a-fa5', id('11'), '客戶端', '等待客戶安排教育訓練日期', 60, '2026-07-01T09:00:00Z'),
  ];
  const correctiveActions: CorrectiveAction[] = [
    ca('a-ca1', id('4'), '設備下單前先確認交期，排程預留緩衝', 'PMO', '2026-11-20', 'done', '2025-07-10T09:00:00Z'),
    ca('a-ca2', id('7'), '廠商對環境與整體設備安裝一併納入考量', 'PMO', '2026-12-15', 'in_progress', '2026-01-20T09:00:00Z'),
    ca('a-ca3', id('10'), '提前與客戶確認教育訓練與驗收日期', 'PMO', '2026-12-10', 'open', '2026-11-28T09:00:00Z'),
  ];

  const current: ProjectScheduleDataset = {
    project: { id: 'sample-a', name: '樣本專案 A', caseNumber: 'DEMO-A', responsiblePm: '人員 A', clientName: '客戶甲' },
    tasks,
    baseline: version('a-v1', baselineFile, '2025-01-03T09:00:00Z'),
    delayReasons,
    correctiveActions,
    reviews: [],
  };

  // 上次檢討（2026-11-26）當時的狀態：驗收結案預計 12/13、還沒有「影像品質」那條 F/A、
  // 驗收階段還沒有 C/A、安裝階段 C/A 還在進行中。
  const prevState: ProjectScheduleDataset = {
    ...current,
    tasks: tasks.map((t) =>
      t.uid === '12' ? { ...t, finish: '2026-12-13', percent: 50 } : t,
    ),
    delayReasons: delayReasons.filter((r) => r.id !== 'a-fa4'),
    correctiveActions: correctiveActions
      .filter((c) => c.id !== 'a-ca3')
      .map((c) => (c.id === 'a-ca1' ? { ...c, status: 'in_progress' as const } : c.id === 'a-ca2' ? { ...c, status: 'open' as const } : c)),
  };
  current.reviews = [
    {
      id: 'a-rv1',
      reviewDate: '2026-11-26',
      note: '週四檢討',
      createdAt: '2026-11-26T10:00:00Z',
      createdBy: '人員 A',
      snapshot: buildReviewSnapshot(prevState, '2026-11-26'),
    },
  ];
  return current;
}

// ── 樣本 B／C／D：直接用匯入格式寫，再轉成任務 ───────────────────
type Row = [string, string | null, string, string, number, boolean, number, string, string, string | null, string | null, number];
const toTasks = (rows: Row[]): ScheduleImportTask[] =>
  rows.map(([id, parentId, wbs, name, outlineLevel, isSummary, durationDays, start, finish, actualStart, actualFinish, percent]) => ({
    id, parentId, wbs, name, outlineLevel, isSummary, durationDays, start, finish, actualStart, actualFinish, percent, owner: null,
  }));
const file = (rows: Row[]): ScheduleImportFile => ({ format: 'ype-schedule', version: 1, tasks: toTasks(rows), links: [] });

function buildSampleB(): ProjectScheduleDataset {
  const baseline = file([
    ['1', null, '1', '設計階段', 1, true, 40, '2026-06-01', '2026-07-24', null, null, 0],
    ['2', '1', '1.1', '需求確認', 2, false, 20, '2026-06-01', '2026-06-26', null, null, 0],
    ['3', '1', '1.2', '規格書', 2, false, 20, '2026-06-29', '2026-07-24', null, null, 0],
    ['4', null, '2', '開發階段', 1, true, 100, '2026-07-27', '2026-12-11', null, null, 0],
    ['5', '4', '2.1', '程式開發', 2, false, 70, '2026-07-27', '2026-10-30', null, null, 0],
    ['6', '4', '2.2', '整合測試', 2, false, 30, '2026-11-02', '2026-12-11', null, null, 0],
    ['7', null, '3', '驗收階段', 1, true, 14, '2026-12-14', '2026-12-31', null, null, 0],
    ['8', '7', '3.1', '驗收', 2, false, 14, '2026-12-14', '2026-12-31', null, null, 0],
  ]);
  const current = file([
    ['1', null, '1', '設計階段', 1, true, 45, '2026-06-01', '2026-07-31', '2026-06-01', '2026-07-31', 100],
    ['2', '1', '1.1', '需求確認', 2, false, 22, '2026-06-01', '2026-06-30', '2026-06-01', '2026-06-30', 100],
    ['3', '1', '1.2', '規格書', 2, false, 23, '2026-07-01', '2026-07-31', '2026-07-01', '2026-07-31', 100],
    ['4', null, '2', '開發階段', 1, true, 100, '2026-08-03', '2026-12-23', '2026-08-03', null, 70],
    ['5', '4', '2.1', '程式開發', 2, false, 73, '2026-08-03', '2026-11-11', '2026-08-03', '2026-11-11', 100],
    ['6', '4', '2.2', '整合測試', 2, false, 30, '2026-11-12', '2026-12-23', '2026-11-12', null, 40],
    ['7', null, '3', '驗收階段', 1, true, 14, '2026-12-24', '2027-01-12', null, null, 0],
    ['8', '7', '3.1', '驗收', 2, false, 14, '2026-12-24', '2027-01-12', null, null, 0],
  ]);
  const tasks = tasksFrom(current, 'b');
  return {
    project: { id: 'sample-b', name: '樣本專案 B', caseNumber: 'DEMO-B', responsiblePm: '人員 B', clientName: '客戶乙' },
    tasks,
    baseline: version('b-v1', baseline, '2026-05-28T09:00:00Z'),
    delayReasons: [
      fa('b-fa1', 'b-t3', '內部作業', '規格書審查往返', 7, '2026-08-01T09:00:00Z'),
      fa('b-fa2', 'b-t5', '需求變更', '客戶追加報表需求', 5, '2026-11-12T09:00:00Z'),
    ],
    correctiveActions: [ca('b-ca1', 'b-t4', '追加需求另開變更單，評估是否分期交付', '人員 B', '2026-12-05', 'open', '2026-11-12T09:00:00Z')],
    reviews: [],
  };
}

function buildSampleC(): ProjectScheduleDataset {
  const baseline = file([
    ['1', null, '1', '規劃階段', 1, true, 15, '2026-09-01', '2026-09-19', null, null, 0],
    ['2', '1', '1.1', '現場調查', 2, false, 15, '2026-09-01', '2026-09-19', null, null, 0],
    ['3', null, '2', '建置階段', 1, true, 64, '2026-09-22', '2026-12-18', null, null, 0],
    ['4', '3', '2.1', '設備安裝', 2, false, 39, '2026-09-22', '2026-11-13', null, null, 0],
    ['5', '3', '2.2', '系統設定', 2, false, 25, '2026-11-16', '2026-12-18', null, null, 0],
  ]);
  const current = file([
    ['1', null, '1', '規劃階段', 1, true, 12, '2026-09-01', '2026-09-16', '2026-09-01', '2026-09-16', 100],
    ['2', '1', '1.1', '現場調查', 2, false, 12, '2026-09-01', '2026-09-16', '2026-09-01', '2026-09-16', 100],
    ['3', null, '2', '建置階段', 1, true, 64, '2026-09-17', '2026-12-18', '2026-09-17', null, 70],
    ['4', '3', '2.1', '設備安裝', 2, false, 39, '2026-09-17', '2026-11-10', '2026-09-17', '2026-11-10', 100],
    ['5', '3', '2.2', '系統設定', 2, false, 25, '2026-11-11', '2026-12-18', '2026-11-11', null, 50],
  ]);
  return {
    project: { id: 'sample-c', name: '樣本專案 C', caseNumber: 'DEMO-C', responsiblePm: '人員 C', clientName: '客戶甲' },
    tasks: tasksFrom(current, 'c'),
    baseline: version('c-v1', baseline, '2026-08-25T09:00:00Z'),
    delayReasons: [],
    correctiveActions: [],
    reviews: [],
  };
}

function buildSampleD(): ProjectScheduleDataset {
  return {
    // 負責人不是系統帳號的例子（總表會提示改選）
    project: { id: 'sample-d', name: '樣本專案 D', caseNumber: 'DEMO-D', responsiblePm: '人員 X', clientName: '客戶乙', responsiblePmIsAccount: false },
    tasks: [],
    baseline: null,
    delayReasons: [],
    correctiveActions: [],
    reviews: [],
  };
}

/**
 * 展示模式的全部專案：樣本 A（驗收數字）＋用軌道 A 案例組的 11 個展示專案＋樣本 D（尚未匯入、負責人非帳號）。
 * 樣本 B／C 保留函式供參考，但不放進總表（已由案例資料取代）。
 */
export function buildDemoDatasets(): ProjectScheduleDataset[] {
  return [buildSampleA(), ...buildCaseDemoDatasets(DEMO_TODAY), buildSampleD()];
}

/** 舊的小樣本（不放進總表）；保留讓單元檢查或日後需要時使用 */
export function buildLegacySamples(): ProjectScheduleDataset[] {
  return [buildSampleB(), buildSampleC()];
}
