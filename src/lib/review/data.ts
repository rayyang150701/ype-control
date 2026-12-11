/**
 * 檢討會資料讀取（只給 Server Component 與 src/lib/review/actions.ts 用）。
 *
 * 資料表（supabase/migrations/create_sched_review_tables.sql）還沒建立、
 * 或沒有設定 Supabase 連線時，自動改用去識別化樣本（展示模式），絕不寫入資料庫。
 */
import { getSessionAccess } from '@/lib/module-access-server';
import { createClient } from '@/lib/supabase/server';
import { getAllProjectsForInternal, getHolidays, getProjectInfoForReview, getUsers } from '@/lib/actions';
import { DEFAULT_TAIWAN_HOLIDAYS } from '@/lib/calendar-helper';
import { isResponsiblePerson } from './permissions';
import { buildDemoDatasets } from './__fixtures__/demo-data';
import { toDateStr } from './dates';
import { planFromImportFile, type PlanCopySource, type PlanDoc, type PlanState } from './plan';
import { calendarFromHolidays, type CalendarHoliday } from './plan-engine';
import type {
  CorrectiveAction,
  CorrectiveActionStatus,
  DelayReason,
  ProjectScheduleDataset,
  ReviewDataMode,
  ReviewProjectInfo,
  ReviewRecord,
  ScheduleImportFile,
  SchedTask,
  SchedVersion,
} from './types';

export interface ReviewLoadResult<T> {
  mode: ReviewDataMode;
  data: T;
  notice?: string;
}

export class SchedTablesMissingError extends Error {
  constructor() {
    super('排程資料表尚未建立');
  }
}

export function isMissingTableError(err: any): boolean {
  if (!err) return false;
  return (
    err.code === '42P01' ||
    err.code === 'PGRST205' ||
    /relation .* does not exist|could not find the table/i.test(String(err.message || ''))
  );
}

