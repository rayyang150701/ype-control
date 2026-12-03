/**
 * 計畫排程（規格 P2）的資料結構與編輯操作（純函式，伺服器、畫面、展示模式共用）。
 *
 * 一份計畫＝PlanDoc：專案開始日＋任務列（依畫面順序）＋相依。
 * - 任務用 uid（數字，不重複、不重用）識別；畫面上的「列號」只是目前順序，插入／移動後會變。
 *   前置任務在畫面上寫列號（3FS+2），存的是 uid，所以插入列之後相依不會跑掉（同 MS Project）。
 * - key＝寫進 sched_tasks.source_uid 的字串；鎖定後實際日期、F/A 都靠它對齊，不可改。
 * - 摘要任務不另外存：下一列層級比較深的就是摘要。
 * - 日期一律由排程引擎推算（plan-engine.ts），這裡不存開始／完成。
 */
import type { LinkType } from '@/lib/schedule-engine';
import { addDays, diffDays, isDateStr } from './dates';
import type { DateStr, ScheduleImportFile } from './types';
import type { PlanTemplate } from './templates';

export type PlanConstraint = 'ASAP' | 'SNET' | 'FNET';

export const PLAN_CONSTRAINT_LABELS: Record<PlanConstraint, string> = {
  ASAP: '越早越好',
  SNET: '不早於…開始',
  FNET: '不早於…完成',
};

export const LINK_TYPES: LinkType[] = ['FS', 'SS', 'FF', 'SF'];

export interface PlanTask {
  uid: number;
  key: string;
  name: string;
  /** 大綱層級，第一層＝1 */
  level: number;
  /** 工期（工作日）；0＝里程碑；摘要任務忽略 */
  duration: number;
  constraintType: PlanConstraint;
  constraintDate: DateStr | null;
  owner: string;
  note: string;
  /**
   * 匯入檔（MS Project XML）裡已記錄的實際進度。只在「鎖定為開案版本」時寫入實際進度一次，
   * 鎖定後就從計畫中移除（之後以「實際進度」頁的資料為準）。
   */
  actual?: PlanTaskActual;
}

export interface PlanTaskActual {
  start: DateStr | null;
  finish: DateStr | null;
  /** 0–100 */
  percent: number;
}

export interface PlanLink {
  pred: number;
  succ: number;
  type: LinkType;
  /** 延後（正）／提前（負），工作日 */
  lag: number;
}

export interface PlanDoc {
  format: 'ype-plan';
  version: 1;
  projectStart: DateStr;
  tasks: PlanTask[];
  links: PlanLink[];
  /** 下一個新任務的 uid */
  nextUid: number;
  /** 這份計畫怎麼來的（只做顯示） */
  source?: { kind: 'template' | 'copy' | 'blank'; label: string };
}

/** 專案的計畫排程狀態（sched_plans 一列） */
export interface PlanState {
  /** 編輯中的草稿 */
  draft: PlanDoc;
  /** 最後一次鎖定／另存新版本的內容；null＝還沒鎖定 */
  published: PlanDoc | null;
  updatedAt: string | null;
  updatedBy: string | null;
  publishedAt: string | null;
}

/** 另存新版本／複製時可選的來源 */
export interface PlanCopySource {
  projectId: string;
  label: string;
  plan: PlanDoc;
}

// ── 建立 ─────────────────────────────────────────────

export function newTask(uid: number, init: Partial<PlanTask> = {}): PlanTask {
  return {
    uid,
    // 系統建立的任務代號用 p 開頭，不會和 MS Project 匯入的數字 UID 撞到
    key: `p${uid}`,
    name: '',
    level: 1,
    duration: 1,
    constraintType: 'ASAP',
    constraintDate: null,
    owner: '',
    note: '',
    ...init,
  };
}

export function blankPlan(projectStart: DateStr): PlanDoc {
  return {
    format: 'ype-plan',
    version: 1,
    projectStart,
    tasks: [newTask(1, { name: '專案開案', duration: 0 })],
    links: [],
    nextUid: 2,
    source: { kind: 'blank', label: '空白開始' },
  };
}

