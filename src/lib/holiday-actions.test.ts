/**
 * 假日管理的伺服器端權限與修改紀錄（saveHolidaysBatch／deleteHoliday）。
 * 直接呼叫 server action；登入 cookie、users 表、資料庫全部用假的（不碰正式資料庫）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  email: null as string | null,
  users: {} as Record<string, { role: string; department: string; display_name: string; client_name?: string }>,
  holidaysNotes: '[]',
  writes: [] as { table: string; op: string; row: any }[],
}));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: () => ({ get: () => undefined, set: vi.fn(), delete: vi.fn() }) }));
vi.mock('@/lib/drive-upload', () => ({ deleteFileFromDrive: vi.fn() }));
vi.mock('@/lib/session', () => ({ getSessionEmail: () => db.email, setSessionCookie: vi.fn(), clearSessionCookie: vi.fn() }));

function fakeQuery(table: string) {
  const st: { filter?: string } = {};
  const q: any = {
    select: () => q,
    eq: () => q,
    in: () => q,
    order: () => q,
    limit: () => q,
    ilike: (_c: string, v: string) => ((st.filter = v), q),
    insert: (row: any) => (db.writes.push({ table, op: 'insert', row }), q),
    upsert: (row: any) => (db.writes.push({ table, op: 'upsert', row }), Promise.resolve({ data: null, error: null })),
    maybeSingle: async () => {
      if (table === 'users') return { data: st.filter ? db.users[st.filter] ?? null : null, error: null };
      if (table === 'clients') return { data: { notes: db.holidaysNotes }, error: null };
      return { data: null, error: null };
    },
    single: async () => ({ data: null, error: null }),
    then: (res: any) => res({ data: [], error: null }),
  };
  return q;
}
vi.mock('@/lib/supabase/server', () => ({ createClient: () => ({ from: (t: string) => fakeQuery(t) }) }));

import { deleteHoliday, saveHolidaysBatch } from './actions';
import { INTERNAL_COMPANY, YIEHPHUI_COMPANY, accessRoleOf } from './module-access';

const HOLIDAY = { id: 'h-2028-01-03', date: '2028-01-03', name: '測試假日', category: '公司假' };
const holidayWrites = () => db.writes.filter((w) => w.table === 'clients');
const audits = () => db.writes.filter((w) => w.table === 'audit_logs');

beforeEach(() => {
  db.email = null;
  db.writes = [];
  db.holidaysNotes = JSON.stringify([{ id: 'h-2028-01-04', date: '2028-01-04', name: '舊假日', category: '補假' }]);
  db.users = {
    'admin@example.com': { role: 'admin', department: '管理部', display_name: '管理者' },
    'pm@example.com': { role: 'management', department: 'PM', display_name: '人員 A' },
    'exec@example.com': { role: 'execution', department: '工程部', display_name: '人員 B' },
    'client@example.com': { role: 'monitor', department: '', display_name: '人員 C' },
    'guest@example.com': { role: 'guest', department: '', display_name: '人員 D' },
  };
});

describe('假日管理：伺服器端權限', () => {
  it('沒有登入 cookie → 請重新登入，不寫資料庫', async () => {
    const res = await saveHolidaysBatch([HOLIDAY]);
    expect(res.success).toBe(false);
    expect('needLogin' in res && res.needLogin).toBe(true);
    expect(db.writes).toEqual([]);
    const del = await deleteHoliday('2028-01-04');
    expect(del.success).toBe(false);
    expect(db.writes).toEqual([]);
  });

  it.each(['exec@example.com', 'client@example.com', 'guest@example.com'])('%s（execution、monitor、guest）→ 沒有修改假日的權限', async (email) => {
    db.email = email;
    for (const res of [await saveHolidaysBatch([HOLIDAY]), await deleteHoliday('2028-01-04')]) {
      expect(res.success).toBe(false);
      expect(res.message).toContain('沒有修改假日的權限');
    }
    expect(db.writes).toEqual([]);
  });

  it.each(['admin@example.com', 'pm@example.com'])('%s（admin、management）→ 儲存成功並寫修改紀錄', async (email) => {
    db.email = email;
    const res = await saveHolidaysBatch([HOLIDAY]);
    expect(res.success).toBe(true);
    const saved = JSON.parse(holidayWrites()[0].row.notes);
    expect(saved.map((h: any) => h.date).sort()).toEqual(['2028-01-03', '2028-01-04']);
    expect(audits().length).toBe(1);
    expect(audits()[0].row.action_label).toBe('假日管理：儲存假日');
    expect(audits()[0].row.operator_email).toBe(email);
  });

  it('刪除：寫修改紀錄，記下刪了哪一天', async () => {
    db.email = 'admin@example.com';
    const res = await deleteHoliday('2028-01-04');
    expect(res.success).toBe(true);
    expect(JSON.parse(holidayWrites()[0].row.notes)).toEqual([]);
    expect(audits()[0].row.summary).toContain('舊假日');
  });
});

describe('accessRoleOf：伺服器端角色和畫面同一套規則', () => {
  it.each([
    [{ role: 'admin', department: '管理部' }, 'admin'],
    [{ role: 'admin', department: 'PM' }, 'management'],
    [{ role: 'super_admin', department: '' }, 'admin'],
    [{ role: 'management', department: '' }, 'management'],
    [{ role: 'execution', department: '' }, 'execution'],
    [{ role: 'tpm_admin', department: '' }, 'monitor'],
    [{ role: 'editor', department: 'PM' }, 'management'],
    [{ role: 'editor', department: '', company: INTERNAL_COMPANY }, 'execution'],
    [{ role: 'editor', department: '', company: YIEHPHUI_COMPANY }, 'monitor'],
    [{ role: 'viewer', department: '' }, 'monitor'],
    [{ role: '', department: '' }, 'guest'],
  ] as const)('%o → %s', (user, expected) => {
    expect(accessRoleOf(user)).toBe(expected);
  });
});
