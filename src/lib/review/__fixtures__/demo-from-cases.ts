/**
 * 展示模式假資料：用軌道 A 的去識別化 MS Project 案例（src/lib/schedule-engine/__fixtures__/case-NN.json）
 * 組出「看起來像真實狀況」的多專案檢討資料。只在展示模式使用，絕不寫入資料庫。
 *
 * 怎麼組
 * - 日期：用案例的 expected（MS Project 算好的開始／完成），實際開始／完成用案例的輸入。
 *   每個專案的所有版本「整體平移」同樣天數，讓目前版本的最後一筆實際日期落在展示的今天前幾天
 *   （否則案例都是舊檔，未完成任務會全部變成「已過期」）。版本之間的相對差距不變。
 * - 版本：v1＝開案版本；最後一筆實際日期最晚的版本＝目前；比目前早、階段數相同的最近一版＝上次檢討的快照
 *   （找不到同階段數的就用次晚的一版）。轉換腳本的 v 編號依檔名排序，不一定是時間順序，所以用實際日期判斷先後。
 *   例外：專案 K 的 v1 只有 5 個階段、v3／v4 有 9 個（中間插入），所以 K 用 v3 當開案版本。
 * - 最外層的「專案摘要列」（只有一個第一層摘要時）會拿掉，下一層當成「階段」。
 *
 * 跨版本的任務對應（重要限制）
 * - 案例的「任務 NN」是 MS Project 的「列號」，版本之間只要插入或刪除一列就會錯位，不能拿來對應。
 * - 所以改用「大綱位置」對應：第 2 個階段底下第 3 個子任務 → 代號 2.3。
 *   版本之間在同一層插入或刪除任務時，該層後面的任務會對錯。
 * - 只挑版本之間結構相近的專案（K、L、P、Q、R、Z）做多版本比較；B、C、D、J、O 的版本之間結構差異太大
 *   （看起來是不同排程），不拿來比較。單一版本的專案（I、M、T、W、Y）當「沒有上次檢討」的例子。
 * - 階段名稱與 F/A、C/A 內容都是假的（階段名依順序套用泛用名稱，和真實內容無關）。
 */
import { buildReviewSnapshot, computeProjectReview } from '../calc';
import { addDays, diffDays, maxDate } from '../dates';
import { mergeImportedTasks } from '../import';
import type {
  CorrectiveAction,
  DateStr,
  DelayReason,
  DelayReasonCategory,
  ProjectScheduleDataset,
  ScheduleImportFile,
  ScheduleImportTask,
} from '../types';

import c09 from '../../schedule-engine/__fixtures__/case-09.json';
import c11 from '../../schedule-engine/__fixtures__/case-11.json';
import c12 from '../../schedule-engine/__fixtures__/case-12.json';
import c14 from '../../schedule-engine/__fixtures__/case-14.json';
import c24 from '../../schedule-engine/__fixtures__/case-24.json';
import c25 from '../../schedule-engine/__fixtures__/case-25.json';
import c26 from '../../schedule-engine/__fixtures__/case-26.json';
import c27 from '../../schedule-engine/__fixtures__/case-27.json';
import c28 from '../../schedule-engine/__fixtures__/case-28.json';
import c29 from '../../schedule-engine/__fixtures__/case-29.json';
import c30 from '../../schedule-engine/__fixtures__/case-30.json';
import c31 from '../../schedule-engine/__fixtures__/case-31.json';
import c32 from '../../schedule-engine/__fixtures__/case-32.json';
import c33 from '../../schedule-engine/__fixtures__/case-33.json';
import c34 from '../../schedule-engine/__fixtures__/case-34.json';
import c35 from '../../schedule-engine/__fixtures__/case-35.json';
import c37 from '../../schedule-engine/__fixtures__/case-37.json';
import c40 from '../../schedule-engine/__fixtures__/case-40.json';
import c45 from '../../schedule-engine/__fixtures__/case-45.json';
import c46 from '../../schedule-engine/__fixtures__/case-46.json';
import c47 from '../../schedule-engine/__fixtures__/case-47.json';
import c48 from '../../schedule-engine/__fixtures__/case-48.json';
import c49 from '../../schedule-engine/__fixtures__/case-49.json';
import c50 from '../../schedule-engine/__fixtures__/case-50.json';
import c51 from '../../schedule-engine/__fixtures__/case-51.json';
import c52 from '../../schedule-engine/__fixtures__/case-52.json';