export interface TemplateOptions {
  /** 勾選的選用區塊（例如 ['poc']） */
  options?: string[];
  /** 可複製區塊要建幾份（產線／廠區數），預設 1 */
  lines?: number;
  /** 複製區塊的名稱前綴，預設「產線」（也可以是「廠區」） */
  lineLabel?: string;
}

/**
 * 從範本建立計畫（範本格式見 templates.ts）。
 * 1. 沒勾的選用區塊整段不建立；原本接在它後面的任務改接它的前置（例如 sign：poc → start）。
 * 2. 可複製區塊：如果它是上層階段唯一的子任務，就把它提到第一層取代那個階段
 *    （階段的前置、後續都移到它身上），讓檢討頁每條產線各自一張階段卡、各自算延誤。
 * 3. 再依產線數複製（duplicateBlock），名稱「產線 1：施工與驗收階段」「產線 2：…」。
 */
export function planFromTemplate(tpl: PlanTemplate, projectStart: DateStr, opts: TemplateOptions = {}): PlanDoc {
  const chosen = new Set(opts.options ?? []);
  const src = tpl.tasks;
  const subEnd = (i: number) => {
    let j = i + 1;
    while (j < src.length && src[j].level > src[i].level) j++;
    return j;
  };

  // 1. 沒勾的選用區塊
  const removedBlockOf = new Map<string, number[]>(); // key → 區塊的列索引
  for (let i = 0; i < src.length; i++) {
    const t = src[i];
    if (t.optional && !chosen.has(t.optional)) {
      const rows = Array.from({ length: subEnd(i) - i }, (_, k) => i + k);
      for (const r of rows) removedBlockOf.set(src[r].key, rows);
    }
  }
  const predKey = (p: string | { key: string }) => (typeof p === 'string' ? p : p.key);
  /** 指到被移除區塊的前置 → 換成那個區塊從外面接進來的前置 */
  const resolve = (key: string, seen = new Set<string>()): string[] => {
    const block = removedBlockOf.get(key);
    if (!block) return [key];
    if (seen.has(key)) return [];
    seen.add(key);
    const inside = new Set(block.map((r) => src[r].key));
    const outs = block.flatMap((r) => (src[r].after ?? []).map(predKey).filter((k) => !inside.has(k)));
    return [...new Set(outs.flatMap((k) => resolve(k, seen)))];
  };

  const kept = src.map((t, i) => ({ t, i })).filter(({ t }) => !removedBlockOf.has(t.key));
  const uidOf = new Map<string, number>();
  kept.forEach(({ t }, n) => uidOf.set(t.key, n + 1));
  const tasks = kept.map(({ t }, n) =>
    newTask(n + 1, {
      name: t.name,
      level: t.level,
      duration: t.duration,
      owner: t.owner ?? '',
      note: [t.note, t.range ? `參考 ${t.range} 天` : ''].filter(Boolean).join('；'),
    }),
  );
  const links: PlanLink[] = [];
  for (const { t } of kept) {
    for (const p of t.after ?? []) {
      const type = typeof p === 'string' ? 'FS' : p.type ?? 'FS';
      const lag = typeof p === 'string' ? 0 : p.lag ?? 0;
      for (const k of resolve(predKey(p))) {
        const pred = uidOf.get(k);
        if (pred === undefined) throw new Error(`範本「${tpl.name}」的「${t.name}」前置任務 ${k} 不存在`);
        links.push({ pred, succ: uidOf.get(t.key)!, type, lag });
      }
    }
  }
  let doc = normalizePlan({
    format: 'ype-plan',
    version: 1,
    projectStart,
    tasks,
    links,
    nextUid: tasks.length + 1,
    source: { kind: 'template', label: tpl.name },
  });

  // 2.＋3. 可複製區塊
  const lines = Math.max(1, Math.min(50, Math.floor(opts.lines ?? 1)));
  const label = (opts.lineLabel || '產線').trim() || '產線';
  for (const { t } of kept.filter(({ t }) => t.repeatable)) {
    const uid = uidOf.get(t.key)!;
    doc = liftSoleChild(doc, uid);
    if (lines > 1) {
      for (let n = 1; n < lines; n++) {
        const i = doc.tasks.findIndex((x) => x.uid === uid);
        doc = duplicateBlock(doc, i, label);
      }
    }
    // 名稱還是範本佔位字「＜…＞」（沒有被提到第一層）→ 改成「產線 1」
    const i = doc.tasks.findIndex((x) => x.uid === uid);
    if (/^＜.*＞$/.test(doc.tasks[i].name)) doc = updateTask(doc, uid, { name: `${label} 1` });
  }
  return normalizePlan({ ...doc, source: { kind: 'template', label: tpl.name } });
}

