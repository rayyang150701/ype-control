/**
 * 新增專案（createPocProject／createInternalProject）的伺服器端權限與修改紀錄。
 * 直接呼叫 server action；登入 cookie、users 表、projects、audit_logs 全部用假的（不碰正式資料庫）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  email: null as string | null,
  users: {} as Record<string, { role: string; department: string; display_name: string; client_name?: string }>,
  inserts: [] as { table: string; row: any }[],
  updates: [] as { table: string; row: any }[],
  /** projects 表既有資料（案號撞號檢查用） */
  projects: [] as { id: string; name: string; case_number: string; on_hold_notes: string | null }[],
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
  const state: { filter?: string; row?: any; eqId?: string } = {};
  const q: any = {
    select: () => q,
    ilike: (_col: string, v: string) => ((state.filter = v), q),
    eq: (col: string, v: string) => (col === 'id' && (state.eqId = v), q),
    in: () => q,
    order: () => q,
    limit: () => q,
    insert: (row: any) => {
      db.inserts.push({ table, row });
      state.row = { id: `${table}-new-1`, ...row };
      return q;
    },
    update: (row: any) => {
      db.updates.push({ table, row });
      return q;
    },
    maybeSingle: async () => {
      if (table === 'users') return { data: state.filter ? db.users[state.filter] ?? null : null, error: null };
      return { data: null, error: null };
    },
    single: async () => {
      if (state.row) return { data: state.row, error: null };
      if (table === 'projects' && state.eqId) return { data: db.projects.find((p) => p.id === state.eqId) ?? null, error: null };
      return { data: null, error: null };
    },
    then: (res: any) => res({ data: table === 'projects' ? db.projects : [], error: null }),
  };
  return q;
}
vi.mock('@/lib/supabase/server', () => ({ createClient: () => ({ from: (t: string) => fakeQuery(t) }) }));

import { createPocProject, updateInternalProject } from './actions';

const input = { name: '測試專案', category: '已開案' as const, caseNumber: 'T-001', source: '專案檢討會' as const };
const projectInserts = () => db.inserts.filter((x) => x.table === 'projects');
const auditInserts = () => db.inserts.filter((x) => x.table === 'audit_logs');

beforeEach(() => {
  db.email = null;
  db.inserts = [];
  db.updates = [];
  db.projects = [];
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

/** on_hold_notes 裡的 meta（與 actions.ts 的 serializeProjectMeta 同格式即可被 parseProjectMeta 讀到） */
const metaNotes = (isInternal: boolean) => JSON.stringify({ isInternal });

describe('新增／編輯內部專案：案號撞號', () => {
  beforeEach(() => {
    db.email = 'admin@example.com';
    db.projects = [
      { id: 'int-35', name: '既有內部專案', case_number: '35', on_hold_notes: metaNotes(true) },
      { id: 'ext-40', name: '外部專案甲', case_number: '40', on_hold_notes: metaNotes(false) },
      { id: 'int-50', name: '要編輯的專案', case_number: '50', on_hold_notes: metaNotes(true) },
    ];
  });

  it('新增：案號和既有內部專案相同 → 擋下、不寫資料庫、訊息帶出既有專案', async () => {
    const res = await createPocProject({ ...input, caseNumber: '35' });
    expect(res.success).toBe(false);
    expect('duplicateCaseNumber' in res && res.duplicateCaseNumber).toBe(true);
    expect(res.message).toContain('案號「35」');
    expect(res.message).toContain('既有內部專案');
    expect(db.inserts).toEqual([]);
  });

  it('新增：只和外部專案同案號（刻意的內外配對）→ 照常建立', async () => {
    const res = await createPocProject({ ...input, caseNumber: '40' });
    expect(res.success).toBe(true);
    expect(projectInserts().length).toBe(1);
    expect(projectInserts()[0].row.case_number).toBe('40');
  });

  it('新增：評估案 POC 可重複', async () => {
    db.projects.push({ id: 'poc-1', name: '評估案甲', case_number: 'POC', on_hold_notes: metaNotes(true) });
    const res = await createPocProject({ name: '評估案乙', category: '評估案' });
    expect(res.success).toBe(true);
    expect(projectInserts()[0].row.case_number).toBe('POC');
  });

  it('新增：已開案帶「POC-35」會被去掉前綴成 35 → 一樣擋', async () => {
    const res = await createPocProject({ ...input, caseNumber: 'POC-35' });
    expect(res.success).toBe(false);
    expect(db.inserts).toEqual([]);
  });

  it('編輯：把案號改成別的內部專案的案號 → 擋下、不更新', async () => {
    const res = await updateInternalProject('int-50', { name: '要編輯的專案', caseNumber: '35', category: '已開案' });
    expect(res.success).toBe(false);
    expect('duplicateCaseNumber' in res && res.duplicateCaseNumber).toBe(true);
    expect(db.updates).toEqual([]);
  });

  it('編輯：案號沒改 → 照常更新（不會被自己擋）', async () => {
    const res = await updateInternalProject('int-50', { name: '新名稱', caseNumber: '50', category: '已開案' });
    expect(res.success).toBe(true);
    expect(db.updates.length).toBe(1);
  });

  it('編輯：改成外部專案的案號（配對）→ 照常更新', async () => {
    const res = await updateInternalProject('int-50', { name: '要編輯的專案', caseNumber: '40', category: '已開案' });
    expect(res.success).toBe(true);
    expect(db.updates[0].row.case_number).toBe('40');
  });
});
