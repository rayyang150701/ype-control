'use server';

/**
 * 專案檢討會／實際進度的寫入（Server Actions）。
 *
 * ── 伺服器端權限檢查 ───────────────────────────────────────
 * 每個寫入函式第一步都呼叫 authorizeEdit()：
 *   1. 從登入時伺服器簽發的 httpOnly cookie 取得登入者 email（src/lib/session.ts）。
 *      cookie 有 HMAC 簽章，瀏覽器的程式讀不到也改不了，無法冒用別人的 email。
 *      沒有 cookie（例如更新前就已登入、或超過 30 天沒使用）→ 請使用者重新登入一次。
 *   2. 用 email 沿用既有 syncCurrentUser() 到 users 表查角色、姓名（角色以資料庫為準）。
 *   3. admin → 全部可改；monitor／guest → 拒絕；
 *      其他角色 → 要是專案的負責 PM（getProjectInfoForReview），名字對得上顯示名稱或 email 帳號名。
 * ───────────────────────────────────────────────────────────────
 */

import { revalidatePath } from 'next/cache';
import { randomUUID } from 'crypto';
import { createClient } from '@/lib/supabase/server';
import { createActionItem, getProjectInfoForReview, syncCurrentUser } from '@/lib/actions';
import { recordAuditLog } from '@/lib/audit';
import { getSessionEmail, setSessionCookie } from '@/lib/session';
import type { AuditOperator } from '@/types';
import { buildReviewSnapshot } from './calc';
import { loadDatasetFromDb, isMissingTableError, supabaseConfigured } from './data';
import { todayInTaipei } from './dates';
import { mergeImportedTasks } from './import';
import { canEditReviewProject, serverRoleFromDb } from './permissions';
import type {
  CorrectiveActionStatus,
  ProjectScheduleDataset,
  ReviewActionResult,
  ScheduleImportKind,
  SchedTask,
} from './types';
import {
  parseCorrectiveActionInput,
  parseDelayReasonInput,
  parseProgressInput,
  parseScheduleImport,
  parseTaskName,
} from './validate';

type Authorized =
  | { ok: true; operator: AuditOperator; projectName: string }
  | { ok: false; message: string; needLogin?: boolean };

async function authorizeEdit(projectId: string): Promise<Authorized> {
  if (!supabaseConfigured()) return { ok: false, message: '尚未設定資料庫連線（展示模式不會寫入資料庫）' };
  // 身分以伺服器簽發的 httpOnly cookie 為準（src/lib/session.ts），不採信前端傳來的資料
  const email = getSessionEmail();
  if (!email) {
    return { ok: false, needLogin: true, message: '為了確認身分，請重新登入一次後再修改' };
  }
  const user = await syncCurrentUser(email);
  if (!user) return { ok: false, message: '找不到此帳號，無法確認權限' };
  const role = serverRoleFromDb({ role: user.role, department: user.department });
  const project = await getProjectInfoForReview(projectId);
  if (!project) return { ok: false, message: '找不到這個專案' };
  const allowed = canEditReviewProject(role, project.responsiblePm, { displayName: user.displayName, email });
  if (!allowed) {
    const why =
      role === 'monitor' || role === 'guest'
        ? '此帳號只能檢視'
        : `只有本專案負責人（${project.responsiblePm || '未設定'}）或管理者可以修改`;
    return { ok: false, message: why };
  }
  setSessionCookie(email); // 通過驗證 → 延長登入憑證有效期
  return {
    ok: true,
    operator: { name: user.displayName || email, email, role },
    projectName: project.caseNumber ? `[${project.caseNumber}] ${project.name}` : project.name,
  };
}

async function reload(projectId: string, message?: string): Promise<ReviewActionResult> {
  const ds = await loadDatasetFromDb(projectId);
  if (!ds) return { success: false, message: '找不到這個專案' };
  revalidatePath('/project-review');
  revalidatePath(`/project-review/${projectId}`);
  return { success: true, data: ds, message };
}

function fail(e: any, fallback: string): { success: false; message: string } {
  if (isMissingTableError(e)) return { success: false, message: '排程資料表尚未建立，請先套用 migration' };
  console.error(`[review] ${fallback}:`, e);
  return { success: false, message: e?.message || fallback };
}