/**
 * 如果 uid 這一列是上層摘要唯一的子任務（含它底下的子任務）：拿掉上層摘要、這一段往左一層，
 * 上層的名稱、前置、後續都移到這一列。不是唯一子任務就不動。
 */
function liftSoleChild(doc: PlanDoc, uid: number): PlanDoc {
  const i = doc.tasks.findIndex((t) => t.uid === uid);
  const p = parentIndex(doc.tasks, i);
  if (p < 0 || p !== i - 1 || subtreeEnd(doc.tasks, p) !== subtreeEnd(doc.tasks, i)) return doc;
  const parent = doc.tasks[p];
  const end = subtreeEnd(doc.tasks, i);
  const tasks = [
    ...doc.tasks.slice(0, p),
    ...doc.tasks.slice(i, end).map((t, k) => ({ ...t, level: t.level - 1, ...(k === 0 ? { name: parent.name } : {}) })),
    ...doc.tasks.slice(end),
  ];
  const links = doc.links.map((l) => ({
    ...l,
    pred: l.pred === parent.uid ? uid : l.pred,
    succ: l.succ === parent.uid ? uid : l.succ,
  }));
  return normalizePlan({ ...doc, tasks, links });
}

// ── 產線／廠區區塊 ─────────────────────────────────────────

const LINE_NAME_RE = /^(\S+?) ?(\d+)：(.+)$/;

/** 「產線 2：施工與驗收階段」→ { label: '產線', n: 2, base: '施工與驗收階段' } */
export function parseLineName(name: string): { label: string; n: number; base: string } | null {
  const m = LINE_NAME_RE.exec(name);
  return m ? { label: m[1], n: Number(m[2]), base: m[3] } : null;
}

/**
 * 複製第 i 列（連同子任務），例如再加一條產線：
 * - 名稱：原本沒有產線代號 → 原本的改成「產線 1：名稱」、新的是「產線 2：名稱」；已經有 → 新的用下一個號碼。
 * - 新的區塊放在同名區塊的最後面。
 * - 相依：區塊內部的照抄；外面接進來的（前置）每一份都接；從區塊接出去的（後續）每一份都接，
 *   所以後續任務會等全部份數完成。
 * - 已填的實際日期不會複製（新任務有新的代號）。
 */
