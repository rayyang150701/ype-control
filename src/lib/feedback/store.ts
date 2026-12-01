/**
 * 問題回饋的資料存取（只給 src/lib/feedback/actions.ts 用）。
 * 本檔不是 'use server'，函式不會變成可從瀏覽器直接呼叫的端點。
 * 權限一律在 actions.ts 檢查完才呼叫這裡。
 */
import { createClient } from '@/lib/supabase/server';

const TABLE = 'feedback_questions';

export interface FeedbackUserRow {
  uid: string;
  email: string;
  displayName: string;
  role: string;
  department: string;
  clientName: string;
}

export interface FeedbackRow {
  id: string;
  seq: number;
  project_id: string | null;
  topic: string;
  created_by: string;
  category: string;
  slide_page: string | null;
  priority: string;
  content: string;
  status: string;
  reply: string | null;
  replied_by: string | null;
  replied_at: string | null;
  created_at: string;
  updated_at: string;
}

const toUser = (r: any): FeedbackUserRow => ({
  uid: String(r.uid),
  email: r.email || '',
  displayName: r.display_name || '',
  role: r.role || '',
  department: r.department || '',
  clientName: r.client_name || '',
});

export async function findUserByEmail(email: string): Promise<FeedbackUserRow | null> {
  const { data, error } = await createClient().from('users').select('*').ilike('email', email.trim()).limit(1);
  if (error) throw error;
  return data && data[0] ? toUser(data[0]) : null;
}

export async function findUsersByUids(uids: string[]): Promise<FeedbackUserRow[]> {
  const ids = Array.from(new Set(uids.filter(Boolean)));
  if (!ids.length) return [];
  const { data, error } = await createClient().from('users').select('*').in('uid', ids);
  if (error) throw error;
  return (data ?? []).map(toUser);
}

export async function listQuestions(topic: string): Promise<FeedbackRow[]> {
  const { data, error } = await createClient()
    .from(TABLE)
    .select('*')
    .eq('topic', topic)
    .order('seq', { ascending: true });
  if (error) throw error;
  return (data ?? []) as FeedbackRow[];
}

export async function getQuestion(id: string): Promise<FeedbackRow | null> {
  const { data, error } = await createClient().from(TABLE).select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return (data as FeedbackRow) ?? null;
}

export async function insertQuestion(row: Partial<FeedbackRow>): Promise<FeedbackRow> {
  const { data, error } = await createClient().from(TABLE).insert(row).select('*').single();
  if (error) throw error;
  return data as FeedbackRow;
}

/**
 * 更新一題。onlyIfPending＝true 時，只在狀態仍是「待回覆」時才更新
 * （避免提問人修改的同時億威已經回覆）；沒有更新到任何資料時回傳 null。
 */
export async function updateQuestion(id: string, patch: Partial<FeedbackRow>, onlyIfPending = false): Promise<FeedbackRow | null> {
  let q = createClient().from(TABLE).update(patch).eq('id', id);
  if (onlyIfPending) q = q.eq('status', 'pending');
  const { data, error } = await q.select('*');
  if (error) throw error;
  return data && data[0] ? (data[0] as FeedbackRow) : null;
}

export async function deleteQuestion(id: string, onlyIfPending = false): Promise<boolean> {
  let q = createClient().from(TABLE).delete().eq('id', id);
  if (onlyIfPending) q = q.eq('status', 'pending');
  const { data, error } = await q.select('id');
  if (error) throw error;
  return !!(data && data.length);
}