// ── 案例格式（只取用到的欄位）───────────────────────────────

interface CaseTask {
  id: number;
  outlineLevel: number;
  parentId: number | null;
  summary: boolean;
  duration: number;
  actualStart: string | null;
  actualFinish: string | null;
  percentComplete: number | null;
  owner: string | null;
  name: string;
}
interface CaseFile {
  name: string;
  projectStart: string;
  tasks: CaseTask[];
  links: { pred: number; succ: number; type: string; lag: number }[];
  expected: Record<string, { id: number; start: string; finish: string; percent: number }>;
}

const asCase = (x: unknown) => x as CaseFile;
const day = (s: string | null | undefined): DateStr | null => (s ? s.slice(0, 10) : null);

/** 目前版本的「狀態日」：最後一筆實際開始／完成；都沒有就用專案開始日 */
function statusDate(c: CaseFile): DateStr {
  const ds = c.tasks.filter((t) => !t.summary).flatMap((t) => [day(t.actualStart), day(t.actualFinish)]);
  return maxDate(...ds) ?? day(c.projectStart)!;
}

const PHASE_NAMES = ['需求確認', '系統設計', '設備採購', '現場安裝', '系統測試', '試運轉', '教育訓練', '驗收結案', '保固移交', '文件整理'];

/** 案例 → 匯入格式：拿掉最外層專案摘要、用大綱位置當代號、日期平移 shift 天 */
export function caseToImportFile(c: CaseFile, shift: number): ScheduleImportFile {
  const roots = c.tasks.filter((t) => t.outlineLevel === 1);
  const dropRoot = roots.length === 1 && roots[0].summary ? roots[0].id : null;
  const level = (t: CaseTask) => (dropRoot !== null ? t.outlineLevel - 1 : t.outlineLevel);
  const parentOf = (t: CaseTask) => (t.parentId === dropRoot ? null : t.parentId);
  const exp = new Map(Object.values(c.expected).map((e) => [e.id, e]));
  const mv = (d: string | null | undefined) => (d ? addDays(day(d)!, shift) : null);

  const kids = new Map<number | null, CaseTask[]>();
  for (const t of c.tasks) {
    if (t.id === dropRoot) continue;
    const p = parentOf(t);
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p)!.push(t);
  }
  const path = new Map<number, string>();
  const out: ScheduleImportTask[] = [];
  const walk = (pid: number | null, prefix: string) => {
    (kids.get(pid) ?? []).forEach((t, i) => {
      const p = prefix ? `${prefix}.${i + 1}` : `${i + 1}`;
      path.set(t.id, p);
      const e = exp.get(t.id);
      const isPhase = level(t) === 1;
      out.push({
        id: p,
        parentId: pid === null ? null : path.get(pid)!,
        wbs: p,
        name: isPhase ? (t.duration === 0 ? '開案里程碑' : PHASE_NAMES[i % PHASE_NAMES.length]) : t.name,
        outlineLevel: level(t),
        isSummary: t.summary,
        durationDays: t.duration,
        start: mv(e?.start),
        finish: mv(e?.finish),
        actualStart: t.summary ? null : mv(t.actualStart),
        actualFinish: t.summary ? null : mv(t.actualFinish),
        percent: e?.percent ?? t.percentComplete ?? 0,
        owner: t.owner,
      });
      walk(t.id, p);
    });
  };
  walk(null, '');
  const links = c.links
    .filter((l) => path.has(l.pred) && path.has(l.succ))
    .map((l) => ({ predId: path.get(l.pred)!, succId: path.get(l.succ)!, type: l.type as 'FS', lagDays: l.lag }));
  return { format: 'ype-schedule', version: 1, projectName: c.name, tasks: out, links };
}

// ── 假 F/A、C/A ─────────────────────────────────────────

const FA_POOL: [DelayReasonCategory, string][] = [
  ['廠商/供應商', '廠商交期延後'],
  ['客戶端', '等待客戶停線排程'],
  ['內部作業', '測試問題修正'],
  ['需求變更', '客戶追加功能需求'],
  ['客戶端', '客戶場地尚未就緒'],
  ['廠商/供應商', '外包施工人力不足'],
  ['外部環境', '天候因素停工'],
  ['內部作業', '內部人力調度'],
  ['需求變更', '規格變更重新設計'],
  ['其他', '跨部門協調時間較長'],
];
const CA_POOL = [
  '每週與廠商確認交期，延誤即時升級',
  '提前與客戶確認停線時段',
  '增加測試人力，問題當週結案',
  '變更需求另開變更單評估',
  '現場條件先行確認再安排施工',
  '關鍵任務指定備援人員',
];

