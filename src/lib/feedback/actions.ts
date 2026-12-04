'use server';

/**
 * 問題回饋（/feedback）的 server actions。
 *
 * ── 伺服器端權限檢查 ───────────────────────────────────────
 * 每個函式第一步都呼叫 resolveActor()：
 *   1. 從登入時伺服器簽發的 httpOnly 簽章 cookie 取得登入者 email（src/lib/session.ts），
 *      不採信前端傳來的身分；沒有 cookie → 請使用者重新登入。
 *   2. 用 email 到 users 表取得帳號 id、姓名、角色（角色以資料庫為準，serverRoleFromDb）。
 *   3. 依 src/lib/feedback/permissions.ts 判斷能不能做：只有燁輝 TPM（monitor）能提問，
 *      提問人一律等於登入帳號；admin 與億威 PM 負責回覆、改狀態、匯出。
 * 寫入都記一筆 audit_logs（修改履歷）。
 * ───────────────────────────────────────────────────────────────
 */
import { revalidatePath } from 'next/cache';
import { recordAuditLog } from '@/lib/audit';
import { serverRoleFromDb } from '@/lib/review/permissions';
import { getSessionEmail, setSessionCookie } from '@/lib/session';
import type { AuditOperator } from '@/types';
import {
  DEFAULT_FEEDBACK_TOPIC,
  FEEDBACK_CONTENT_MAX,
  FEEDBACK_REPLY_MAX,
  FEEDBACK_TOPICS,
  categoryLabel,
  isCategory,
  isPriority,
  isPublishedStatus,
  isAcceptingQuestions,
  isStatus,
  QUESTIONS_CLOSED_MESSAGE,
  statusLabel,
  type FeedbackStatus,
  type FeedbackQuestion,
  type FeedbackResult,
  type FeedbackViewer,
} from './constants';
import {
  canAskFeedback,
  canDeleteQuestion,
  canEditQuestion,
  canExportFeedback,
  canReplyFeedback,
  canViewFeedback,
  type FeedbackRole,
} from './permissions';
import { planReplyImport, sanitizeImportRows, type ReplyImportPlan } from './import';
import * as store from './store';
import type { FeedbackRow, FeedbackUserRow } from './store';

const MASTER_ADMIN_EMAIL = 'admin@emmt.com.tw';
const SLIDE_PAGE_MAX = 50;

interface Actor {
  uid: string;
  email: string;
  name: string;
  role: FeedbackRole;
  operator: AuditOperator;
}

type ActorResult = { ok: true; actor: Actor } | { ok: false; message: string; needLogin?: boolean };

async function resolveActor(): Promise<ActorResult> {
  const email = getSessionEmail();
  if (!email) return { ok: false, needLogin: true, message: '為了確認身分，請重新登入一次' };
  let user: FeedbackUserRow | null;
  try {
    user = await store.findUserByEmail(email);
  } catch (e) {
    console.error('[feedback] 讀取使用者失敗:', e);
    return { ok: false, message: '無法確認帳號，請稍後再試' };
  }
  if (!user && email.toLowerCase() === MASTER_ADMIN_EMAIL) {
    // 系統主管理員備援帳號（可能不在 users 表）
    user = { uid: 'admin-master', email, displayName: 'admin', role: 'super_admin', department: '管理部', clientName: '億威電子' };
  }
  if (!user) return { ok: false, needLogin: true, message: '找不到此帳號，請重新登入' };
  const role = serverRoleFromDb({ role: user.role, department: user.department });
  if (!canViewFeedback(role)) return { ok: false, message: '訪客帳號無法使用問題回饋，請以正式帳號登入' };
  setSessionCookie(email); // 通過驗證 → 延長登入憑證有效期
  const name = user.displayName || email;
  return {
    ok: true,
    actor: { uid: user.uid, email, name, role, operator: { uid: user.uid, name, email, role, department: user.department } },
  };
}

const deny = (message: string) => ({ success: false as const, message });
const needLoginOr = (r: Extract<ActorResult, { ok: false }>) => ({ success: false as const, message: r.message, needLogin: r.needLogin });