export function duplicateBlock(doc: PlanDoc, i: number, label = '產線'): PlanDoc {
  const src = doc.tasks;
  const top = src[i];
  if (!top) return doc;
  const end = subtreeEnd(src, i);
  const parsed = parseLineName(top.name);
  const lab = parsed?.label ?? label;
  const base = parsed?.base ?? top.name;
  const tasks = [...src];
  if (!parsed) tasks[i] = { ...top, name: `${lab} 1：${base}` };

  // 同一層、同一個上層底下，同名的區塊
  const p = parentIndex(src, i);
  const sameGroup = (k: number) => {
    const x = parseLineName(tasks[k].name);
    return tasks[k].level === top.level && parentIndex(tasks, k) === p && !!x && x.base === base && x.label === lab;
  };
  let maxN = 0;
  for (let k = p + 1; k < (p >= 0 ? subtreeEnd(tasks, p) : tasks.length); k++) {
    if (sameGroup(k)) maxN = Math.max(maxN, parseLineName(tasks[k].name)!.n);
  }
  let at = end;
  while (at < tasks.length && sameGroup(at)) at = subtreeEnd(tasks, at);

  let next = doc.nextUid;
  const map = new Map<number, number>();
  const copies = tasks.slice(i, end).map((t, k) => {
    const uid = next++;
    map.set(t.uid, uid);
    return { ...t, uid, key: `p${uid}`, name: k === 0 ? `${lab} ${maxN + 1}：${base}` : t.name };
  });
  const inBlock = (u: number) => map.has(u);
  const extra: PlanLink[] = [];
  for (const l of doc.links) {
    if (inBlock(l.pred) || inBlock(l.succ)) {
      extra.push({ ...l, pred: map.get(l.pred) ?? l.pred, succ: map.get(l.succ) ?? l.succ });
    }
  }
  return normalizePlan({
    ...doc,
    tasks: [...tasks.slice(0, at), ...copies, ...tasks.slice(at)],
    links: [...doc.links, ...extra],
    nextUid: next,
  });
}

/**
 * 複製別的計畫：任務、相依照抄；限制日期依「新舊專案開始日的差」平移。
 * key 沿用（不同專案之間不衝突）。
 */
export function copyPlan(src: PlanDoc, projectStart: DateStr, label: string): PlanDoc {
  const shift = isDateStr(src.projectStart) ? diffDays(src.projectStart, projectStart) : 0;
  return normalizePlan({
    ...src,
    projectStart,
    tasks: src.tasks.map((t) => ({
      ...t,
      constraintDate: t.constraintDate && shift ? addDays(t.constraintDate, shift) : t.constraintDate,
    })),
    links: src.links.map((l) => ({ ...l })),
    source: { kind: 'copy', label },
  });
}

/**
 * 匯入檔（MS Project 轉出的 JSON、或版本快照）→ 計畫。
 * - 層級 < 1 的列（專案摘要列）略過。
 * - 工期四捨五入成整數工作日。
 * - 沒有前置任務、但原本不是在專案開始就開工的任務：加「不早於…開始」限制，
 *   日期＝新開始日＋原本相對專案開始的日曆天，保持原本的形狀。
 */
export function planFromImportFile(
  file: ScheduleImportFile,
  projectStart: DateStr,
  label: string,
  opts: { withActuals?: boolean } = {},
): PlanDoc {
  const kept = file.tasks.filter((t) => t.outlineLevel >= 1);
  const numeric = kept.every((t) => /^\d{1,9}$/.test(t.id));
  const uidOf = new Map<string, number>();
  kept.forEach((t, i) => uidOf.set(t.id, numeric ? Number(t.id) : i + 1));
  const origStart = kept
    .map((t) => t.start)
    .filter((d): d is string => !!d && isDateStr(d))
    .sort()[0];

  const links: PlanLink[] = file.links
    .filter((l) => uidOf.has(l.predId) && uidOf.has(l.succId))
    .map((l) => ({ pred: uidOf.get(l.predId)!, succ: uidOf.get(l.succId)!, type: l.type, lag: Math.round(l.lagDays ?? 0) }));
  const hasPred = new Set(links.map((l) => l.succ));

  const tasks: PlanTask[] = kept.map((t, i) => {
    const uid = uidOf.get(t.id)!;
    const summary = i + 1 < kept.length && kept[i + 1].outlineLevel > t.outlineLevel;
    let constraintType: PlanConstraint = 'ASAP';
    let constraintDate: DateStr | null = null;
    if (!summary && !hasPred.has(uid) && origStart && t.start && isDateStr(t.start) && t.start > origStart) {
      constraintType = 'SNET';
      constraintDate = addDays(projectStart, diffDays(origStart, t.start));
    }
    const task = newTask(uid, {
      key: t.id,
      name: t.name,
      level: t.outlineLevel,
      duration: summary ? 0 : Math.max(0, Math.round(t.durationDays)),
      constraintType,
      constraintDate,
      owner: t.owner ?? '',
    });
    // 摘要任務的實際進度由子任務彙整，只帶入一般任務
    if (opts.withActuals && !summary && (t.actualStart || t.actualFinish || (t.percent ?? 0) > 0)) {
      task.actual = {
        start: t.actualStart ?? null,
        finish: t.actualFinish ?? null,
        percent: t.actualFinish ? 100 : Math.max(0, Math.min(100, Math.round(t.percent ?? 0))),
      };
    }
    return task;
  });
  const maxUid = tasks.reduce((m, t) => Math.max(m, t.uid), 0);
  return normalizePlan({
    format: 'ype-plan',
    version: 1,
    projectStart,
    tasks,
    links,
    nextUid: maxUid + 1,
    source: { kind: 'copy', label },
  });
}