/** 依字串產生固定的假亂數（同一專案每次結果相同） */
function seeded(seed: string) {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h >>> 0) % 10000) / 10000;
  };
}

// ── 組一個專案 ───────────────────────────────────────────

interface DemoSpec {
  letter: string;
  versions: CaseFile[]; // v1 在前
  pm: string;
  client: string;
  /** 故意只說明部分延誤，畫面會出現「尚有 N 天未說明原因」 */
  partialFa: boolean;
  /** 目前版本狀態日距離展示今天幾天 */
  statusOffset: number;
  /** 開案版本用第幾版（0＝v1）。v1 和後面版本在中間插入了階段、位置對不上時才改 */
  baselineIndex?: number;
}

/** 第一層階段數（拿掉最外層專案摘要後） */
function phaseCount(c: CaseFile): number {
  return caseToImportFile(c, 0).tasks.filter((t) => t.outlineLevel === 1).length;
}

function buildProject(spec: DemoSpec, today: DateStr): ProjectScheduleDataset {
  const pid = `demo-${spec.letter.toLowerCase()}`;
  const rnd = seeded(pid);
  const v1 = spec.versions[spec.baselineIndex ?? 0];
  // 依狀態日排序找「目前」；「上次」＝比目前早、而且階段數和目前相同的最近一版（位置對應才可靠）
  const ordered = spec.versions
    .map((c, i) => ({ c, i, sd: statusDate(c) }))
    .sort((a, b) => (a.sd === b.sd ? a.i - b.i : a.sd < b.sd ? -1 : 1));
  const current = ordered[ordered.length - 1];
  const earlier = ordered.slice(0, -1).filter((o) => o.i >= (spec.baselineIndex ?? 0));
  const previous =
    [...earlier].reverse().find((o) => phaseCount(o.c) === phaseCount(current.c)) ?? earlier[earlier.length - 1] ?? null;
  const shift = diffDays(current.sd, addDays(today, -spec.statusOffset));

  const baselineFile = caseToImportFile(v1, shift);
  const currentFile = caseToImportFile(current.c, shift);
  const tasks = mergeImportedTasks(currentFile, [], (uid) => `${pid}-t${uid}`).tasks;

  const ds: ProjectScheduleDataset = {
    project: {
      id: pid,
      name: `展示專案 ${spec.letter}`,
      caseNumber: `DEMO-${spec.letter}`,
      responsiblePm: spec.pm,
      clientName: spec.client,
    },
    tasks,
    links: currentFile.links,
    baseline: {
      id: `${pid}-v1`,
      name: '開案版本',
      isBaseline: true,
      reason: '開案（展示假資料）',
      createdAt: `${baselineFile.tasks[0]?.start ?? today}T09:00:00Z`,
      createdBy: spec.pm,
      snapshot: baselineFile,
    },
    delayReasons: [],
    correctiveActions: [],
    reviews: [],
  };

  // 依目前延誤配假 F/A、C/A
  const view = computeProjectReview(ds, today);
  const fas: DelayReason[] = [];
  const cas: CorrectiveAction[] = [];
  let k = Math.floor(rnd() * FA_POOL.length);
  view.phases.forEach((ph, pi) => {
    const delay = ph.row.delayDays ?? 0;
    if (delay <= 0) return;
    // 掛在這個階段裡延誤最多的任務上（沒有子任務就掛在階段本身）
    const target =
      view.rows
        .filter((r) => r.phaseId === ph.row.task.id && r.isLeaf && (r.delayDays ?? 0) > 0)
        .sort((a, b) => (b.delayDays ?? 0) - (a.delayDays ?? 0))[0] ?? ph.row;
    const explain = spec.partialFa && pi % 2 === 0 ? Math.round(delay * (0.5 + rnd() * 0.25)) : delay;
    const parts = explain >= 10 && rnd() < 0.6 ? [Math.round(explain * (0.4 + rnd() * 0.3))] : [];
    parts.push(explain - parts.reduce((s, x) => s + x, 0));
    parts.forEach((days) => {
      const [category, description] = FA_POOL[k++ % FA_POOL.length];
      fas.push({
        id: `${pid}-fa${fas.length + 1}`,
        taskId: target.task.id,
        category,
        description,
        days,
        createdBy: spec.pm,
        createdAt: `${addDays(today, -40 + fas.length * 5)}T09:00:00Z`,
      });
    });
    const nCa = delay >= 30 ? 2 : 1;
    for (let j = 0; j < nCa; j++) {
      const statusCycle: CorrectiveAction['status'][] = ['done', 'in_progress', 'open'];
      const status = statusCycle[(cas.length + pi) % 3];
      cas.push({
        id: `${pid}-ca${cas.length + 1}`,
        phaseTaskId: ph.row.task.id,
        description: CA_POOL[(k + j) % CA_POOL.length],
        owner: j % 2 === 0 ? 'PMO' : '人員 X',
        dueDate: addDays(today, status === 'done' ? -7 - j * 3 : 7 + Math.floor(rnd() * 21)),
        status,
        actionItemId: null,
        createdBy: spec.pm,
        createdAt: `${addDays(today, -30 + cas.length * 4)}T09:00:00Z`,
      });
    }
  });
  ds.delayReasons = fas;
  ds.correctiveActions = cas;

  // 上次檢討：用次新版本的排程＋當時的 F/A、C/A（少最後一條 F/A 與 C/A，已完成的當時還在進行中）
  if (previous) {
    const prevDate = addDays(today, -4);
    const prevFile = caseToImportFile(previous.c, shift);
    const prevState: ProjectScheduleDataset = {
      ...ds,
      tasks: mergeImportedTasks(prevFile, [], (uid) => `${pid}-t${uid}`).tasks,
      links: prevFile.links,
      delayReasons: fas.length > 1 ? fas.slice(0, -1) : fas,
      correctiveActions: (cas.length > 1 ? cas.slice(0, -1) : cas).map((c) =>
        c.status === 'done' ? { ...c, status: 'in_progress' as const } : c,
      ),
      reviews: [],
    };
    ds.reviews = [
      {
        id: `${pid}-rv1`,
        reviewDate: prevDate,
        note: '週四檢討（展示假資料）',
        createdAt: `${prevDate}T10:00:00Z`,
        createdBy: spec.pm,
        snapshot: buildReviewSnapshot(prevState, prevDate),
      },
    ];
  }
  return ds;
}

