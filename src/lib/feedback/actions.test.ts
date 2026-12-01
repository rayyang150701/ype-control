/**
 * 問題回饋的伺服器端權限：直接呼叫 server action（登入 cookie、users 表、資料表都用假的），
 * 確認權限在伺服器端就把關，而不是只靠畫面藏按鈕。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { canDeleteQuestion, canEditQuestion, canReplyFeedback } from './permissions';

type Row = import('./store').FeedbackRow;

const state = vi.hoisted(() => ({
  email: null as string | null,
  rows: [] as any[],
  seq: 0,
  audits: [] as any[],
}));

// 假帳號（不含真實姓名）
const USERS = [
  { uid: 'u-client-a', email: 'client-a@example.com', displayName: '客戶 A', role: 'monitor', department: 'TPM', clientName: '客戶公司' },
  { uid: 'u-client-b', email: 'client-b@example.com', displayName: '客戶 B', role: 'monitor', department: 'TPM', clientName: '客戶公司' },
  { uid: 'u-admin', email: 'admin@example.com', displayName: '管理者', role: 'admin', department: '管理部', clientName: '億威電子' },
  { uid: 'u-pm', email: 'pm@example.com', displayName: 'PM', role: 'management', department: 'PM', clientName: '億威電子' },
  { uid: 'u-exec', email: 'exec@example.com', displayName: '部門同仁', role: 'execution', department: '工程部', clientName: '億威電子' },
  { uid: 'u-guest', email: 'guest@example.com', displayName: '訪客', role: 'guest', department: '', clientName: '' },
];

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: () => ({ get: () => undefined, set: vi.fn() }) }));
vi.mock('@/lib/session', () => ({
  getSessionEmail: () => state.email,
  setSessionCookie: vi.fn(),
  clearSessionCookie: vi.fn(),
}));
vi.mock('@/lib/audit', () => ({ recordAuditLog: async (p: any) => void state.audits.push(p) }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => {
    throw new Error('測試中不應該直接碰資料庫');
  },
}));
vi.mock('./store', () => ({
  findUserByEmail: async (email: string) => USERS.find((u) => u.email === email.toLowerCase()) ?? null,
  findUsersByUids: async (uids: string[]) => USERS.filter((u) => uids.includes(u.uid)),
  listQuestions: async (topic: string) => state.rows.filter((r) => r.topic === topic),
  getQuestion: async (id: string) => state.rows.find((r) => r.id === id) ?? null,
  insertQuestion: async (row: any) => {
    const r = { id: `q-${++state.seq}`, seq: state.seq, reply: null, replied_by: null, replied_at: null, ...row };
    state.rows.push(r);
    return r;
  },
  updateQuestion: async (id: string, patch: any, onlyIfPending = false) => {
    const r = state.rows.find((x) => x.id === id);
    if (!r || (onlyIfPending && r.status !== 'pending')) return null;
    Object.assign(r, patch);
    return r;
  },
  deleteQuestion: async (id: string, onlyIfPending = false) => {
    const i = state.rows.findIndex((x) => x.id === id && (!onlyIfPending || x.status === 'pending'));
    if (i < 0) return false;
    state.rows.splice(i, 1);
    return true;
  },
}));

import {
  createFeedbackAction,
  deleteFeedbackAction,
  exportFeedbackAction,
  listFeedbackAction,
  replyFeedbackAction,
  updateOwnFeedbackAction,
} from './actions';

const Q = { category: 'coin', slidePage: '12', priority: 'normal', content: '億威幣額度怎麼計算？' };

async function ask(email: string, input = Q) {
  state.email = email;
  const res = await createFeedbackAction('ma-2027', input);
  if (!res.success) throw new Error(res.message);
  return res.data;
}

beforeEach(() => {
  state.email = null;
  state.rows = [];
  state.seq = 0;
  state.audits = [];
});

describe('問題回饋：權限純函式', () => {
  const q = { createdBy: 'u1', status: 'pending', reply: null };
  it('只有 admin 與億威 PM 可以回覆', () => {
    expect(canReplyFeedback('admin')).toBe(true);
    expect(canReplyFeedback('management')).toBe(true);
    expect(canReplyFeedback('monitor')).toBe(false);
    expect(canReplyFeedback('execution')).toBe(false);
    expect(canReplyFeedback('guest')).toBe(false);
  });
  it('提問人只能改／刪自己未回覆的問題', () => {
    expect(canEditQuestion('monitor', 'u1', q)).toBe(true);
    expect(canEditQuestion('monitor', 'u2', q)).toBe(false);
    expect(canEditQuestion('monitor', 'u1', { ...q, status: 'in_progress' })).toBe(false);
    expect(canEditQuestion('monitor', 'u1', { ...q, reply: '已回覆' })).toBe(false);
    expect(canDeleteQuestion('monitor', 'u2', q)).toBe(false);
    // 非 monitor 即使是自己的題目也不能改（只有燁輝 TPM 提問）
    expect(canEditQuestion('management', 'u1', q)).toBe(false);
    expect(canDeleteQuestion('admin', 'u-admin', { ...q, status: 'answered' })).toBe(true);
  });
});

describe('問題回饋：server action 權限', () => {
  it('沒有登入 cookie：要求重新登入', async () => {
    const res = await listFeedbackAction('ma-2027');
    expect(res.success).toBe(false);
    if (!res.success) expect(res.needLogin).toBe(true);
  });

  it('訪客帳號：不能看也不能提問', async () => {
    state.email = 'guest@example.com';
    expect((await listFeedbackAction('ma-2027')).success).toBe(false);
    expect((await createFeedbackAction('ma-2027', Q)).success).toBe(false);
    expect(state.rows).toHaveLength(0);
  });

  it('monitor 可以提問，提問人自動等於登入帳號（不採信前端）', async () => {
    state.email = 'client-a@example.com';
    const res = await createFeedbackAction('ma-2027', { ...Q, createdBy: 'u-admin' } as any);
    expect(res.success).toBe(true);
    expect(state.rows[0].created_by).toBe('u-client-a');
    if (res.success) expect(res.data.createdByName).toBe('客戶 A');
    expect(state.audits).toHaveLength(1);
  });

  it('monitor 不能回覆、改狀態，也不能匯出', async () => {
    const q = await ask('client-a@example.com');
    state.email = 'client-a@example.com';
    const res = await replyFeedbackAction(q.id, { reply: '自己回覆', status: 'answered' });
    expect(res.success).toBe(false);
    expect(state.rows[0].reply).toBeNull();
    expect(state.rows[0].status).toBe('pending');
    expect((await exportFeedbackAction('ma-2027')).success).toBe(false);
  });

  it('monitor 不能修改或刪除別人的問題', async () => {
    const q = await ask('client-a@example.com');
    state.email = 'client-b@example.com';
    const upd = await updateOwnFeedbackAction(q.id, { ...Q, content: '被改掉了' });
    expect(upd.success).toBe(false);
    const del = await deleteFeedbackAction(q.id);
    expect(del.success).toBe(false);
    expect(state.rows[0].content).toBe(Q.content);
  });

  it('monitor 可以修改、刪除自己未回覆的問題；回覆後就不行', async () => {
    const q = await ask('client-a@example.com');
    const upd = await updateOwnFeedbackAction(q.id, { ...Q, content: '補充說明' });
    expect(upd.success).toBe(true);
    expect(state.rows[0].content).toBe('補充說明');

    state.email = 'admin@example.com';
    expect((await replyFeedbackAction(q.id, { reply: '依合約第 3 條', status: 'pending' })).success).toBe(true);

    state.email = 'client-a@example.com';
    expect((await updateOwnFeedbackAction(q.id, { ...Q, content: '再改' })).success).toBe(false);
    expect((await deleteFeedbackAction(q.id)).success).toBe(false);
    expect(state.rows).toHaveLength(1);
  });

  it('admin 可以回覆：有回覆時「待回覆」自動改成「已回覆」，並記錄回覆人', async () => {
    const q = await ask('client-a@example.com');
    state.email = 'admin@example.com';
    const res = await replyFeedbackAction(q.id, { reply: '依合約第 3 條', status: 'pending' });
    expect(res.success).toBe(true);
    const row: Row = state.rows[0];
    expect(row.reply).toBe('依合約第 3 條');
    expect(row.status).toBe('answered');
    expect(row.replied_by).toBe('u-admin');
    expect(row.replied_at).toBeTruthy();
    if (res.success) expect(res.data.repliedByName).toBe('管理者');
    expect(state.audits.at(-1)?.actionLabel).toContain('回覆');
  });

  it('億威 PM 也可以回覆與改狀態、匯出', async () => {
    const q = await ask('client-a@example.com');
    state.email = 'pm@example.com';
    expect((await replyFeedbackAction(q.id, { reply: '', status: 'slide_revision' })).success).toBe(true);
    expect(state.rows[0].status).toBe('slide_revision');
    const exp = await exportFeedbackAction('ma-2027');
    expect(exp.success).toBe(true);
    if (exp.success) expect(exp.data[0].createdByName).toBe('客戶 A');
  });

  it('只有燁輝 TPM（monitor）能提問：admin、億威 PM、億威各部門新增問題都被拒', async () => {
    for (const email of ['admin@example.com', 'pm@example.com', 'exec@example.com']) {
      state.email = email;
      const res = await createFeedbackAction('ma-2027', Q);
      expect(res.success).toBe(false);
      if (!res.success) expect(res.message).toContain('燁輝 TPM');
    }
    expect(state.rows).toHaveLength(0);
    state.email = 'admin@example.com';
    const list = await listFeedbackAction('ma-2027');
    expect(list.success).toBe(true);
    if (list.success) expect(list.data.viewer).toMatchObject({ canAsk: false, canReply: true });
    state.email = 'client-a@example.com';
    const mine = await listFeedbackAction('ma-2027');
    if (mine.success) expect(mine.data.viewer).toMatchObject({ canAsk: true, canReply: false });
  });

  it('壞資料在寫入前就被擋', async () => {
    state.email = 'client-a@example.com';
    expect((await createFeedbackAction('ma-2027', { ...Q, category: 'hack' })).success).toBe(false);
    expect((await createFeedbackAction('ma-2027', { ...Q, content: '   ' })).success).toBe(false);
    expect((await createFeedbackAction('no-such-topic', Q)).success).toBe(false);
    state.email = 'admin@example.com';
    const q = await ask('client-a@example.com');
    state.email = 'admin@example.com';
    expect((await replyFeedbackAction(q.id, { reply: 'x', status: 'done' })).success).toBe(false);
  });
});