async function audit(op: AuditOperator, projectId: string, projectName: string, label: string, summary: string, targetId?: string) {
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

// ── 匯入 ─────────────────────────────────────────────

function taskRow(projectId: string, t: SchedTask, by: string | null, nowIso: string) {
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

/**
 * 匯入 JSON（格式見 src/lib/review/types.ts 的 ScheduleImportFile）。
 * - baseline：建立開案版本（每專案只能一份，之後不可覆蓋）。若專案還沒有目前排程，同時當作目前排程。
 * - current：更新目前排程（合併規則見 src/lib/review/import.ts），並留一份版本紀錄。
 */
export async function importScheduleAction(
  projectId: string,
  kind: ScheduleImportKind,
  jsonText: string,
): Promise<ReviewActionResult> {
  const auth = await authorizeEdit(projectId);
  if (!auth.ok) return { success: false, message: auth.message, needLogin: auth.needLogin };
  if (kind !== 'baseline' && kind !== 'current') return { success: false, message: '匯入類型錯誤' };
  if (typeof jsonText !== 'string' || jsonText.length > 5_000_000) return { success: false, message: '檔案太大或格式錯誤' };
  const parsed = parseScheduleImport(jsonText);
  if (!parsed.ok) return { success: false, message: parsed.errors.join('；') };
  const file = parsed.value;

  const supabase = createClient();
  const nowIso = new Date().toISOString();
  try {
    const { data: existingRows, error: exErr } = await supabase.from('sched_tasks').select('*').eq('project_id', projectId);
    if (exErr) throw exErr;
    const existingActive = (existingRows ?? []).filter((r: any) => !r.archived_at);

    if (kind === 'baseline') {
      const { data: hasBase, error: bErr } = await supabase
        .from('sched_versions')
        .select('id')
        .eq('project_id', projectId)
        .eq('is_baseline', true)
        .maybeSingle();
      if (bErr) throw bErr;
      if (hasBase) return { success: false, message: '這個專案已經有開案版本，開案版本不可覆蓋' };
      const { error } = await supabase.from('sched_versions').insert({
        project_id: projectId,
        name: '開案版本',
        is_baseline: true,
        reason: '匯入開案版本',
        snapshot: file,
        created_by: auth.operator.name,
      });
      if (error) throw error;
      if (existingActive.length > 0) {
        await audit(auth.operator, projectId, auth.projectName, '匯入開案版本', `匯入開案版本（${file.tasks.length} 個任務）`);
        return reload(projectId, `已匯入開案版本（${file.tasks.length} 個任務）`);
      }
    }

    // 目前排程：與既有任務合併（含已封存的，同 uid 會復原）
    const existing = (existingRows ?? []).map((r: any) => ({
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
    })) as SchedTask[];
    const merged = mergeImportedTasks(file, existing, () => randomUUID());
    const rows = merged.tasks.map((t) => taskRow(projectId, t, null, nowIso));
    const { error: upErr } = await supabase.from('sched_tasks').upsert(rows, { onConflict: 'project_id,source_uid' });
    if (upErr) throw upErr;
    const removedIds = merged.removed.map((t) => t.id);
    if (removedIds.length) {
      const { error } = await supabase.from('sched_tasks').update({ archived_at: nowIso }).in('id', removedIds);
      if (error) throw error;
    }
    if (kind === 'current') {
      const { error } = await supabase.from('sched_versions').insert({
        project_id: projectId,
        name: `匯入目前排程 ${todayInTaipei()}`,
        is_baseline: false,
        reason: '匯入目前排程',
        snapshot: file,
        created_by: auth.operator.name,
      });
      if (error) throw error;
    }
    const label = kind === 'baseline' ? '匯入開案版本' : '匯入目前排程';
    const msg = `${label}：新增 ${merged.added}、更新 ${merged.updated}${removedIds.length ? `、封存 ${removedIds.length}` : ''} 個任務`;
    await audit(auth.operator, projectId, auth.projectName, label, msg);
    return reload(projectId, msg);
  } catch (e) {
    return fail(e, '匯入失敗');
  }
}

// ── 實際進度 ─────────────────────────────────────────────

export async function updateTaskProgressAction(
  projectId: string,
  taskId: string,
  input: unknown,
): Promise<ReviewActionResult> {
  const auth = await authorizeEdit(projectId);
  if (!auth.ok) return { success: false, message: auth.message, needLogin: auth.needLogin };
  const parsed = parseProgressInput(input);
  if (!parsed.ok) return { success: false, message: parsed.errors.join('；') };
  const v = parsed.value;
  try {
    const supabase = createClient();
    const { data, error } = await supabase
      .from('sched_tasks')
      .update({
        actual_start: v.actualStart,
        actual_finish: v.actualFinish,
        forecast_finish: v.forecastFinish,
        percent: v.percent,
        updated_at: new Date().toISOString(),
        updated_by: auth.operator.name,
      })
      .eq('project_id', projectId)
      .eq('id', taskId)
      .select('name');
    if (error) throw error;
    if (!data?.length) return { success: false, message: '找不到這個任務' };
    await audit(auth.operator, projectId, auth.projectName, '更新實際進度', `更新「${data[0].name}」實際進度（完成 ${v.percent}%）`, taskId);
    return reload(projectId, '已儲存實際進度');
  } catch (e) {
    return fail(e, '儲存實際進度失敗');
  }
}

/**
 * 改任務名稱（只改「目前」排程的 sched_tasks.name）。
 * 開案版本快照（sched_versions.snapshot）與歷次檢討紀錄（sched_reviews.snapshot）保留當時的名稱，不回寫。
 * 之後重新匯入「目前排程」時，匯入檔的名稱會覆蓋這裡改的名稱（見 src/lib/review/import.ts）。
 */
export async function renameTaskAction(projectId: string, taskId: string, rawName: unknown): Promise<ReviewActionResult> {
  const auth = await authorizeEdit(projectId);
  if (!auth.ok) return { success: false, message: auth.message, needLogin: auth.needLogin };
  const parsed = parseTaskName(rawName);
  if (!parsed.ok) return { success: false, message: parsed.errors.join('；') };
  try {
    const supabase = createClient();
    const { data: before } = await supabase.from('sched_tasks').select('name').eq('project_id', projectId).eq('id', taskId).maybeSingle();
    if (!before) return { success: false, message: '找不到這個任務' };
    if (before.name === parsed.value) return reload(projectId, '名稱沒有變更');
    const { error } = await supabase
      .from('sched_tasks')
      .update({ name: parsed.value, updated_at: new Date().toISOString(), updated_by: auth.operator.name })
      .eq('project_id', projectId)
      .eq('id', taskId);
    if (error) throw error;
    await audit(auth.operator, projectId, auth.projectName, '修改任務名稱', `任務名稱「${before.name}」→「${parsed.value}」`, taskId);
    return reload(projectId, '已更新任務名稱');
  } catch (e) {
    return fail(e, '更新任務名稱失敗');
  }
}

// ── F/A 延誤原因 ─────────────────────────────────────────

async function assertTaskInProject(projectId: string, taskId: string): Promise<boolean> {
  const supabase = createClient();
  const { data } = await supabase.from('sched_tasks').select('id').eq('project_id', projectId).eq('id', taskId).maybeSingle();
  return !!data;
}

export async function saveDelayReasonAction(
  projectId: string,
  reasonId: string | null,
  input: unknown,
): Promise<ReviewActionResult> {
  const auth = await authorizeEdit(projectId);
  if (!auth.ok) return { success: false, message: auth.message, needLogin: auth.needLogin };
  const parsed = parseDelayReasonInput(input);
  if (!parsed.ok) return { success: false, message: parsed.errors.join('；') };
  const v = parsed.value;
  try {
    if (!(await assertTaskInProject(projectId, v.taskId))) return { success: false, message: '任務不屬於這個專案' };
    const supabase = createClient();
    const payload = { task_id: v.taskId, category: v.category, description: v.description, days: v.days, updated_at: new Date().toISOString() };
    if (reasonId) {
      const { data, error } = await supabase
        .from('sched_delay_reasons')
        .update(payload)
        .eq('project_id', projectId)
        .eq('id', reasonId)
        .select('id');
      if (error) throw error;
      if (!data?.length) return { success: false, message: '找不到這筆 F/A' };
    } else {
      const { error } = await supabase
        .from('sched_delay_reasons')
        .insert({ ...payload, project_id: projectId, created_by: auth.operator.name });
      if (error) throw error;
    }
    await audit(auth.operator, projectId, auth.projectName, reasonId ? '修改 F/A' : '新增 F/A', `F/A：${v.category}／${v.description}（${v.days} 天）`);
    return reload(projectId, reasonId ? '已更新 F/A' : '已新增 F/A');
  } catch (e) {
    return fail(e, '儲存 F/A 失敗');
  }
}

export async function deleteDelayReasonAction(projectId: string, reasonId: string): Promise<ReviewActionResult> {
  const auth = await authorizeEdit(projectId);
  if (!auth.ok) return { success: false, message: auth.message, needLogin: auth.needLogin };
  try {
    const supabase = createClient();
    const { data, error } = await supabase
      .from('sched_delay_reasons')
      .delete()
      .eq('project_id', projectId)
      .eq('id', reasonId)
      .select('description');
    if (error) throw error;
    if (!data?.length) return { success: false, message: '找不到這筆 F/A' };
    await audit(auth.operator, projectId, auth.projectName, '刪除 F/A', `刪除 F/A：${data[0].description}`);
    return reload(projectId, '已刪除 F/A');
  } catch (e) {
    return fail(e, '刪除 F/A 失敗');
  }
}

// ── C/A 對策 ─────────────────────────────────────────────

export async function saveCorrectiveActionAction(
  projectId: string,
  caId: string | null,
  input: unknown,
): Promise<ReviewActionResult> {
  const auth = await authorizeEdit(projectId);
  if (!auth.ok) return { success: false, message: auth.message, needLogin: auth.needLogin };
  const parsed = parseCorrectiveActionInput(input);
  if (!parsed.ok) return { success: false, message: parsed.errors.join('；') };
  const v = parsed.value;
  try {
    if (!(await assertTaskInProject(projectId, v.phaseTaskId))) return { success: false, message: '階段不屬於這個專案' };
    const supabase = createClient();
    const payload = {
      phase_task_id: v.phaseTaskId,
      description: v.description,
      owner: v.owner,
      due_date: v.dueDate,
      status: v.status,
      updated_at: new Date().toISOString(),
    };
    if (caId) {
      const { data, error } = await supabase
        .from('sched_corrective_actions')
        .update(payload)
        .eq('project_id', projectId)
        .eq('id', caId)
        .select('id');
      if (error) throw error;
      if (!data?.length) return { success: false, message: '找不到這筆 C/A' };
    } else {
      const { error } = await supabase
        .from('sched_corrective_actions')
        .insert({ ...payload, project_id: projectId, created_by: auth.operator.name });
      if (error) throw error;
    }
    await audit(auth.operator, projectId, auth.projectName, caId ? '修改 C/A' : '新增 C/A', `C/A：${v.description}（${v.owner || '未指定'}）`);
    return reload(projectId, caId ? '已更新 C/A' : '已新增 C/A');
  } catch (e) {
    return fail(e, '儲存 C/A 失敗');
  }
}

export async function deleteCorrectiveActionAction(projectId: string, caId: string): Promise<ReviewActionResult> {
  const auth = await authorizeEdit(projectId);
  if (!auth.ok) return { success: false, message: auth.message, needLogin: auth.needLogin };
  try {
    const supabase = createClient();
    const { data, error } = await supabase
      .from('sched_corrective_actions')
      .delete()
      .eq('project_id', projectId)
      .eq('id', caId)
      .select('description');
    if (error) throw error;
    if (!data?.length) return { success: false, message: '找不到這筆 C/A' };
    await audit(auth.operator, projectId, auth.projectName, '刪除 C/A', `刪除 C/A：${data[0].description}`);
    return reload(projectId, '已刪除 C/A（已轉成的待辦不受影響）');
  } catch (e) {
    return fail(e, '刪除 C/A 失敗');
  }
}

/** 階段名稱 → 待辦的階段欄位（對不到就用階段名稱本身） */
function actionItemPhaseFor(phaseName: string): string {
  if (/設計|規劃|評估/.test(phaseName)) return '1.1 設計階段';
  if (/安裝|施工|開發|建置/.test(phaseName)) return '1.2 施工階段';
  if (/驗證|測試|試運轉/.test(phaseName)) return '1.3 驗證階段';
  if (/驗收|結案|教育訓練/.test(phaseName)) return '1.4 驗收階段';
  return phaseName;
}

const CA_TO_ACTION_STATUS: Record<CorrectiveActionStatus, string> = {
  open: 'pending',
  in_progress: 'in_progress',
  done: 'completed',
  cancelled: 'completed',
};

/** C/A 轉成 ype-control 待辦（沿用既有 createActionItem），並記下連結 */
export async function convertCorrectiveActionToActionItemAction(
  projectId: string,
  caId: string,
): Promise<ReviewActionResult> {
  const auth = await authorizeEdit(projectId);
  if (!auth.ok) return { success: false, message: auth.message, needLogin: auth.needLogin };
  try {
    const supabase = createClient();
    const { data: ca, error } = await supabase
      .from('sched_corrective_actions')
      .select('*')
      .eq('project_id', projectId)
      .eq('id', caId)
      .maybeSingle();
    if (error) throw error;
    if (!ca) return { success: false, message: '找不到這筆 C/A' };
    if (ca.action_item_id) return { success: false, message: '這筆 C/A 已經轉成待辦了' };
    const { data: phase } = await supabase.from('sched_tasks').select('name').eq('id', ca.phase_task_id).maybeSingle();
    const phaseName: string = phase?.name || '';

    const created = await createActionItem({
      projectId,
      title: `[C/A] ${phaseName ? `${phaseName}：` : ''}${ca.description}`,
      phase: actionItemPhaseFor(phaseName),
      status: CA_TO_ACTION_STATUS[ca.status as CorrectiveActionStatus] || 'pending',
      owner: ca.owner || auth.operator.name,
      dueDate: ca.due_date || null,
      notes: '由「專案檢討會」C/A 轉入',
      operator: auth.operator,
      skipUserDraft: true,
    });
    if (!created.success || !created.data) return { success: false, message: created.message || '建立待辦失敗' };

    const { error: linkErr } = await supabase
      .from('sched_corrective_actions')
      .update({ action_item_id: created.data.id, updated_at: new Date().toISOString() })
      .eq('id', caId);
    if (linkErr) throw linkErr;
    return reload(projectId, '已轉成待辦（可在「專案待辦」追蹤）');
  } catch (e) {
    return fail(e, '轉成待辦失敗');
  }
}

// ── 存成本次檢討 ───────────────────────────────────────────

/** 以資料庫最新資料在伺服器端重算後存快照（不採信前端數字）；存檔後不可修改 */
export async function saveReviewSnapshotAction(projectId: string, note: string): Promise<ReviewActionResult> {
  const auth = await authorizeEdit(projectId);
  if (!auth.ok) return { success: false, message: auth.message, needLogin: auth.needLogin };
  try {
    const ds: ProjectScheduleDataset | null = await loadDatasetFromDb(projectId);
    if (!ds) return { success: false, message: '找不到這個專案' };
    if (!ds.tasks.length) return { success: false, message: '還沒有排程資料，無法存檢討紀錄' };
    const today = todayInTaipei();
    const snapshot = buildReviewSnapshot(ds, today);
    const supabase = createClient();
    const { error } = await supabase.from('sched_reviews').insert({
      project_id: projectId,
      review_date: today,
      note: (note || '').slice(0, 500),
      snapshot,
      created_by: auth.operator.name,
    });
    if (error) throw error;
    await audit(auth.operator, projectId, auth.projectName, '存成本次檢討', `存檢討紀錄 ${today}（延遲 ${snapshot.project.delayDays ?? '—'} 天）`);
    return reload(projectId, `已存成 ${today} 檢討紀錄`);
  } catch (e) {
    return fail(e, '存檢討紀錄失敗');
  }
}