function isMissingTable(e: any): boolean {
  const msg = String(e?.message || '');
  return e?.code === 'PGRST205' || e?.code === '42P01' || msg.includes('schema cache') || msg.includes('does not exist');
}
function fail(e: any, fallback: string) {
  if (isMissingTable(e)) return deny('問題回饋資料表尚未建立，請先執行 supabase/migrations/create_feedback_questions.sql');
  console.error(`[feedback] ${fallback}:`, e);
  return deny(fallback);
}

function cleanTopic(topic: unknown): string | null {
  const t = typeof topic === 'string' && topic.trim() ? topic.trim() : DEFAULT_FEEDBACK_TOPIC;
  return FEEDBACK_TOPICS[t] ? t : null;
}

async function audit(actor: Actor, label: string, summary: string, row: Pick<FeedbackRow, 'id' | 'seq' | 'topic'>) {
  await recordAuditLog({
    operator: actor.operator,
    actionType: 'OTHER',
    actionLabel: label,
    targetId: row.id,
    targetName: `問題回饋 #${row.seq}（${row.topic}）`,
    summary,
  });
}

/**
 * canSeeDrafts＝false（燁輝 TPM 等不能回覆的角色）時，未發布狀態（待回覆、處理中、回覆草稿）的
 * 回覆內容、回覆人、回覆時間一律清空 —— 在伺服器端過濾，草稿不會傳到瀏覽器。
 */
