/**
 * 移除 Gap Analysis 之後：待辦視窗不再送「所屬工作包」（wbsItemId）。
 * 儲存待辦時，備註裡既有的 <!--WBS:…--> 標記必須保留（資料不動，只是畫面不再顯示）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ existing: null as any, updates: [] as any[] }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: () => ({ get: () => undefined, set: vi.fn(), delete: vi.fn() }) }));
vi.mock('@/lib/drive-upload', () => ({ deleteFileFromDrive: vi.fn() }));
vi.mock('@/lib/session', () => ({ getSessionEmail: () => null, setSessionCookie: vi.fn(), clearSessionCookie: vi.fn() }));

function fakeQuery(table: string) {
  const st: { update?: any } = {};
  const q: any = {
    select: () => q,
    eq: () => q,
    in: () => q,
    ilike: () => q,
    order: () => q,
    limit: () => q,
    insert: () => q,
    update: (payload: any) => {
      if (table === 'project_action_items') db.updates.push(payload);
      st.update = payload;
      return q;
    },
    single: async () =>
      table === 'project_action_items' ? { data: st.update ? { ...db.existing, ...st.update } : db.existing, error: null } : { data: null, error: null },
    maybeSingle: async () => ({ data: null, error: null }),
    then: (res: any) => res({ data: [], error: null }),
  };
  return q;
}
vi.mock('@/lib/supabase/server', () => ({ createClient: () => ({ from: (t: string) => fakeQuery(t) }) }));

import { updateActionItem } from './actions';

beforeEach(() => {
  db.updates = [];
  db.existing = {
    id: 'a1',
    project_id: 'p1',
    title: '舊標題',
    phase: '1.2 施工階段',
    status: 'pending',
    owner: '',
    waiting_on: '',
    notes: '舊備註\n<!--WBS:wbs_keep123-->',
    lesson_learnt: '',
    due_date: null,
    started_at: null,
    completed_at: null,
    updated_at: '2026-11-01T00:00:00Z',
  };
});

describe('待辦儲存保留既有 WBS 標記', () => {
  it('改備註但不送 wbsItemId → <!--WBS:…--> 原樣保留', async () => {
    const res = await updateActionItem('a1', { title: '新標題', notes: '新備註', isPinned: false });
    expect(res.success).toBe(true);
    const notes = db.updates.find((u) => 'notes' in u)?.notes as string;
    expect(notes).toContain('新備註');
    expect(notes).toContain('<!--WBS:wbs_keep123-->');
  });

  it('只改標題（不送備註）→ 備註完全不動', async () => {
    const res = await updateActionItem('a1', { title: '只改標題' });
    expect(res.success).toBe(true);
    expect(db.updates.every((u) => !('notes' in u))).toBe(true);
  });
});
