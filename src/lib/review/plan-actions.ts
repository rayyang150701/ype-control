'use server';

/**
 * 計畫排程（規格 P2）的寫入（Server Actions）。
 *
 * 權限：authorizeEdit(projectId, 'plan')（src/lib/review/server-auth.ts），依 PLAN_EDIT_POLICY
 * （src/lib/review/permissions.ts）——目前只有管理員可以寫入；改一行即可開放給負責 PM。
 * 實際進度、F/A、C/A 的權限不受影響（仍是 admin＋負責 PM）。
 *
 * 計畫內容一律在伺服器端用公司假日重新推算（不採信前端算的日期）。
 * - 儲存草稿：只存 sched_plans.plan。
 * - 鎖定為開案版本：sched_versions（is_baseline）＋sched_tasks＋sched_links＋sched_plans。開案版本之後不可改。
 * - 另存新版本（鎖定後）：原因必填；sched_versions（一般版本）＋更新 sched_tasks（已填的實際日期保留）＋sched_links。
 */

import { randomUUID } from 'crypto';
import { getHolidays } from '@/lib/actions';
import { createClient } from '@/lib/supabase/server';
import { todayInTaipei } from './dates';
import { actualsFromTasks, calendarFromHolidays, planToImportFile, runPlan } from './plan-engine';
import type { PlanDoc } from './plan';
import { applyFileToTasks, audit, authorizeEdit, fail, loadAllTaskRows, reload, replaceLinks, rowToSchedTask } from './server-auth';
import type { ReviewActionResult } from './types';
import { parsePlanDoc, parseVersionReason } from './validate';

type Prepared =
  | { ok: true; doc: PlanDoc; rows: any[]; run: Extract<ReturnType<typeof runPlan>, { ok: true }> }
  | { ok: false; message: string };

/** 檢查計畫＋用伺服器的假日資料與資料庫裡的實際日期重算 */
async function prepare(projectId: string, rawPlan: unknown): Promise<Prepared> {
  const parsed = parsePlanDoc(rawPlan);
  if (!parsed.ok) return { ok: false, message: parsed.errors.join('；') };
  const doc = parsed.value;
  const [holidays, rows] = await Promise.all([getHolidays(), loadAllTaskRows(projectId)]);
  const active = rows.filter((r) => !r.archived_at).map(rowToSchedTask);
  const run = runPlan(doc, calendarFromHolidays(holidays), actualsFromTasks(active));
  if (!run.ok) return { ok: false, message: run.message };
  return { ok: true, doc, rows, run };
}

async function upsertPlan(projectId: string, by: string, doc: PlanDoc, publish: boolean) {
  const supabase = createClient();
  const nowIso = new Date().toISOString();
  const { error } = await supabase.from('sched_plans').upsert(
    {
      project_id: projectId,
      plan: doc,
      updated_at: nowIso,
      updated_by: by,
      ...(publish ? { published_plan: doc, published_at: nowIso } : {}),
    },
    { onConflict: 'project_id' },
  );
  if (error) throw error;
}

async function hasBaseline(projectId: string): Promise<boolean> {
  const supabase = createClient();
  const { data, error } = await supabase
    .from('sched_versions')
    .select('id')
    .eq('project_id', projectId)
    .eq('is_baseline', true)
    .maybeSingle();
  if (error) throw error;
  return !!data;
}

/** 儲存草稿（還沒鎖定、或鎖定後還沒另存新版本的修改） */
export async function savePlanDraftAction(projectId: string, rawPlan: unknown): Promise<ReviewActionResult> {
  const auth = await authorizeEdit(projectId, 'plan');
  if (!auth.ok) return { success: false, message: auth.message, needLogin: auth.needLogin };
  try {
    const p = await prepare(projectId, rawPlan);
    if (!p.ok) return { success: false, message: p.message };
    await upsertPlan(projectId, auth.operator.name, p.doc, false);
    await audit(auth.operator, projectId, auth.projectName, '儲存計畫排程草稿', `計畫排程草稿（${p.doc.tasks.length} 個任務，預計完工 ${p.run.projectFinish}）`);
    return reload(projectId, '已儲存草稿');
  } catch (e) {
    return fail(e, '儲存草稿失敗');
  }
}