/**
 * 專案已經有匯入的排程時，新計畫的任務代號不可和既有任務撞到
 * （撞到的話鎖定後會沿用到別的任務的實際日期）。撞到的改成 p{uid}（必要時再加序號）。
 */
export function ensureFreshKeys(doc: PlanDoc, taken: Iterable<string>): PlanDoc {
  const used = new Set(taken);
  if (!used.size) return doc;
  const tasks = doc.tasks.map((t) => {
    if (!used.has(t.key)) {
      used.add(t.key);
      return t;
    }
    let key = `p${t.uid}`;
    for (let n = 2; used.has(key); n++) key = `p${t.uid}-${n}`;
    used.add(key);
    return { ...t, key };
  });
  return { ...doc, tasks };
}

// ── 結構 ─────────────────────────────────────────────

export function isSummaryAt(tasks: PlanTask[], i: number): boolean {
  return i + 1 < tasks.length && tasks[i + 1].level > tasks[i].level;
}

/** 第 i 列（含底下子任務）結束的位置（不含） */
export function subtreeEnd(tasks: PlanTask[], i: number): number {
  let j = i + 1;
  while (j < tasks.length && tasks[j].level > tasks[i].level) j++;
  return j;
}

export function parentIndex(tasks: PlanTask[], i: number): number {
  for (let k = i - 1; k >= 0; k--) if (tasks[k].level < tasks[i].level) return k;
  return -1;
}

/** 大綱編號 1、1.1、1.2.1… */
export function wbsNumbers(tasks: PlanTask[]): string[] {
  const counters: number[] = [];
  return tasks.map((t) => {
    counters.length = t.level;
    counters[t.level - 1] = (counters[t.level - 1] ?? 0) + 1;
    for (let k = 0; k < t.level - 1; k++) if (!counters[k]) counters[k] = 1;
    return counters.slice(0, t.level).join('.');
  });
}

/** 祖先 uid（由近到遠） */
function ancestorsOf(tasks: PlanTask[], i: number): number[] {
  const out: number[] = [];
  for (let p = parentIndex(tasks, i); p >= 0; p = parentIndex(tasks, p)) out.push(tasks[p].uid);
  return out;
}

/**
 * 整理：第一列層級＝1、每列最多比上一列深一層；
 * 刪掉指到不存在任務、自己接自己、重複、或摘要與自己子任務之間的相依（MS Project 也不允許）。
 */
