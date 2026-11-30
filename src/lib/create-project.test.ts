/**
 * 新增專案（createPocProject／createInternalProject）的伺服器端權限與修改紀錄。
 * 直接呼叫 server action；登入 cookie、users 表、projects、audit_logs 全部用假的（不碰正式資料庫）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  email: null as string | null,
  users: {} as Record<string, { role: string; department: string; display_name: string; client_name?: string }>,
  inserts: [] as { table: string; row: any }[],
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: () => ({ get: () => undefined, set: vi.fn(), delete: vi.fn() }) }));
vi.mock('@/lib/drive-upload', () => ({ deleteFileFromDrive: vi.fn() }));
vi.mock('@/lib/session', () => ({
  getSessionEmail: () => db.email,
  setSessionCookie: vi.fn(),
  clearSessionCookie: vi.fn(),
}));

/** 最小的假 Supabase：users 依 email 查、insert 記下來並回傳 id */
function fakeQuery(table: string) {
  const state: { filter?: string; row?: any } = {};
  const q: any = {
    select: () => q,
    ilike: (_col: string, v: string) => ((state.filter = v), q),
    eq: () => q,
    in: () => q,
    order: () => q,
    limit: () => q,
    insert: (row: any) => {
      db.inserts.push({ table, row });
      state.row = { id: `${table}-new-1`, ...row };
      return q;
    },
    maybeSingle: async () => {
      if (table === 'users') return { data: state.filter ? db.users[state.filter] ?? null : null, error: null };
      return { data: null, error: null };
    },
    single: async () => ({ data: state.row ?? null, error: null }),
    then: (res: any) => res({ data: [], error: null }),
  };
  return q;
}
vi.mock('@/lib/supabase/server', () => ({ createClient: () => ({ from: (t: string) => fakeQuery(t) }) }));

import { createPocProject } from './actions';

const input = { name: '測試專案', category: '已開案' as const, caseNumber: 'T-001', source: '專案檢討會' as const };
const projectInserts = () => db.inserts.filter((x) => x.table === 'projects');
const auditInserts = () => db.inserts.filter((x) => x.table === 'audit_logs');

beforeEach(() => {
  db.email = null;
  db.inserts = [];
  db.users = {
    'admin@example.com': { role: 'admin', department: '管理部', display_name: '管理者' },
    'pm@example.com': { role: 'management', department: 'PM', display_name: '人員 A' },
    'legacy-pm@example.com': { role: 'editor', department: 'PM', display_name: '人員 B' }, // 舊版 editor＋PM 部門＝management
    'exec@example.com': { role: 'execution', department: '工程部', display_name: '人員 C' },
    'client@example.com': { role: 'monitor', department: '', display_name: '人員 D' },
    'guest@example.com': { role: 'guest', department: '', display_name: '人員 E' },
  };
});

describe('新增專案：伺服器端權限', () => {
  it('沒有登入 cookie → 請重新登入，不寫資料庫', async () => {
    const res = await createPocProject(input);
    expect(res.success).toBe(false);
    expect('needLogin' in res && res.needLogin).toBe(true);
    expect(res.message).toContain('重新登入');
    expect(db.inserts).toEqual([]);
  });

  it('cookie 裡的帳號不存在 → 請重新登入', async () => {
    db.email = 'nobody@example.com';
    const res = await createPocProject(input);
    expect(res.success).toBe(false);
    expect('needLogin' in res && res.needLogin).toBe(true);
    expect(db.inserts).toEqual([]);
  });

  it.each(['exec@example.com', 'client@example.com', 'guest@example.com'])('%s（execution／monitor／guest）→ 沒有權限', async (email) => {
    db.email = email;
    const res = await createPocProject(input);
    expect(res.success).toBe(false);
    expect(res.message).toContain('沒有新增專案的權限');
    expect(db.inserts).toEqual([]);
  });

  it.each(['admin@example.com', 'pm@example.com', 'legacy-pm@example.com'])('%s（admin／management）→ 建立成功並寫修改紀錄', async (email) => {
    db.email = email;
    const res = await createPocProject(input);
    expect(res.success).toBe(true);
    expect(projectInserts().length).toBe(1);
    expect(projectInserts()[0].row.name).toBe('測試專案');
    const audit = auditInserts();
    expect(audit.length).toBe(1);
    const a = audit[0].row;
    expect(a.action_type).toBe('PROJECT_CREATE');
    expect(a.operator_email).toBe(email);
    expect(a.operator_name).toBe(db.users[email].display_name);
    expect(a.project_name).toBe('[T-001] 測試專案');
    expect(a.metadata).toMatchObject({ caseNumber: 'T-001', category: '已開案', sourcePage: '專案檢討會' });
  });

  it('不採信前端傳來的身分：資料裡多塞欄位也一樣被擋', async () => {
    db.email = 'exec@example.com';
    const res = await createPocProject({ ...input, operator: { role: 'admin' } } as any);
    expect(res.success).toBe(false);
    expect(db.inserts).toEqual([]);
  });
});