function toQuestion(r: FeedbackRow, users: Map<string, FeedbackUserRow>, canSeeDrafts: boolean): FeedbackQuestion {
  const asker = users.get(r.created_by);
  const visible = canSeeDrafts || isPublishedStatus(r.status);
  const replier = visible && r.replied_by ? users.get(r.replied_by) : undefined;
  return {
    id: r.id,
    seq: Number(r.seq),
    topic: r.topic,
    projectId: r.project_id,
    createdBy: r.created_by,
    createdByName: asker?.displayName || asker?.email || (r.created_by === 'admin-master' ? 'admin' : '（已移除的帳號）'),
    category: isCategory(r.category) ? r.category : 'other',
    slidePage: r.slide_page || '',
    priority: isPriority(r.priority) ? r.priority : 'normal',
    content: r.content,
    status: isStatus(r.status) ? r.status : 'pending',
    reply: visible ? r.reply || '' : '',
    repliedBy: visible ? r.replied_by : null,
    repliedByName: !visible
      ? ''
      : replier?.displayName || replier?.email || (r.replied_by === 'admin-master' ? 'admin' : r.replied_by ? '（已移除的帳號）' : ''),
    repliedAt: visible ? r.replied_at : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

async function hydrate(rows: FeedbackRow[], canSeeDrafts: boolean): Promise<FeedbackQuestion[]> {
  const users = await store.findUsersByUids(rows.flatMap((r) => [r.created_by, r.replied_by || '']));
  const map = new Map(users.map((u) => [u.uid, u]));
  return rows.map((r) => toQuestion(r, map, canSeeDrafts));
}

interface QuestionInput {
  category: string;
  slidePage?: string;
  priority: string;
  content: string;
}

function validateQuestion(input: QuestionInput): { ok: true; row: Pick<FeedbackRow, 'category' | 'slide_page' | 'priority' | 'content'> } | { ok: false; message: string } {
  if (!input || typeof input !== 'object') return { ok: false, message: '資料格式錯誤' };
  if (!isCategory(input.category)) return { ok: false, message: '請選擇問題分類' };
  if (!isPriority(input.priority)) return { ok: false, message: '請選擇急迫性' };
  const content = typeof input.content === 'string' ? input.content.trim() : '';
  if (!content) return { ok: false, message: '請輸入問題內容' };
  if (content.length > FEEDBACK_CONTENT_MAX) return { ok: false, message: `問題內容請在 ${FEEDBACK_CONTENT_MAX} 字以內` };
  const slidePage = typeof input.slidePage === 'string' ? input.slidePage.trim() : '';
  if (slidePage.length > SLIDE_PAGE_MAX) return { ok: false, message: '頁碼太長' };
  return { ok: true, row: { category: input.category, priority: input.priority, content, slide_page: slidePage || null } };
}

const revalidate = () => revalidatePath('/feedback');

// ── 讀取 ─────────────────────────────────────────────────────

export async function listFeedbackAction(topic?: string): Promise<FeedbackResult<{ questions: FeedbackQuestion[]; viewer: FeedbackViewer }>> {
  const auth = await resolveActor();
  if (!auth.ok) return needLoginOr(auth);
  const t = cleanTopic(topic);
  if (!t) return deny('找不到這個主題');
  try {
    const questions = await hydrate(await store.listQuestions(t), canReplyFeedback(auth.actor.role));
    const { actor } = auth;
    return {
      success: true,
      data: {
        questions,
        viewer: { uid: actor.uid, name: actor.name, canAsk: canAskFeedback(actor.role) && isAcceptingQuestions(t), canReply: canReplyFeedback(actor.role), canDeleteAny: actor.role === 'admin' },
      },
    };
  } catch (e) {
    return fail(e, '讀取問題清單失敗');
  }
}

/** 匯出 Excel 用的資料：只有 admin 與億威 PM 可取得 */
export async function exportFeedbackAction(topic?: string): Promise<FeedbackResult<FeedbackQuestion[]>> {
  const auth = await resolveActor();
  if (!auth.ok) return needLoginOr(auth);
  if (!canExportFeedback(auth.actor.role)) return deny('只有管理者與億威 PM 可以匯出');
  const t = cleanTopic(topic);
  if (!t) return deny('找不到這個主題');
  try {
    return { success: true, data: await hydrate(await store.listQuestions(t), true) };
  } catch (e) {
    return fail(e, '匯出失敗');
  }
}

// ── 提問人：新增／修改／刪除 ─────────────────────────────────

export async function createFeedbackAction(topic: string, input: QuestionInput): Promise<FeedbackResult<FeedbackQuestion>> {
  const auth = await resolveActor();
  if (!auth.ok) return needLoginOr(auth);
  const { actor } = auth;
  if (!canAskFeedback(actor.role)) return deny('只有燁輝 TPM 帳號可以提問');
  const t = cleanTopic(topic);
  if (!t) return deny('找不到這個主題');
  if (!isAcceptingQuestions(t)) return deny(QUESTIONS_CLOSED_MESSAGE);
  const v = validateQuestion(input);
  if (!v.ok) return deny(v.message);
  try {
    const now = new Date().toISOString();
    const row = await store.insertQuestion({
      ...v.row,
      topic: t,
      project_id: null,
      created_by: actor.uid, // 提問人一律等於登入帳號，不採信前端
      status: 'pending',
      created_at: now,
      updated_at: now,
    });
    await audit(actor, '問題回饋：新增問題', `[${categoryLabel(row.category)}] ${row.content.slice(0, 80)}`, row);
    revalidate();
    const [q] = await hydrate([row], canReplyFeedback(actor.role));
    return { success: true, data: q, message: `已送出問題 #${row.seq}` };
  } catch (e) {
    return fail(e, '送出問題失敗');
  }
}

export async function updateOwnFeedbackAction(id: string, input: QuestionInput): Promise<FeedbackResult<FeedbackQuestion>> {
  const auth = await resolveActor();
  if (!auth.ok) return needLoginOr(auth);
  const { actor } = auth;
  const v = validateQuestion(input);
  if (!v.ok) return deny(v.message);
  try {
    const existing = await store.getQuestion(String(id));
    if (!existing) return deny('找不到這個問題');
    // 提問已截止：提問人一律不能修改（不論題目狀態）
    if (!isAcceptingQuestions(existing.topic)) return deny(QUESTIONS_CLOSED_MESSAGE);
    const owner = { createdBy: existing.created_by, status: existing.status, reply: existing.reply };
    if (!canEditQuestion(actor.role, actor.uid, owner)) {
      return deny(existing.created_by !== actor.uid ? '只能修改自己提出的問題' : '億威已處理或回覆，無法再修改');
    }
    const row = await store.updateQuestion(existing.id, { ...v.row, updated_at: new Date().toISOString() }, true);
    if (!row) return deny('億威已處理或回覆，無法再修改');
    await audit(actor, '問題回饋：修改問題', `#${row.seq} 內容由「${existing.content.slice(0, 60)}」改為「${row.content.slice(0, 60)}」`, row);
    revalidate();
    const [q] = await hydrate([row], canReplyFeedback(actor.role));
    return { success: true, data: q, message: '已更新問題' };
  } catch (e) {
    return fail(e, '修改問題失敗');
  }
}

export async function deleteFeedbackAction(id: string): Promise<FeedbackResult<{ id: string }>> {
  const auth = await resolveActor();
  if (!auth.ok) return needLoginOr(auth);
  const { actor } = auth;
  try {
    const existing = await store.getQuestion(String(id));
    if (!existing) return deny('找不到這個問題');
    // 提問已截止：提問人一律不能刪除；管理者仍可刪除（清重複或誤填）
    if (actor.role !== 'admin' && !isAcceptingQuestions(existing.topic)) return deny(QUESTIONS_CLOSED_MESSAGE);
    const owner = { createdBy: existing.created_by, status: existing.status, reply: existing.reply };
    if (!canDeleteQuestion(actor.role, actor.uid, owner)) {
      return deny(existing.created_by !== actor.uid ? '只能刪除自己提出的問題' : '億威已處理或回覆，無法刪除');
    }
    // 不是管理員就只能刪「仍待回覆」的題目（防止同時被回覆）
    const removed = await store.deleteQuestion(existing.id, actor.role !== 'admin');
    if (!removed) return deny('億威已處理或回覆，無法刪除');
    await audit(actor, '問題回饋：刪除問題', `刪除 #${existing.seq}：${existing.content.slice(0, 80)}`, existing);
    revalidate();
    return { success: true, data: { id: existing.id }, message: '已刪除問題' };
  } catch (e) {
    return fail(e, '刪除問題失敗');
  }
}

// ── 億威：回覆／改狀態 ───────────────────────────────────────

/**
 * 回覆／改狀態的寫入內容。回覆內容有改、或從未發布改為發布（已回覆／列入簡報修改）時，
 * 記錄 replied_by／replied_at（＝最後撰寫或發布的人與時間）。
 */
function buildReplyPatch(existing: FeedbackRow, reply: string, status: FeedbackStatus, actor: Actor, now: string) {
  const replyChanged = reply !== (existing.reply || '');
  const publishing = isPublishedStatus(status) && !isPublishedStatus(existing.status);
  const patch: Partial<FeedbackRow> = { status, updated_at: now };
  if (replyChanged) patch.reply = reply || null;
  if (replyChanged || (publishing && reply)) {
    patch.replied_by = reply ? actor.uid : null;
    patch.replied_at = reply ? now : null;
  }
  const parts: string[] = [];
  if (existing.status !== status) parts.push(`狀態：${statusLabel(existing.status)} → ${statusLabel(status)}`);
  if (replyChanged) parts.push(reply ? `回覆：${reply.slice(0, 80)}` : '清除回覆');
  return { patch, summary: parts.join('；') || '無變更' };
}

export async function replyFeedbackAction(id: string, input: { reply: string; status: string }): Promise<FeedbackResult<FeedbackQuestion>> {
  const auth = await resolveActor();
  if (!auth.ok) return needLoginOr(auth);
  const { actor } = auth;
  if (!canReplyFeedback(actor.role)) return deny('只有管理者與億威 PM 可以回覆');
  if (!input || typeof input !== 'object') return deny('資料格式錯誤');
  if (!isStatus(input.status)) return deny('狀態不正確');
  const reply = typeof input.reply === 'string' ? input.reply.trim() : '';
  if (reply.length > FEEDBACK_REPLY_MAX) return deny(`回覆請在 ${FEEDBACK_REPLY_MAX} 字以內`);
  // 有填回覆但狀態還是「待回覆」→ 自動改成「回覆草稿」（TPM 還看不到，確認後再發布）
  const status: FeedbackStatus = reply && input.status === 'pending' ? 'reply_draft' : input.status;
  try {
    const existing = await store.getQuestion(String(id));
    if (!existing) return deny('找不到這個問題');
    const now = new Date().toISOString();
    const { patch, summary } = buildReplyPatch(existing, reply, status, actor, now);
    const row = await store.updateQuestion(existing.id, patch);
    if (!row) return deny('找不到這個問題');
    await audit(actor, '問題回饋：億威回覆', `#${row.seq} ${summary}`, row);
    revalidate();
    const [q] = await hydrate([row], canReplyFeedback(actor.role));
    return { success: true, data: q, message: '已儲存回覆' };
  } catch (e) {
    return fail(e, '儲存回覆失敗');
  }
}

// ── 億威：匯入回覆（Excel）＋一次發布草稿 ─────────────────────

type ImportContext =
  | { error: { success: false; message: string; needLogin?: boolean } }
  | { actor: Actor; plan: ReplyImportPlan; existing: Map<string, FeedbackRow> };

async function planImport(topic: unknown, rows: unknown): Promise<ImportContext> {
  const auth = await resolveActor();
  if (!auth.ok) return { error: needLoginOr(auth) };
  if (!canReplyFeedback(auth.actor.role)) return { error: deny('只有管理者與億威 PM 可以匯入回覆') };
  const t = cleanTopic(topic);
  if (!t) return { error: deny('找不到這個主題') };
  const clean = sanitizeImportRows(rows);
  if (!clean) return { error: deny('匯入資料格式錯誤或列數過多') };
  const existing = await store.listQuestions(t);
  const plan = planReplyImport(
    clean,
    existing.map((r) => ({ id: r.id, seq: Number(r.seq), reply: r.reply, status: r.status })),
  );
  return { actor: auth.actor, plan, existing: new Map(existing.map((r) => [r.id, r])) };
}

/** 預覽：不寫入，只回傳將更新幾題、哪些編號對不到、哪些狀態不合法 */
export async function previewReplyImportAction(topic: string, rows: unknown): Promise<FeedbackResult<ReplyImportPlan>> {
  try {
    const r = await planImport(topic, rows);
    if ('error' in r) return r.error;
    return { success: true, data: r.plan };
  } catch (e) {
    return fail(e, '預覽匯入失敗');
  }
}

/** 確認匯入：伺服器重新比對一次（不採信前端的預覽結果），只寫入合法的列；每題一筆修改履歷 */
export async function applyReplyImportAction(
  topic: string,
  rows: unknown,
): Promise<FeedbackResult<{ updated: number; plan: ReplyImportPlan }>> {
  try {
    const r = await planImport(topic, rows);
    if ('error' in r) return r.error;
    const { actor, plan, existing } = r;
    const now = new Date().toISOString();
    let updated = 0;
    for (const u of plan.updates) {
      const before = existing.get(u.id);
      if (!before) continue;
      const { patch, summary } = buildReplyPatch(before, u.reply, u.status, actor, now);
      const row = await store.updateQuestion(u.id, patch);
      if (!row) continue;
      updated++;
      const src = u.source === 'suggested' ? '（採用建議回覆）' : '';
      await audit(actor, '問題回饋：匯入回覆', `#${row.seq} ${summary}${src}`, row);
    }
    revalidate();
    return { success: true, data: { updated, plan }, message: `已匯入 ${updated} 題` };
  } catch (e) {
    return fail(e, '匯入回覆失敗');
  }
}

/** 一次發布：把所有有內容的「回覆草稿」改為「已回覆」，TPM 才看得到 */
export async function publishReplyDraftsAction(topic: string): Promise<FeedbackResult<{ published: number }>> {
  const auth = await resolveActor();
  if (!auth.ok) return needLoginOr(auth);
  const { actor } = auth;
  if (!canReplyFeedback(actor.role)) return deny('只有管理者與億威 PM 可以發布回覆');
  const t = cleanTopic(topic);
  if (!t) return deny('找不到這個主題');
  try {
    const drafts = (await store.listQuestions(t)).filter((r) => r.status === 'reply_draft' && (r.reply || '').trim());
    const now = new Date().toISOString();
    let published = 0;
    for (const d of drafts) {
      const { patch, summary } = buildReplyPatch(d, d.reply || '', 'answered', actor, now);
      const row = await store.updateQuestion(d.id, patch);
      if (!row) continue;
      published++;
      await audit(actor, '問題回饋：發布回覆', `#${row.seq} ${summary}`, row);
    }
    revalidate();
    return { success: true, data: { published }, message: published ? `已發布 ${published} 題回覆` : '沒有可發布的回覆草稿' };
  } catch (e) {
    return fail(e, '發布回覆失敗');
  }
}
