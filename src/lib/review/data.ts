/**
 * 檢討會資料讀取（只給 Server Component 與 src/lib/review/actions.ts 用）。
 *
 * 資料表（supabase/migrations/create_sched_review_tables.sql）還沒建立、
 * 或沒有設定 Supabase 連線時，自動改用去識別化樣本（展示模式），絕不寫入資料庫。
 */
import { createClient } from '@/lib/supabase/server';
import { getAllProjectsForInternal, getProjectInfoForReview, getUsers } from '@/lib/actions';
import { isResponsiblePerson } from './permissions';
import { buildDemoDatasets } from './__fixtures__/demo-data';
import { toDateStr } from './dates';
import type {
  CorrectiveAction,
  CorrectiveActionStatus,
  DelayReason,
  ProjectScheduleDataset,
  ReviewDataMode,
  ReviewProjectInfo,
  ReviewRecord,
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
  const [tasks, versions, fas, cas, reviews] = await Promise.all([
    fetchAll('sched_tasks', '*', (q) => inIds(q).is('archived_at', null).order('sort', { ascending: true })),
    fetchAll('sched_versions', '*', (q) => inIds(q).eq('is_baseline', true)),
    fetchAll('sched_delay_reasons', '*', (q) => inIds(q).order('created_at', { ascending: true })),
    fetchAll('sched_corrective_actions', '*', (q) => inIds(q).order('created_at', { ascending: true })),
    fetchAll('sched_reviews', '*', (q) => inIds(q).order('created_at', { ascending: false })),
  ]);

  // C/A 已轉待辦 → 讀待辦狀態
  const actionItemIds = cas.map((c) => c.action_item_id).filter(Boolean);
  const actionStatus = new Map<string, string>();
  if (actionItemIds.length) {
    const supabase = createClient();
    const { data } = await supabase.from('project_action_items').select('id, status').in('id', actionItemIds);
    for (const a of data ?? []) actionStatus.set(a.id, a.status);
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
    return linked ? { ...c, status: linked } : c;
  });
  const reviewBy = group(reviews, mapReview);
  const baselineBy = new Map(versions.map((v) => [v.project_id, mapVersion(v)]));

  return projects.map((p) => ({
    project: p,
    tasks: tasksBy.get(p.id) ?? [],
    baseline: baselineBy.get(p.id) ?? null,
    delayReasons: faBy.get(p.id) ?? [],
    correctiveActions: caBy.get(p.id) ?? [],
    reviews: reviewBy.get(p.id) ?? [],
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

/** 多專案總表：已開案、進行中／暫緩的專案 */
export async function loadReviewOverview(forceDemo: boolean): Promise<ReviewLoadResult<ProjectScheduleDataset[]>> {
  if (forceDemo) return demoResult(buildDemoDatasets(), DEMO_NOTICE_FORCED);
  if (!supabaseConfigured()) return demoResult(buildDemoDatasets(), DEMO_NOTICE_NO_DB);
  try {
    const [all, users] = await Promise.all([getAllProjectsForInternal(), getUsers()]);
    const accounts = users.filter((u) => u.status === 'active');
    const pmIsAccount = (pm: string) =>
      !pm || accounts.some((u) => isResponsiblePerson(pm, { displayName: u.displayName, email: u.email, username: u.username }));
    const projects: ReviewProjectInfo[] = all
      .filter((p) => p.projectCategory === '已開案' && (p.internalStatus === 'in_progress' || p.internalStatus === 'on_hold'))
      .map((p) => ({
        id: p.id,
        name: p.name,
        caseNumber: p.caseNumber || '',
        responsiblePm: p.responsiblePm || '',
        clientName: p.clientName || '',
        responsiblePmIsAccount: pmIsAccount(p.responsiblePm || ''),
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
  try {
    return { mode: 'live', data: await loadDatasetFromDb(projectId) };
  } catch (e) {
    if (e instanceof SchedTablesMissingError) return demoPick(DEMO_NOTICE_NO_TABLE);
    throw e;
  }
}