export function supabaseConfigured(): boolean {
  return !!process.env.NEXT_PUBLIC_SUPABASE_URL && !!(process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

const DEMO_NOTICE_NO_DB = '目前沒有設定資料庫連線。以下全部是展示用的假資料（專案、日期、延誤原因、對策都是假的），修改只存在這個瀏覽器分頁。';
const DEMO_NOTICE_NO_TABLE = '排程資料表尚未建立（請套用 supabase/migrations/create_sched_review_tables.sql）。以下全部是展示用的假資料，不會寫入資料庫。';
const DEMO_NOTICE_FORCED = '展示模式（假資料）：以下專案、日期、延誤原因、對策都是測試用的假資料，修改只存在這個瀏覽器分頁，不會寫入資料庫。';

// ── 資料列 → 型別 ─────────────────────────────────────────

function mapTask(r: any): SchedTask {
  return {
    id: r.id,
    uid: r.source_uid,
    parentUid: r.parent_source_uid ?? null,
    sort: r.sort ?? 0,
    wbs: r.wbs ?? '',
    name: r.name,
    outlineLevel: r.outline_level ?? 1,
    isSummary: !!r.is_summary,
    durationDays: Number(r.duration_days ?? 0),
    start: toDateStr(r.calc_start),
    finish: toDateStr(r.calc_finish),
    actualStart: toDateStr(r.actual_start),
    actualFinish: toDateStr(r.actual_finish),
    forecastFinish: toDateStr(r.forecast_finish),
    percent: Number(r.percent ?? 0),
    owner: r.owner ?? '',
    updatedAt: r.updated_at ?? null,
    updatedBy: r.updated_by ?? null,
  };
}

function mapVersion(r: any): SchedVersion {
  return {
    id: r.id,
    name: r.name,
    isBaseline: !!r.is_baseline,
    reason: r.reason ?? '',
    createdAt: r.created_at,
    createdBy: r.created_by ?? null,
    snapshot: r.snapshot,
  };
}

function mapFa(r: any): DelayReason {
  return {
    id: r.id,
    taskId: r.task_id,
    category: r.category,
    description: r.description,
    days: r.days ?? 0,
    createdBy: r.created_by ?? null,
    createdAt: r.created_at,
  };
}

function mapCa(r: any): CorrectiveAction {
  return {
    id: r.id,
    phaseTaskId: r.phase_task_id,
    description: r.description,
    owner: r.owner ?? '',
    dueDate: toDateStr(r.due_date),
    status: r.status as CorrectiveActionStatus,
    actionItemId: r.action_item_id ?? null,
    createdBy: r.created_by ?? null,
    createdAt: r.created_at,
  };
}

function mapReview(r: any): ReviewRecord {
  return {
    id: r.id,
    reviewDate: toDateStr(r.review_date) ?? '',
    note: r.note ?? '',
    createdAt: r.created_at,
    createdBy: r.created_by ?? null,
    snapshot: r.snapshot,
  };
}

function mapPlan(r: any): PlanState {
  return {
    draft: r.plan as PlanDoc,
    published: (r.published_plan as PlanDoc) ?? null,
    updatedAt: r.updated_at ?? null,
    updatedBy: r.updated_by ?? null,
    publishedAt: r.published_at ?? null,
  };
}

/** 待辦狀態 → C/A 狀態（C/A 轉成待辦後，以待辦狀態為準） */
function caStatusFromActionItem(status: string | null | undefined): CorrectiveActionStatus | null {
  switch (status) {
    case 'completed':
      return 'done';
    case 'in_progress':
    case 'blocked':
      return 'in_progress';
    case 'pending':
      return 'open';
    default:
      return null;
  }
}

// ── 讀取 ──────────────────────────────────────────────

/** Supabase 單次最多回 1000 筆，分頁讀完 */
async function fetchAll(table: string, select: string, apply: (q: any) => any): Promise<any[]> {
  const supabase = createClient();
  const pageSize = 1000;
  const out: any[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await apply(supabase.from(table).select(select)).range(from, from + pageSize - 1);
    if (error) {
      if (isMissingTableError(error)) throw new SchedTablesMissingError();
      throw error;
    }
    out.push(...(data ?? []));
    if (!data || data.length < pageSize) break;
  }
  return out;
}

/** 讀取多個專案的檢討資料（projectIds 為空陣列時回傳空） */
export async function loadDatasetsFromDb(projects: ReviewProjectInfo[]): Promise<ProjectScheduleDataset[]> {
  if (!projects.length) return [];
  const ids = projects.map((p) => p.id);
  const inIds = (q: any) => q.in('project_id', ids);
  const [tasks, versions, fas, cas, reviews, plans, linkRows] = await Promise.all([
    fetchAll('sched_tasks', '*', (q) => inIds(q).is('archived_at', null).order('sort', { ascending: true })),
    fetchAll('sched_versions', '*', (q) => inIds(q).order('created_at', { ascending: true })),
    fetchAll('sched_delay_reasons', '*', (q) => inIds(q).order('created_at', { ascending: true })),
    fetchAll('sched_corrective_actions', '*', (q) => inIds(q).order('created_at', { ascending: true })),
    fetchAll('sched_reviews', '*', (q) => inIds(q).order('created_at', { ascending: false })),
    // 計畫排程是後來加的資料表（create_sched_plan_tables.sql）；還沒建立時不影響檢討頁
    fetchAll('sched_plans', '*', inIds).catch((e) => {
      if (e instanceof SchedTablesMissingError) return null;
      throw e;
    }),
    fetchAll('sched_links', 'project_id, pred_source_uid, succ_source_uid, link_type, lag_days', inIds).catch((e) => {
      if (e instanceof SchedTablesMissingError) return [];
      throw e;
    }),
  ]);
  // 工作日曆（公司假日＋補班），讓「自動順延」和計畫排程用同一份日曆
  const calendar = calendarFromHolidays(await getHolidays());

  // C/A 已轉待辦 → 讀待辦狀態
  const actionItemIds = cas.map((c) => c.action_item_id).filter(Boolean);
  const linkedDates = new Map<string,string | null>();
  const actionStatus = new Map<string, string>();
  if (actionItemIds.length) {
    const supabase = createClient();
    const { data } = await supabase.from('project_action_items').select('id, status, due_date').in('id', actionItemIds);
    for (const a of data ?? []) {
      actionStatus.set(a.id, a.status);
      linkedDates.set(a.id, toDateStr(a.due_date));
    }
  }

  const group = <T,>(rows: any[], map: (r: any) => T) => {
    const m = new Map<string, T[]>();
    for (const r of rows) {
      if (!m.has(r.project_id)) m.set(r.project_id, []);
      m.get(r.project_id)!.push(map(r));
    }
    return m;
  };
  const tasksBy = group(tasks, mapTask);
  const faBy = group(fas, mapFa);
  const caBy = group(cas, (r) => {
    const c = mapCa(r);
    const linked = c.actionItemId ? caStatusFromActionItem(actionStatus.get(c.actionItemId)) : null;
    return linked ? { ...c, status: linked, linkedDue: linkedDates.get(c.actionItemId!) } : c;
  });
  const reviewBy = group(reviews, mapReview);
  const versionsBy = group(versions, mapVersion);
  const baselineBy = new Map<string, SchedVersion>();
  for (const [pid, list] of versionsBy) {
    const base = list.find((v) => v.isBaseline);
    if (base) baselineBy.set(pid, base);
  }
  const planBy = new Map((plans ?? []).map((r) => [r.project_id, mapPlan(r)]));
  const linksBy = group(linkRows, (r) => ({
    predId: r.pred_source_uid as string,
    succId: r.succ_source_uid as string,
    type: (r.link_type ?? 'FS') as 'FS' | 'SS' | 'FF' | 'SF',
    lagDays: Number(r.lag_days ?? 0),
  }));

  return projects.map((p) => ({
    project: p,
    tasks: tasksBy.get(p.id) ?? [],
    baseline: baselineBy.get(p.id) ?? null,
    versions: versionsBy.get(p.id) ?? [],
    delayReasons: faBy.get(p.id) ?? [],
    correctiveActions: caBy.get(p.id) ?? [],
    reviews: reviewBy.get(p.id) ?? [],
    links: linksBy.get(p.id) ?? [],
    calendar,
    // undefined＝計畫排程資料表尚未建立；null＝這個專案還沒有計畫
    ...(plans ? { plan: planBy.get(p.id) ?? null } : {}),
  }));
}

export async function loadDatasetFromDb(projectId: string): Promise<ProjectScheduleDataset | null> {
  const info = await getProjectInfoForReview(projectId);
  if (!info) return null;
  const [ds] = await loadDatasetsFromDb([info]);
  return ds ?? null;
}

function demoResult<T>(data: T, notice: string): ReviewLoadResult<T> {
  return { mode: 'demo', data, notice };
}

/** 多專案總表：已開案的進行中／暫緩／已結案專案（已結案預設於畫面隱藏，可勾選顯示） */
export async function loadReviewOverview(forceDemo: boolean): Promise<ReviewLoadResult<ProjectScheduleDataset[]>> {
  if (forceDemo) return demoResult(buildDemoDatasets(), DEMO_NOTICE_FORCED);
  if (!supabaseConfigured()) return demoResult(buildDemoDatasets(), DEMO_NOTICE_NO_DB);
  const access = await getSessionAccess();
  if (!access.ok || !access.isAdmin) return {mode:'live', data:[], notice:'請使用管理者帳號登入'};
  try {
    const [all, users] = await Promise.all([getAllProjectsForInternal(), getUsers()]);
    const accounts = users.filter((u) => u.status === 'active');
    const pmIsAccount = (pm: string) =>
      !pm || accounts.some((u) => isResponsiblePerson(pm, { displayName: u.displayName, email: u.email, username: u.username }));
    const projects: ReviewProjectInfo[] = all
      .filter(
        (p) =>
          p.projectCategory === '已開案' &&
          (p.internalStatus === 'in_progress' || p.internalStatus === 'on_hold' || p.internalStatus === 'completed'),
      )
      .map((p) => ({
        id: p.id,
        name: p.name,
        caseNumber: p.caseNumber || '',
        responsiblePm: p.responsiblePm || '',
        clientName: p.clientName || '',
        responsiblePmIsAccount: pmIsAccount(p.responsiblePm || ''),
        internalStatus:
          p.internalStatus === 'completed' || p.internalStatus === 'on_hold' || p.internalStatus === 'in_progress'
            ? p.internalStatus
            : 'in_progress',
      }));
    return { mode: 'live', data: await loadDatasetsFromDb(projects) };
  } catch (e) {
    if (e instanceof SchedTablesMissingError) return demoResult(buildDemoDatasets(), DEMO_NOTICE_NO_TABLE);
    throw e;
  }
}

/** 單一專案；展示模式用樣本 id（sample-a…） */
export async function loadProjectReview(
  projectId: string,
  forceDemo: boolean,
): Promise<ReviewLoadResult<ProjectScheduleDataset | null>> {
  const demoPick = (notice: string) =>
    demoResult(buildDemoDatasets().find((d) => d.project.id === projectId) ?? null, notice);
  if (forceDemo || projectId.startsWith('sample-')) return demoPick(DEMO_NOTICE_FORCED);
  if (!supabaseConfigured()) return demoPick(DEMO_NOTICE_NO_DB);
  const access = await getSessionAccess();
  if (!access.ok || !access.isAdmin) return {mode:'live', data:null, notice:'請使用管理者帳號登入'};
  try {
    return { mode: 'live', data: await loadDatasetFromDb(projectId) };
  } catch (e) {
    if (e instanceof SchedTablesMissingError) return demoPick(DEMO_NOTICE_NO_TABLE);
    throw e;
  }
}

// ── 計畫排程頁 ─────────────────────────────────────────────

export interface PlanPageData {
  dataset: ProjectScheduleDataset;
  /** 工作日曆用的假日（含「補班」類別） */
  holidays: CalendarHoliday[];
  /** 建立計畫時可複製的其他專案 */
  copySources: PlanCopySource[];
  /** 建立計畫時預設的專案開始日（專案的開案日，沒有就空白） */
  defaultStart: string | null;
}

const toHolidays = (hs: { date: string; name?: string; category?: string }[]): CalendarHoliday[] =>
  hs.map((h) => ({ date: h.date, name: h.name, category: h.category }));

/** 匯入檔裡最早的開始日（當作複製來源的專案開始日） */
function fileStart(file: ScheduleImportFile): string | null {
  const ds = file.tasks.map((t) => t.start).filter((d): d is string => !!d).sort();
  return ds[0] ?? null;
}

function sourceFromFile(projectId: string, label: string, file: ScheduleImportFile): PlanCopySource | null {
  if (file.plan) return { projectId, label, plan: file.plan };
  const start = fileStart(file);
  if (!start || !file.tasks.length) return null;
  try {
    return { projectId, label, plan: planFromImportFile(file, start, label) };
  } catch {
    return null;
  }
}

function demoCopySources(excludeId: string): PlanCopySource[] {
  return buildDemoDatasets()
    .filter((d) => d.project.id !== excludeId && d.baseline)
    .map((d) => sourceFromFile(d.project.id, `${d.project.caseNumber} ${d.project.name}（開案版本）`, d.baseline!.snapshot))
    .filter((x): x is PlanCopySource => !!x);
}

/** 正式資料：有計畫排程的專案用計畫；只有匯入排程的專案用最新一份版本快照 */
async function liveCopySources(excludeId: string, names: Map<string, string>): Promise<PlanCopySource[]> {
  const supabase = createClient();
  const out: PlanCopySource[] = [];
  const seen = new Set<string>([excludeId]);
  const { data: plans, error: pErr } = await supabase.from('sched_plans').select('project_id, plan, published_plan').limit(500);
  if (pErr && !isMissingTableError(pErr)) throw pErr;
  for (const r of plans ?? []) {
    if (seen.has(r.project_id) || !names.has(r.project_id)) continue;
    seen.add(r.project_id);
    out.push({ projectId: r.project_id, label: `${names.get(r.project_id)}（計畫排程）`, plan: (r.published_plan ?? r.plan) as PlanDoc });
  }
  const { data: versions, error: vErr } = await supabase
    .from('sched_versions')
    .select('project_id, snapshot, created_at')
    .order('created_at', { ascending: false })
    .limit(300);
  if (vErr) throw vErr;
  for (const v of versions ?? []) {
    if (seen.has(v.project_id) || !names.has(v.project_id)) continue;
    seen.add(v.project_id);
    const src = sourceFromFile(v.project_id, `${names.get(v.project_id)}（最新排程）`, v.snapshot as ScheduleImportFile);
    if (src) out.push(src);
  }
  return out.sort((a, b) => a.label.localeCompare(b.label, 'zh-Hant'));
}

export async function loadPlanPage(projectId: string, forceDemo: boolean): Promise<ReviewLoadResult<PlanPageData | null>> {
  const demo = (notice: string): ReviewLoadResult<PlanPageData | null> => {
    const ds = buildDemoDatasets().find((d) => d.project.id === projectId);
    return demoResult(
      ds ? { dataset: ds, holidays: toHolidays(DEFAULT_TAIWAN_HOLIDAYS), copySources: demoCopySources(projectId), defaultStart: null } : null,
      notice,
    );
  };
  if (forceDemo || projectId.startsWith('sample-')) return demo(DEMO_NOTICE_FORCED);
  if (!supabaseConfigured()) return demo(DEMO_NOTICE_NO_DB);
  const access = await getSessionAccess();
  if (!access.ok || !access.isAdmin) return {mode:'live', data:null, notice:'請使用管理者帳號登入'};
  try {
    const ds = await loadDatasetFromDb(projectId);
    if (!ds) return { mode: 'live', data: null };
    const [holidays, all] = await Promise.all([getHolidays(), getAllProjectsForInternal()]);
    const names = new Map(all.map((p) => [p.id, p.caseNumber ? `${p.caseNumber} ${p.name}` : p.name]));
    const me = all.find((p) => p.id === projectId);
    return {
      mode: 'live',
      data: {
        dataset: ds,
        holidays: toHolidays(holidays),
        copySources: await liveCopySources(projectId, names),
        defaultStart: toDateStr(me?.kickoffDate ?? null),
      },
    };
  } catch (e) {
    if (e instanceof SchedTablesMissingError) return demo(DEMO_NOTICE_NO_TABLE);
    throw e;
  }
}
