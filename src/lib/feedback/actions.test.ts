/**
 * 問題回饋的伺服器端權限：直接呼叫 server action（登入 cookie、users 表、資料表都用假的），
 * 確認權限在伺服器端就把關，而不是只靠畫面藏按鈕。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { canDeleteQuestion, canEditQuestion, canReplyFeedback } from './permissions';
import { FEEDBACK_TOPICS } from './constants';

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
  applyReplyImportAction,
  listFeedbackAction,
  previewReplyImportAction,
  publishReplyDraftsAction,
  replyFeedbackAction,
  updateOwnFeedbackAction,
} from './actions';
import { planReplyImport, rowsFromSheet, type ReplyImportRow } from './import';

const Q = { category: 'coin', slidePage: '12', priority: 'normal', content: '億威幣額度怎麼計算？' };

async function ask(email: string, input = Q) {
  state.email = email;
  const res = await createFeedbackAction('ma-2027', input);
  if (!res.success) throw new Error(res.message);
  return res.data;
}

// 正式設定（ma-2027 已於 12/4 截止）；其他測試需要開放提問，所以每個測試前先打開，截止的測試再關掉
const SHIPPED_ACCEPTING = FEEDBACK_TOPICS['ma-2027'].acceptingQuestions;

beforeEach(() => {
  state.email = null;
  state.rows = [];
  state.seq = 0;
  state.audits = [];
  FEEDBACK_TOPICS['ma-2027'].acceptingQuestions = true;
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

  it('admin 可以回覆：有回覆時「待回覆」自動改成「回覆草稿」，並記錄回覆人', async () => {
    const q = await ask('client-a@example.com');
    state.email = 'admin@example.com';
    const res = await replyFeedbackAction(q.id, { reply: '依合約第 3 條', status: 'pending' });
    expect(res.success).toBe(true);
    const row: Row = state.rows[0];
    expect(row.reply).toBe('依合約第 3 條');
    expect(row.status).toBe('reply_draft');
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

// ── 回覆草稿：伺服器端對 TPM 隱藏 ─────────────────────────────

describe('回覆草稿：TPM 看不到未發布的回覆', () => {
  it('monitor 讀取清單時，處理中／回覆草稿的回覆內容不在回傳資料裡；發布後才看得到', async () => {
    const q1 = await ask('client-a@example.com');
    const q2 = await ask('client-a@example.com', { ...Q, content: '第二題' });
    state.email = 'admin@example.com';
    await replyFeedbackAction(q1.id, { reply: '秘密草稿', status: 'reply_draft' });
    await replyFeedbackAction(q2.id, { reply: '處理中的回覆', status: 'in_progress' });

    state.email = 'client-a@example.com';
    const res = await listFeedbackAction('ma-2027');
    expect(res.success).toBe(true);
    if (!res.success) return;
    const json = JSON.stringify(res.data);
    expect(json).not.toContain('秘密草稿');
    expect(json).not.toContain('處理中的回覆');
    expect(json).not.toContain('u-admin');
    expect(res.data.questions.map((q) => q.status)).toEqual(['reply_draft', 'in_progress']);

    // admin 看得到草稿
    state.email = 'admin@example.com';
    const adminView = await listFeedbackAction('ma-2027');
    if (adminView.success) expect(adminView.data.questions[0].reply).toBe('秘密草稿');

    // 一次發布 → 回覆草稿變已回覆，TPM 才看得到；處理中的不受影響
    const pub = await publishReplyDraftsAction('ma-2027');
    expect(pub.success).toBe(true);
    if (pub.success) expect(pub.data.published).toBe(1);
    state.email = 'client-a@example.com';
    const after = await listFeedbackAction('ma-2027');
    expect(after.success).toBe(true);
    if (after.success) {
      expect(after.data.questions[0]).toMatchObject({ status: 'answered', reply: '秘密草稿', repliedByName: '管理者' });
      expect(after.data.questions[1].reply).toBe('');
    }
  });

  it('monitor 不能發布草稿', async () => {
    state.email = 'client-a@example.com';
    expect((await publishReplyDraftsAction('ma-2027')).success).toBe(false);
  });
});

// ── 匯入回覆 ────────────────────────────────────────────────

const HEADER = ['編號', '提問時間', '提問人', '分類', '頁碼', '急迫性', '問題內容', '狀態', '億威回覆', '回覆人', '回覆時間', 'id', '建議回覆'];
const blankRow = (p: Partial<ReplyImportRow>): ReplyImportRow => ({ rowNumber: 2, id: '', seq: '', reply: '', suggestedReply: '', status: '', ...p });

describe('匯入回覆：解析與比對（純函式）', () => {
  it('依標題名稱抓欄位，空白列略過；找不到標題列回報錯誤', () => {
    const res = rowsFromSheet([HEADER, [1, '', '', '', '', '', '', '已回覆', '回覆', '', '', 'q-1', ''], [], HEADER.map(() => '')]);
    expect('rows' in res && res.rows).toEqual([{ rowNumber: 2, id: 'q-1', seq: '1', reply: '回覆', suggestedReply: '', status: '已回覆' }]);
    expect('error' in rowsFromSheet([['a', 'b']])).toBe(true);
  });

  it('億威回覆優先、否則用建議回覆；沒狀態→回覆草稿；不合法狀態擋下；對不到、重複、略過分別列出', () => {
    const qs = [1, 2, 3, 4, 5].map((n) => ({ id: `q-${n}`, seq: n, reply: null, status: 'pending' }));
    const plan = planReplyImport(
      [
        blankRow({ rowNumber: 2, seq: '1', reply: '正式回覆', suggestedReply: '建議' }),
        blankRow({ rowNumber: 3, id: 'q-2', seq: '999', suggestedReply: '建議回覆內容', status: '已回覆' }),
        blankRow({ rowNumber: 4, seq: '3', reply: 'x', status: '已完成' }),
        blankRow({ rowNumber: 5, seq: '77', reply: 'x' }),
        blankRow({ rowNumber: 6, seq: '4' }),
        blankRow({ rowNumber: 7, seq: '1', reply: '重複' }),
        blankRow({ rowNumber: 8, seq: '5', reply: '有回覆', status: '待回覆' }),
      ],
      qs,
    );
    expect(plan.updates.map((u) => [u.seq, u.reply, u.status, u.source])).toEqual([
      [1, '正式回覆', 'reply_draft', 'reply'],
      [2, '建議回覆內容', 'answered', 'suggested'], // id 優先於編號
      [5, '有回覆', 'reply_draft', 'reply'],
    ]);
    expect(plan.invalidStatus).toEqual([{ rowNumber: 4, seq: 3, value: '已完成' }]);
    expect(plan.unmatched).toEqual([{ rowNumber: 5, key: '77' }]);
    expect(plan.skipped.map((x) => x.seq)).toEqual([4]);
    expect(plan.duplicates).toEqual([{ rowNumber: 7, seq: 1 }]);
  });
});

describe('匯入回覆：server action 權限與寫入', () => {
  const importRows = (rows: Partial<ReplyImportRow>[]) => rows.map((r, i) => blankRow({ rowNumber: i + 2, ...r }));

  it('monitor 匯入（預覽與寫入）都被拒，資料不變', async () => {
    const q = await ask('client-a@example.com');
    state.email = 'client-a@example.com';
    const rows = importRows([{ id: q.id, reply: '自己回覆', status: '已回覆' }]);
    for (const res of [await previewReplyImportAction('ma-2027', rows), await applyReplyImportAction('ma-2027', rows)]) {
      expect(res.success).toBe(false);
      if (!res.success) expect(res.message).toContain('管理者與億威 PM');
    }
    expect(state.rows[0]).toMatchObject({ reply: null, status: 'pending' });
  });

  it('不合法的狀態被擋下不寫入；其他列照規則寫入，記錄回覆人並每題一筆修改履歷', async () => {
    const q1 = await ask('client-a@example.com');
    const q2 = await ask('client-b@example.com', { ...Q, content: '第二題' });
    const q3 = await ask('client-b@example.com', { ...Q, content: '第三題' });
    state.email = 'pm@example.com';
    state.audits = [];
    const rows = importRows([
      { seq: String(q1.seq), suggestedReply: 'Claude 擬的回覆' },
      { id: q2.id, reply: '正式回覆', status: '列入簡報修改' },
      { seq: String(q3.seq), reply: '不該寫入', status: 'done' },
      { seq: '404', reply: '對不到' },
    ]);
    const preview = await previewReplyImportAction('ma-2027', rows);
    expect(preview.success).toBe(true);
    if (preview.success) {
      expect(preview.data.updates).toHaveLength(2);
      expect(preview.data.invalidStatus.map((x) => x.seq)).toEqual([q3.seq]);
      expect(preview.data.unmatched.map((x) => x.key)).toEqual(['404']);
    }
    expect(state.rows.every((r) => r.reply === null)).toBe(true); // 預覽不寫入

    const res = await applyReplyImportAction('ma-2027', rows);
    expect(res.success).toBe(true);
    if (res.success) expect(res.data.updated).toBe(2);
    expect(state.rows[0]).toMatchObject({ reply: 'Claude 擬的回覆', status: 'reply_draft', replied_by: 'u-pm' });
    expect(state.rows[1]).toMatchObject({ reply: '正式回覆', status: 'slide_revision', replied_by: 'u-pm' });
    expect(state.rows[1].replied_at).toBeTruthy();
    expect(state.rows[2]).toMatchObject({ reply: null, status: 'pending' });
    expect(state.audits.filter((a) => a.actionLabel === '問題回饋：匯入回覆')).toHaveLength(2);
  });
});

// ── 提問截止（acceptingQuestions: false） ──────────────────────

describe('提問截止：TPM 不能新增、修改、刪除；億威的回覆流程不受影響', () => {
  it('正式設定：ma-2027 已截止，頁首說明已更新', () => {
    expect(SHIPPED_ACCEPTING).toBe(false);
    expect(FEEDBACK_TOPICS['ma-2027'].notice).toBe('提問已於 12/4 截止，億威將於下週統一回覆');
  });

  it('截止時 monitor 新增問題被拒（提問已截止），資料表不變', async () => {
    FEEDBACK_TOPICS['ma-2027'].acceptingQuestions = false;
    state.email = 'client-a@example.com';
    const res = await createFeedbackAction('ma-2027', Q);
    expect(res.success).toBe(false);
    if (!res.success) expect(res.message).toBe('提問已截止');
    expect(state.rows).toHaveLength(0);
  });

  it('截止時 monitor 不能修改或刪除自己的問題（即使還是待回覆）；清單的 canAsk 為 false', async () => {
    const q = await ask('client-a@example.com'); // 截止前提的題目，仍是待回覆
    FEEDBACK_TOPICS['ma-2027'].acceptingQuestions = false;
    state.email = 'client-a@example.com';
    const upd = await updateOwnFeedbackAction(q.id, { ...Q, content: '截止後再改' });
    expect(upd.success).toBe(false);
    if (!upd.success) expect(upd.message).toBe('提問已截止');
    const del = await deleteFeedbackAction(q.id);
    expect(del.success).toBe(false);
    if (!del.success) expect(del.message).toBe('提問已截止');
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0].content).toBe(Q.content);

    const list = await listFeedbackAction('ma-2027');
    expect(list.success).toBe(true);
    if (list.success) {
      expect(list.data.viewer.canAsk).toBe(false);
      expect(list.data.questions).toHaveLength(1); // 清單照常顯示
    }
  });

  it('截止時 admin／億威 PM 仍可回覆、發布、匯出、匯入；admin 仍可刪除', async () => {
    const q1 = await ask('client-a@example.com');
    const q2 = await ask('client-b@example.com', { ...Q, content: '第二題' });
    FEEDBACK_TOPICS['ma-2027'].acceptingQuestions = false;
    state.email = 'pm@example.com';
    expect((await replyFeedbackAction(q1.id, { reply: '草稿', status: 'reply_draft' })).success).toBe(true);
    expect((await publishReplyDraftsAction('ma-2027')).success).toBe(true);
    expect(state.rows[0].status).toBe('answered');
    expect((await exportFeedbackAction('ma-2027')).success).toBe(true);
    const rows = [blankRow({ id: q2.id, reply: '匯入的回覆' })];
    expect((await applyReplyImportAction('ma-2027', rows)).success).toBe(true);
    expect(state.rows[1]).toMatchObject({ reply: '匯入的回覆', status: 'reply_draft' });
    state.email = 'admin@example.com';
    expect((await deleteFeedbackAction(q2.id)).success).toBe(true);
  });
});