export function normalizePlan(doc: PlanDoc): PlanDoc {
  const tasks = doc.tasks.map((t) => ({ ...t }));
  tasks.forEach((t, i) => {
    const max = i === 0 ? 1 : tasks[i - 1].level + 1;
    t.level = Math.max(1, Math.min(t.level, max));
  });
  const idx = new Map(tasks.map((t, i) => [t.uid, i]));
  const anc = new Map(tasks.map((t, i) => [t.uid, new Set(ancestorsOf(tasks, i))]));
  const seen = new Set<string>();
  const links = doc.links.filter((l) => {
    if (!idx.has(l.pred) || !idx.has(l.succ) || l.pred === l.succ) return false;
    if (anc.get(l.succ)!.has(l.pred) || anc.get(l.pred)!.has(l.succ)) return false;
    const k = `${l.pred}-${l.succ}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const maxUid = tasks.reduce((m, t) => Math.max(m, t.uid), 0);
  return { ...doc, tasks, links, nextUid: Math.max(doc.nextUid, maxUid + 1) };
}

/** 在第 index 列之前插入新任務（index＝tasks.length 表示加在最後），層級同該列（或最後一列） */
export function insertTask(doc: PlanDoc, index: number, init: Partial<PlanTask> = {}): PlanDoc {
  const at = Math.max(0, Math.min(index, doc.tasks.length));
  const ref = doc.tasks[at] ?? doc.tasks[doc.tasks.length - 1];
  const t = newTask(doc.nextUid, { name: '新任務', level: ref?.level ?? 1, ...init });
  const tasks = [...doc.tasks.slice(0, at), t, ...doc.tasks.slice(at)];
  return normalizePlan({ ...doc, tasks, nextUid: doc.nextUid + 1 });
}

/** 刪除第 i 列與它底下的子任務 */
export function deleteTask(doc: PlanDoc, i: number): PlanDoc {
  const end = subtreeEnd(doc.tasks, i);
  const removed = new Set(doc.tasks.slice(i, end).map((t) => t.uid));
  return normalizePlan({
    ...doc,
    tasks: [...doc.tasks.slice(0, i), ...doc.tasks.slice(end)],
    links: doc.links.filter((l) => !removed.has(l.pred) && !removed.has(l.succ)),
  });
}

export function canIndent(tasks: PlanTask[], i: number): boolean {
  return i > 0 && tasks[i - 1].level >= tasks[i].level;
}

export function canOutdent(tasks: PlanTask[], i: number): boolean {
  return tasks[i]?.level > 1;
}

function shiftLevels(doc: PlanDoc, i: number, delta: number): PlanDoc {
  const end = subtreeEnd(doc.tasks, i);
  const tasks = doc.tasks.map((t, k) => (k >= i && k < end ? { ...t, level: t.level + delta } : t));
  return normalizePlan({ ...doc, tasks });
}

/**
 * 一般任務因為底下多了子任務而變成摘要時，摘要的工期改由子任務決定，原本的工期、限制、前置任務就不會再計算，
 * 後面相依它的任務會整串往前移。為避免這種情況，自動把它原本的工作移到第一個子任務「○○（原工項）」：
 * - 子任務沿用原本的工期、限制、實際進度，以及原本的任務代號（key），開案版本日期、實際進度、F/A 都跟著它；
 * - 指向它的前置任務改指向子任務；它指向後續任務的相依留在摘要（摘要完成＝子任務最晚完成）；
 * - 摘要本身換新代號。
 * 原本沒有工作內容（工期 ≤ 1 天、無限制、無相依、無實際進度，例如剛新增還沒設定的任務）不處理。
 */
function keepWorkOfNewSummaries(before: PlanDoc, after: PlanDoc): PlanDoc {
  const wasLeaf = new Set(before.tasks.filter((_, k) => !isSummaryAt(before.tasks, k)).map((t) => t.uid));
  let tasks = after.tasks.map((t) => ({ ...t }));
  let links = after.links.map((l) => ({ ...l }));
  let nextUid = after.nextUid;
  const keys = new Set(tasks.map((t) => t.key));
  const freshKey = (base: string) => {
    let k = base;
    let n = 2;
    while (keys.has(k)) k = `${base}-${n++}`;
    keys.add(k);
    return k;
  };
  for (let i = 0; i < tasks.length; i++) {
    const t = tasks[i];
    if (!wasLeaf.has(t.uid) || !isSummaryAt(tasks, i)) continue;
    // 剛新增、還沒設定的任務（預設工期 1 天、無限制、無相依）視為沒有工作內容
    const hasWork =
      t.duration > 1 ||
      t.constraintType !== 'ASAP' ||
      !!t.actual ||
      links.some((l) => l.succ === t.uid || l.pred === t.uid);
    if (!hasWork) continue;
    const childUid = nextUid++;
    const child: PlanTask = {
      ...t,
      uid: childUid,
      key: t.key,
      name: `${t.name}（原工項）`,
      level: t.level + 1,
    };
    const parent: PlanTask = {
      ...t,
      key: freshKey(`p${childUid}s`),
      duration: 0,
      constraintType: 'ASAP',
      constraintDate: null,
    };
    delete parent.actual;
    tasks = [...tasks.slice(0, i), parent, child, ...tasks.slice(i + 1)];
    links = links.map((l) => (l.succ === t.uid ? { ...l, succ: childUid } : l));
    i++; // 跳過剛插入的子任務
  }
  return normalizePlan({ ...after, tasks, links, nextUid });
}

/** 降級（往右縮排）：連同子任務 */
export function indentTask(doc: PlanDoc, i: number): PlanDoc {
  return canIndent(doc.tasks, i) ? keepWorkOfNewSummaries(doc, shiftLevels(doc, i, 1)) : doc;
}

/** 升級（往左）：連同子任務；原本排在它後面的同層任務會變成它的子任務（同 MS Project） */
export function outdentTask(doc: PlanDoc, i: number): PlanDoc {
  return canOutdent(doc.tasks, i) ? keepWorkOfNewSummaries(doc, shiftLevels(doc, i, -1)) : doc;
}

function prevSiblingStart(tasks: PlanTask[], i: number): number {
  for (let k = i - 1; k >= 0; k--) {
    if (tasks[k].level < tasks[i].level) return -1;
    if (tasks[k].level === tasks[i].level) return k;
  }
  return -1;
}

export function canMoveUp(tasks: PlanTask[], i: number): boolean {
  return prevSiblingStart(tasks, i) >= 0;
}

export function canMoveDown(tasks: PlanTask[], i: number): boolean {
  const end = subtreeEnd(tasks, i);
  return end < tasks.length && tasks[end].level === tasks[i].level;
}

/** 和上一個同層任務（連同子任務）交換位置 */
export function moveTaskUp(doc: PlanDoc, i: number): PlanDoc {
  const k = prevSiblingStart(doc.tasks, i);
  if (k < 0) return doc;
  const end = subtreeEnd(doc.tasks, i);
  const t = doc.tasks;
  return normalizePlan({ ...doc, tasks: [...t.slice(0, k), ...t.slice(i, end), ...t.slice(k, i), ...t.slice(end)] });
}

/** 和下一個同層任務（連同子任務）交換位置 */
export function moveTaskDown(doc: PlanDoc, i: number): PlanDoc {
  if (!canMoveDown(doc.tasks, i)) return doc;
  const end = subtreeEnd(doc.tasks, i);
  const end2 = subtreeEnd(doc.tasks, end);
  const t = doc.tasks;
  return normalizePlan({ ...doc, tasks: [...t.slice(0, i), ...t.slice(end, end2), ...t.slice(i, end), ...t.slice(end2)] });
}

export function updateTask(doc: PlanDoc, uid: number, patch: Partial<Omit<PlanTask, 'uid' | 'key' | 'level'>>): PlanDoc {
  return { ...doc, tasks: doc.tasks.map((t) => (t.uid === uid ? { ...t, ...patch } : t)) };
}

// ── 前置任務文字 ─────────────────────────────────────────

export interface PredItem {
  row: number;
  type: LinkType;
  lag: number;
}

export type PredParse = { ok: true; items: PredItem[] } | { ok: false; errors: string[] };

const PRED_RE = /^(\d+)\s*(FS|SS|FF|SF)?\s*(?:([+-])\s*(\d+)\s*(?:d|days?|天|工作天|工作日)?)?$/i;

/**
 * 解析「3FS+2, 5SS, 7」。分隔：逗號、頓號、分號、空白。
 * 只寫列號＝完成後才開始（FS）；延後／提前單位是工作日。
 */
export function parsePredecessors(text: string, rowCount: number, selfRow: number): PredParse {
  const norm = text
    .replace(/[＋]/g, '+')
    .replace(/[－−]/g, '-')
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .trim();
  if (!norm) return { ok: true, items: [] };
  // 先把一個相依裡的空白去掉（「2 SF + 3 天」），避免被當成分隔
  const tokens = norm
    .replace(/\s*([+-])\s*/g, '$1')
    .replace(/(\d)\s+(FS|SS|FF|SF)/gi, '$1$2')
    .replace(/(\d)\s+(工作天|工作日|天|days?\b|d\b)/gi, '$1$2')
    .split(/[,，、;；\s]+/)
    .filter(Boolean);
  const items: PredItem[] = [];
  const errors: string[] = [];
  for (const tok of tokens) {
    const m = PRED_RE.exec(tok);
    if (!m) {
      errors.push(`看不懂「${tok}」（寫法例：3、3FS+2、5SS、4FF-1）`);
      continue;
    }
    const row = Number(m[1]);
    const type = (m[2]?.toUpperCase() ?? 'FS') as LinkType;
    const lag = m[4] ? (m[3] === '-' ? -1 : 1) * Number(m[4]) : 0;
    if (row < 1 || row > rowCount) errors.push(`沒有第 ${row} 列`);
    else if (row === selfRow) errors.push('不能把自己設為前置任務');
    else if (items.some((x) => x.row === row)) errors.push(`第 ${row} 列重複`);
    else if (Math.abs(lag) > 3650) errors.push('延後天數太大');
    else items.push({ row, type, lag });
  }
  return errors.length ? { ok: false, errors } : { ok: true, items };
}

/** 單一相依的寫法：FS 且沒有延後只寫列號（同 MS Project） */
export function formatPredItem(row: number, type: LinkType, lag: number): string {
  const lagText = lag > 0 ? `+${lag}` : lag < 0 ? `${lag}` : '';
  return type === 'FS' && !lag ? `${row}` : `${row}${type}${lagText}`;
}

/** 某任務的前置任務文字（依列號排序） */
export function predecessorText(doc: PlanDoc, uid: number): string {
  const rowOf = new Map(doc.tasks.map((t, i) => [t.uid, i + 1]));
  return doc.links
    .filter((l) => l.succ === uid && rowOf.has(l.pred))
    .map((l) => ({ row: rowOf.get(l.pred)!, l }))
    .sort((a, b) => a.row - b.row)
    .map(({ row, l }) => formatPredItem(row, l.type, l.lag))
    .join(', ');
}

/** 換掉某任務的全部前置任務（items 用列號） */
export function setPredecessors(doc: PlanDoc, uid: number, items: PredItem[]): PlanDoc {
  const links = doc.links.filter((l) => l.succ !== uid);
  for (const it of items) {
    const pred = doc.tasks[it.row - 1];
    if (pred) links.push({ pred: pred.uid, succ: uid, type: it.type, lag: it.lag });
  }
  return { ...doc, links };
}

/** 兩份計畫內容是否相同（不比來源說明） */
export function samePlan(a: PlanDoc | null | undefined, b: PlanDoc | null | undefined): boolean {
  if (!a || !b) return a === b;
  const strip = (d: PlanDoc) => JSON.stringify({ s: d.projectStart, t: d.tasks, l: d.links });
  return strip(a) === strip(b);
}

/** 移除計畫中匯入時帶入的實際進度（鎖定後保存的計畫不再帶著它） */
export function stripPlanActuals(doc: PlanDoc): PlanDoc {
  if (!doc.tasks.some((t) => t.actual)) return doc;
  return {
    ...doc,
    tasks: doc.tasks.map((t) => {
      if (!t.actual) return t;
      const { actual: _drop, ...rest } = t;
      return rest;
    }),
  };
}

/** 計畫中有幾個任務帶著匯入的實際進度 */
export function countPlanActuals(doc: PlanDoc): number {
  return doc.tasks.filter((t) => t.actual).length;
}
