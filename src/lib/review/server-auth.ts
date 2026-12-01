/**
 * 檢討會／計畫排程 server actions 共用的伺服器端工具（只給 actions.ts、plan-actions.ts 用）。
 * 本檔不是 'use server'，這裡的函式不會變成可以從瀏覽器直接呼叫的端點。
 *
 * ── 伺服器端權限檢查 ───────────────────────────────────────
 * 每個寫入函式第一步都呼叫 authorizeEdit()：
 *   1. 從登入時伺服器簽發的 httpOnly cookie 取得登入者 email（src/lib/session.ts）。
 *      cookie 有 HMAC 簽章，瀏覽器的程式讀不到也改不了，無法冒用別人的 email。
 *      沒有 cookie（例如更新前就已登入、或超過 30 天沒使用）→ 請使用者重新登入一次。
 *   2. 用 email 沿用既有 syncCurrentUser() 到 users 表查角色、姓名（角色以資料庫為準）。
 *   3. scope='review'（實際進度、F/A、C/A、檢討紀錄、匯入）：
 *        admin → 全部可改；monitor／guest → 拒絕；其他角色 → 要是專案的負責 PM。
 *      scope='plan'（計畫排程）：依 PLAN_EDIT_POLICY（目前只有 admin）。
 * ───────────────────────────────────────────────────────────────
 */
import { revalidatePath } from 'next/cache';
import { createClient } from '@/lib/supabase/server';
import { getProjectInfoForReview, syncCurrentUser } from '@/lib/actions';
import { recordAuditLog } from '@/lib/audit';
import { getSessionEmail, setSessionCookie } from '@/lib/session';
import { PROJECT_REVIEW_ACCESS, isAdminAccount } from '@/lib/module-access';
import type { AuditOperator } from '@/types';
import { loadDatasetFromDb, isMissingTableError, supabaseConfigured } from './data';
import { mergeImportedTasks } from './import';
import { PLAN_EDIT_POLICY, canEditPlan, canEditReviewProject, planEditPolicyText, serverRoleFromDb } from './permissions';
import type { ReviewActionResult, ScheduleImportFile, SchedTask } from './types';

export type EditScope = 'review' | 'plan';

export type Authorized =
  | { ok: true; operator: AuditOperator; projectName: string }
  | { ok: false; message: string; needLogin?: boolean };

export async function authorizeEdit(projectId: string, scope: EditScope = 'review'): Promise<Authorized> {
  if (!supabaseConfigured()) return { ok: false, message: '尚未設定資料庫連線（展示模式不會寫入資料庫）' };
  // 身分以伺服器簽發的 httpOnly cookie 為準（src/lib/session.ts），不採信前端傳來的資料
  const email = getSessionEmail();
  if (!email) {
    return { ok: false, needLogin: true, message: '為了確認身分，請重新登入一次後再修改' };
  }
  const user = await syncCurrentUser(email);
  if (!user) return { ok: false, message: '找不到此帳號，無法確認權限' };
  const role = serverRoleFromDb({ role: user.role, department: user.department });
  // 2026-12-01：「專案檢討」目前只開放管理者（src/lib/module-access.ts）
  if (PROJECT_REVIEW_ACCESS === 'admin-only' && !isAdminAccount({ role: user.role, department: user.department, email })) {
    return { ok: false, message: '「專案檢討」目前僅開放管理者使用' };
  }
  const project = await getProjectInfoForReview(projectId);
  if (!project) return { ok: false, message: '找不到這個專案' };
  const person = { displayName: user.displayName, email };
  const allowed =
    scope === 'plan'
      ? canEditPlan(role, project.responsiblePm, person)
      : canEditReviewProject(role, project.responsiblePm, person);
  if (!allowed) {
    let why: string;
    if (role === 'monitor' || role === 'guest') why = '此帳號只能檢視';
    else if (scope === 'plan' && PLAN_EDIT_POLICY === 'admin-only') why = `計畫排程${planEditPolicyText()}`;
    else why = `只有本專案負責人（${project.responsiblePm || '未設定'}）或管理者可以修改`;
    return { ok: false, message: why };
  }
  setSessionCookie(email); // 通過驗證 → 延長登入憑證有效期
  return {
    ok: true,
    operator: { name: user.displayName || email, email, role },
    projectName: project.caseNumber ? `[${project.caseNumber}] ${project.name}` : project.name,
  };
}

export async function reload(projectId: string, message?: string): Promise<ReviewActionResult> {
  const ds = await loadDatasetFromDb(projectId);
  if (!ds) return { success: false, message: '找不到這個專案' };
  revalidatePath('/project-review');
  revalidatePath(`/project-review/${projectId}`);
  return { success: true, data: ds, message };
}