/** 鎖定為開案版本：每個專案只能一次，之後開案版本不可改 */
export async function lockPlanBaselineAction(projectId: string, rawPlan: unknown): Promise<ReviewActionResult> {
  const auth = await authorizeEdit(projectId, 'plan');
  if (!auth.ok) return { success: false, message: auth.message, needLogin: auth.needLogin };
  try {
    if (await hasBaseline(projectId)) {
      return { success: false, message: '這個專案已經有開案版本，開案版本不可再改；請用「另存新版本」' };
    }
    const p = await prepare(projectId, rawPlan);
    if (!p.ok) return { success: false, message: p.message };
    const file = planToImportFile(p.doc, p.run, 'baseline', auth.projectName);
    const supabase = createClient();
    // 先寫開案版本：資料庫的唯一索引保證同時按兩次只會成功一次
    const { error } = await supabase.from('sched_versions').insert({
      project_id: projectId,
      name: '開案版本',
      is_baseline: true,
      reason: '計畫排程鎖定為開案版本',
      snapshot: { ...file, plan: p.doc },
      created_by: auth.operator.name,
    });
    if (error) throw error;
    const merged = await applyFileToTasks(projectId, file, p.rows, () => randomUUID());
    await replaceLinks(projectId, file, false);
    await upsertPlan(projectId, auth.operator.name, p.doc, true);
    await audit(
      auth.operator,
      projectId,
      auth.projectName,
      '鎖定開案版本',
      `計畫排程鎖定為開案版本（${file.tasks.length} 個任務，${p.run.projectStart}～${p.run.projectFinish}；新增 ${merged.added}）`,
    );
    return reload(projectId, `已鎖定為開案版本（預計完工 ${p.run.projectFinish}）`);
  } catch (e) {
    return fail(e, '鎖定開案版本失敗');
  }
}

/** 鎖定後的修改：另存新版本（原因必填）；開案版本不動，延誤天數仍以開案版本為準 */
export async function publishPlanVersionAction(projectId: string, rawPlan: unknown, rawReason: unknown): Promise<ReviewActionResult> {
  const auth = await authorizeEdit(projectId, 'plan');
  if (!auth.ok) return { success: false, message: auth.message, needLogin: auth.needLogin };
  const reason = parseVersionReason(rawReason);
  if (!reason.ok) return { success: false, message: reason.errors.join('；') };
  try {
    if (!(await hasBaseline(projectId))) return { success: false, message: '還沒有開案版本，請先「鎖定為開案版本」' };
    const p = await prepare(projectId, rawPlan);
    if (!p.ok) return { success: false, message: p.message };
    const file = planToImportFile(p.doc, p.run, 'current', auth.projectName);
    const supabase = createClient();
    const today = todayInTaipei();
    const { error } = await supabase.from('sched_versions').insert({
      project_id: projectId,
      name: `計畫排程 ${today}`,
      is_baseline: false,
      reason: reason.value,
      snapshot: { ...file, plan: p.doc },
      created_by: auth.operator.name,
    });
    if (error) throw error;
    const merged = await applyFileToTasks(projectId, file, p.rows, () => randomUUID());
    await replaceLinks(projectId, file, false);
    await upsertPlan(projectId, auth.operator.name, p.doc, true);
    const msg = `另存新版本：新增 ${merged.added}、更新 ${merged.updated}${merged.archived ? `、封存 ${merged.archived}` : ''} 個任務`;
    await audit(auth.operator, projectId, auth.projectName, '計畫排程另存新版本', `${msg}；原因：${reason.value}`);
    return reload(projectId, `${msg}（預計完工 ${p.run.projectFinish}）`);
  } catch (e) {
    return fail(e, '另存新版本失敗');
  }
}