/** 用軌道 A 案例組出的展示專案（K、L、P、Q、R、Z 多版本；I、M、T、W、Y 單一版本） */
export function buildCaseDemoDatasets(today: DateStr): ProjectScheduleDataset[] {
  const specs: DemoSpec[] = [
    { letter: 'K', versions: [c11, c48, c49, c50].map(asCase), pm: '人員 B', client: '客戶甲', partialFa: false, statusOffset: 3, baselineIndex: 2 },
    { letter: 'L', versions: [c12, c51, c52].map(asCase), pm: '人員 C', client: '客戶乙', partialFa: true, statusOffset: 5 },
    { letter: 'P', versions: [c24, c25, c26, c27].map(asCase), pm: '人員 A', client: '客戶甲', partialFa: false, statusOffset: 2 },
    { letter: 'Q', versions: [c28, c29, c30].map(asCase), pm: '人員 D', client: '客戶丙', partialFa: true, statusOffset: 6 },
    { letter: 'R', versions: [c31, c32, c33, c34, c35].map(asCase), pm: '人員 B', client: '客戶甲', partialFa: false, statusOffset: 4 },
    { letter: 'Z', versions: [c46, c47].map(asCase), pm: '人員 C', client: '客戶乙', partialFa: true, statusOffset: 8 },
    { letter: 'I', versions: [c09].map(asCase), pm: '人員 A', client: '客戶丙', partialFa: false, statusOffset: 5 },
    { letter: 'M', versions: [c14].map(asCase), pm: '人員 D', client: '客戶甲', partialFa: false, statusOffset: 3 },
    { letter: 'T', versions: [c37].map(asCase), pm: '人員 C', client: '客戶乙', partialFa: false, statusOffset: 10 },
    { letter: 'W', versions: [c40].map(asCase), pm: '人員 B', client: '客戶丙', partialFa: false, statusOffset: 2 },
    { letter: 'Y', versions: [c45].map(asCase), pm: '人員 A', client: '客戶甲', partialFa: true, statusOffset: 7 },
  ];
  return specs.map((s) => buildProject(s, today));
}