export function fail(e: any, fallback: string): { success: false; message: string } {
  if (isMissingTableError(e)) return { success: false, message: '排程資料表尚未建立，請先套用 migration' };
  console.error(`[review] ${fallback}:`, e);
  return { success: false, message: e?.message || fallback };
}

export async function audit(op: AuditOperator, projectId: string, projectName: string, label: string, summary: string, targetId?: string) {
  await recordAuditLog({
    operator: op,
    actionType: 'OTHER',
    actionLabel: label,
    projectId,
    projectName,
    targetId,
    summary,
  });
}

// ── 目前排程任務（sched_tasks） ───────────────────────────────

export function taskRow(projectId: string, t: SchedTask, by: string | null, nowIso: string) {
  return {
    id: t.id,
    project_id: projectId,
    source_uid: t.uid,
    parent_source_uid: t.parentUid,
    sort: t.sort,
    wbs: t.wbs,
    outline_level: t.outlineLevel,
    is_summary: t.isSummary,
    name: t.name,
    duration_days: t.durationDays,
    owner: t.owner,
    calc_start: t.start,
    calc_finish: t.finish,
    actual_start: t.actualStart,
    actual_finish: t.actualFinish,
    forecast_finish: t.forecastFinish,
    percent: t.percent,
    archived_at: null,
    updated_at: nowIso,
    updated_by: t.updatedBy ?? by,
  };
}

export function rowToSchedTask(r: any): SchedTask {
  return {
    id: r.id,
    uid: r.source_uid,
    parentUid: r.parent_source_uid,
    sort: r.sort,
    wbs: r.wbs,
    name: r.name,
    outlineLevel: r.outline_level,
    isSummary: r.is_summary,
    durationDays: Number(r.duration_days ?? 0),
    start: r.calc_start,
    finish: r.calc_finish,
    actualStart: r.actual_start,
    actualFinish: r.actual_finish,
    forecastFinish: r.forecast_finish,
    percent: Number(r.percent ?? 0),
    owner: r.owner ?? '',
    updatedAt: r.updated_at,
    updatedBy: r.updated_by,
  };
}

/** 讀這個專案全部的 sched_tasks（含已封存，同 uid 重新出現會復原） */
export async function loadAllTaskRows(projectId: string): Promise<any[]> {
  const supabase = createClient();
  const { data, error } = await supabase.from('sched_tasks').select('*').eq('project_id', projectId);
  if (error) throw error;
  return data ?? [];
}

/**
 * 把匯入檔合併進目前排程（規則見 import.ts）：upsert＋封存已不存在的任務。
 * existingRows 傳 loadAllTaskRows() 的結果。
 */
export async function applyFileToTasks(projectId: string, file: ScheduleImportFile, existingRows: any[], newId: () => string) {
  const supabase = createClient();
  const nowIso = new Date().toISOString();
  const merged = mergeImportedTasks(file, existingRows.map(rowToSchedTask), newId);
  const rows = merged.tasks.map((t) => taskRow(projectId, t, null, nowIso));
  const { error: upErr } = await supabase.from('sched_tasks').upsert(rows, { onConflict: 'project_id,source_uid' });
  if (upErr) throw upErr;
  const removedIds = merged.removed.filter((t) => !existingRows.find((r) => r.id === t.id)?.archived_at).map((t) => t.id);
  if (removedIds.length) {
    const { error } = await supabase.from('sched_tasks').update({ archived_at: nowIso }).in('id', removedIds);
    if (error) throw error;
  }
  return { added: merged.added, updated: merged.updated, archived: removedIds.length };
}

/**
 * 相依存 sched_links（整份換掉）。
 * optional＝true：資料表還沒建立時略過（JSON 匯入沿用舊行為，相依仍保留在版本快照裡）。
 */
export async function replaceLinks(projectId: string, file: ScheduleImportFile, optional: boolean): Promise<void> {
  const supabase = createClient();
  const { error: delErr } = await supabase.from('sched_links').delete().eq('project_id', projectId);
  if (delErr) {
    if (optional && isMissingTableError(delErr)) return;
    throw delErr;
  }
  if (!file.links.length) return;
  const { error } = await supabase.from('sched_links').insert(
    file.links.map((l) => ({
      project_id: projectId,
      pred_source_uid: l.predId,
      succ_source_uid: l.succId,
      link_type: l.type,
      lag_days: l.lagDays ?? 0,
    })),
  );
  if (error) throw error;
}
