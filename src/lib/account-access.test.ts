/**
 * 成員管理（新增／編輯／刪除帳號、設定密碼）的伺服器端權限，含「燁輝/管理者」(tpm_admin) 的範圍限制。
 * 直接呼叫 server action；登入 cookie、users 表、Supabase Auth 全部用假的（不碰正式資料庫）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { accountScopeOf, canManageAccount, isManagedYiehphuiAccount } from './module-access';

type Row = { uid: string; email: string; role: string; department: string; display_name: string; client_name: string };

const db = vi.hoisted(() => ({
  email: null as string | null,
  rows: [] as Row[],
  ops: [] as { kind: string; detail: any }[],
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: () => ({ get: () => undefined, set: vi.fn(), delete: vi.fn() }) }));
vi.mock('@/lib/drive-upload', () => ({ deleteFileFromDrive: vi.fn() }));
vi.mock('@/lib/audit', () => ({ recordAuditLog: vi.fn(async () => {}), getAuditLogs: vi.fn() }));
vi.mock('@/lib/session', () => ({
  getSessionEmail: () => db.email,
  setSessionCookie: vi.fn(),
  clearSessionCookie: vi.fn(),
}));

function fakeUsers() {
  const f: { col?: string; val?: string } = {};
  let mode: 'select' | 'delete' | 'update' = 'select';
  let payload: any = null;
  const match = () => db.rows.filter((r) => (f.col ? String((r as any)[f.col] ?? '').toLowerCase() === String(f.val).toLowerCase() : true));
  const q: any = {
    select: () => q,
    eq: (col: string, val: string) => ((f.col = col), (f.val = val), q),
    ilike: (col: string, val: string) => ((f.col = col), (f.val = val), q),
    order: () => q,
    delete: () => ((mode = 'delete'), q),
    update: (p: any) => ((mode = 'update'), (payload = p), q),
    upsert: async (row: any) => {
      db.ops.push({ kind: 'users.upsert', detail: row });
      return { error: null };
    },
    maybeSingle: async () => ({ data: match()[0] ?? null, error: null }),
    then: (res: any) => {
      if (mode === 'delete') db.ops.push({ kind: 'users.delete', detail: f.val });
      if (mode === 'update') db.ops.push({ kind: 'users.update', detail: { uid: f.val, ...payload } });
      return res({ data: match(), error: null });
    },
  };
  return q;
}

const auth = {
  admin: {
    createUser: async (p: any) => (db.ops.push({ kind: 'auth.create', detail: p }), { data: { user: { id: 'new-uid' } }, error: null }),
    listUsers: async () => ({ data: { users: db.rows.map((r) => ({ id: r.uid, email: r.email })) } }),
    getUserById: async (id: string) => ({ data: { user: db.rows.find((r) => r.uid === id) ? { id } : null } }),
    updateUserById: async (id: string, p: any) => (db.ops.push({ kind: 'auth.update', detail: { id, ...p } }), { error: null }),
    deleteUser: async (id: string) => (db.ops.push({ kind: 'auth.delete', detail: id }), { error: null }),
  },
};

vi.mock('@/lib/supabase/server', () => ({
  createClient: () => ({ from: () => fakeUsers(), auth }),
  createAuthCheckClient: () => ({}),
}));

import { createUser, deleteUser, resetUserPassword, updateUser } from './actions';

const ROWS: Row[] = [
  { uid: 'u-admin', email: 'jamesyang@emmt.com.tw', role: 'admin', department: '管理部', display_name: '管理者', client_name: '億威電子' },
  { uid: 'u-pm', email: 'pm@emmt.com.tw', role: 'management', department: 'PM', display_name: 'PM', client_name: '億威電子' },
  { uid: 'u-tpmadmin', email: 'boss@yiehphui.com.tw', role: 'tpm_admin', department: 'TPM', display_name: '燁輝主管', client_name: '燁輝' },
  { uid: 'u-tpmadmin2', email: 'boss2@yiehphui.com.tw', role: 'tpm_admin', department: 'TPM', display_name: '燁輝主管2', client_name: '燁輝' },
  { uid: 'u-tpm', email: 'c123@yiehphui.com.tw', role: 'monitor', department: 'TPM', display_name: '燁輝 TPM', client_name: '燁輝' },
  { uid: 'u-partner', email: 'partner@other.com', role: 'monitor', department: '外部', display_name: '外部夥伴', client_name: '燁輝' },
];

const form = (over: Partial<Parameters<typeof createUser>[0]> = {}) => ({
  displayName: '新 TPM',
  email: 'new1@yiehphui.com.tw',
  password: 'abc12345',
  role: 'admin' as const, // 故意送管理者，伺服器要強制改成燁輝/其他
  status: 'active' as const,
  department: 'TPM',
  clientName: '億威電子',
  ...over,
});


beforeEach(() => {
  db.email = null;
  db.rows = ROWS.map((r) => ({ ...r }));
  db.ops = [];
});

describe('帳號管理規則（純函式）', () => {
  it('範圍：管理者全部、燁輝/管理者只管燁輝、其他不能管', () => {
    expect(accountScopeOf({ role: 'admin', department: '管理部', email: 'x@emmt.com.tw' })).toBe('all');
    expect(accountScopeOf({ role: 'admin', department: 'PM', email: 'x@emmt.com.tw' })).toBe('none'); // 畫面上是億威 PM
    expect(accountScopeOf({ role: 'tpm_admin', email: 'b@yiehphui.com.tw' })).toBe('yiehphui');
    expect(accountScopeOf({ role: 'management', department: 'PM' })).toBe('none');
    expect(accountScopeOf({ role: 'monitor' })).toBe('none');
  });
  it('燁輝一般帳號：公司燁輝＋@yiehphui.com.tw＋一般燁輝角色', () => {
    expect(isManagedYiehphuiAccount({ role: 'monitor', email: 'a@yiehphui.com.tw', clientName: '燁輝' })).toBe(true);
    expect(isManagedYiehphuiAccount({ role: 'tpm_admin', email: 'a@yiehphui.com.tw', clientName: '燁輝' })).toBe(false);
    expect(isManagedYiehphuiAccount({ role: 'monitor', email: 'a@other.com', clientName: '燁輝' })).toBe(false);
    expect(isManagedYiehphuiAccount({ role: 'monitor', email: 'a@yiehphui.com.tw', clientName: '億威電子' })).toBe(false);
    expect(isManagedYiehphuiAccount({ role: 'management', email: 'a@yiehphui.com.tw', clientName: '燁輝' })).toBe(false);
    expect(isManagedYiehphuiAccount({ role: 'editor', department: 'PM', email: 'a@yiehphui.com.tw', clientName: '燁輝' })).toBe(false);
    expect(canManageAccount('yiehphui', { role: 'monitor', email: 'a@yiehphui.com.tw', clientName: '燁輝' }, true)).toBe(false);
  });
});

describe('成員管理：伺服器端權限', () => {
  it('沒有登入 cookie：全部拒絕，且不寫入', async () => {
    expect((await createUser(form())).success).toBe(false);
    expect((await deleteUser('u-tpm')).success).toBe(false);
    expect((await resetUserPassword('u-tpm', 'abc12345')).success).toBe(false);
    expect(db.ops).toHaveLength(0);
  });

  it('億威 PM、一般燁輝帳號：不能管理別人的帳號', async () => {
    for (const email of ['pm@emmt.com.tw', 'c123@yiehphui.com.tw']) {
      db.email = email;
      expect((await createUser(form())).success).toBe(false);
      expect((await deleteUser('u-partner')).success).toBe(false);
      expect((await resetUserPassword('u-admin', 'abc12345')).success).toBe(false);
    }
    expect(db.ops).toHaveLength(0);
  });

  it('每個人都可以改自己的密碼', async () => {
    db.email = 'pm@emmt.com.tw';
    expect((await resetUserPassword('u-pm', 'abc12345')).success).toBe(true);
  });

  it('燁輝/管理者新增帳號：強制燁輝/其他、公司燁輝；email 必須是燁輝網域、不可覆蓋既有帳號', async () => {
    db.email = 'boss@yiehphui.com.tw';
    const ok = await createUser(form());
    expect(ok.success).toBe(true);
    const row = db.ops.find((o) => o.kind === 'users.upsert')!.detail;
    expect(row.role).toBe('monitor');
    expect(row.client_name).toBe('燁輝');

    db.ops = [];
    expect((await createUser(form({ email: 'x@emmt.com.tw' }))).success).toBe(false);
    expect((await createUser(form({ email: 'boss2@yiehphui.com.tw' }))).success).toBe(false); // 既有燁輝/管理者
    expect(db.ops).toHaveLength(0);
  });

  it('燁輝/管理者：可以改燁輝帳號密碼、刪除燁輝帳號', async () => {
    db.email = 'boss@yiehphui.com.tw';
    expect((await resetUserPassword('u-tpm', 'abc12345')).success).toBe(true);
    expect((await deleteUser('u-tpm')).success).toBe(true);
    expect(db.ops.some((o) => o.kind === 'users.delete' && o.detail === 'u-tpm')).toBe(true);
  });

  it('燁輝/管理者：碰不到億威、PM、管理者、其他燁輝/管理者、非燁輝網域帳號，也不能刪自己', async () => {
    db.email = 'boss@yiehphui.com.tw';
    for (const uid of ['u-admin', 'u-pm', 'u-tpmadmin2', 'u-partner', 'u-tpmadmin', 'admin-master']) {
      expect((await deleteUser(uid)).success).toBe(false);
      if (uid !== 'u-tpmadmin') expect((await resetUserPassword(uid, 'abc12345')).success).toBe(false);
    }
    expect(db.ops).toHaveLength(0);
  });

  it('燁輝/管理者編輯燁輝帳號：不能把人升成 PM／管理者、不能改到非燁輝網域', async () => {
    db.email = 'boss@yiehphui.com.tw';
    const base = { displayName: '燁輝 TPM', email: 'c123@yiehphui.com.tw', status: 'active' as const, department: 'TPM', clientName: '億威電子' };
    const res = await updateUser('u-tpm', { ...base, role: 'admin' });
    expect(res.success).toBe(true);
    const upd = db.ops.find((o) => o.kind === 'users.update')!.detail;
    expect(upd.role).toBe('monitor');
    expect(upd.client_name).toBe('燁輝');

    db.ops = [];
    expect((await updateUser('u-tpm', { ...base, role: 'monitor', email: 'c123@emmt.com.tw' })).success).toBe(false);
    expect((await updateUser('u-pm', { ...base, role: 'monitor' })).success).toBe(false);
    expect(db.ops).toHaveLength(0);
  });

  it('管理者：維持原本可管理全部帳號', async () => {
    db.email = 'jamesyang@emmt.com.tw';
    expect((await deleteUser('u-pm')).success).toBe(true);
    expect((await resetUserPassword('u-tpmadmin', 'abc12345')).success).toBe(true);
    expect(db.ops.length).toBeGreaterThan(0);
  });
});
