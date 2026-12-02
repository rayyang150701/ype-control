/**
 * 回歸測試：登入驗證密碼不可用全站共用的伺服器連線。
 * 若在共用連線上呼叫 auth.signInWithPassword()，登入者身分會留在共用連線上，
 * 之後所有寫入都被 RLS 擋下（new row violates row-level security policy）。
 */
import { describe, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ shared: 0, isolated: 0 }));

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: () => ({ get: () => undefined, set: vi.fn(), delete: vi.fn() }) }));
vi.mock('@/lib/drive-upload', () => ({ deleteFileFromDrive: vi.fn() }));
vi.mock('@/lib/session', () => ({
  getSessionEmail: () => null,
  setSessionCookie: vi.fn(),
  clearSessionCookie: vi.fn(),
}));

function fakeClient(kind: 'shared' | 'isolated') {
  const q: any = {
    select: () => q,
    eq: () => q,
    ilike: () => q,
    maybeSingle: async () => ({
      data: { email: 'pm@example.com', role: 'management', status: 'active', display_name: '人員 A', department: 'PM' },
      error: null,
    }),
  };
  return {
    from: () => q,
    auth: {
      signInWithPassword: async () => {
        calls[kind]++;
        return { data: { user: { id: 'u1', user_metadata: {} } }, error: null };
      },
      admin: { listUsers: async () => ({ data: { users: [] } }) },
    },
  };
}

vi.mock('@/lib/supabase/server', () => ({
  createClient: () => fakeClient('shared'),
  createAuthCheckClient: () => fakeClient('isolated'),
}));

describe('loginUser', () => {
  it('驗證密碼用一次性連線，不碰共用的伺服器連線', async () => {
    const { loginUser } = await import('./actions');
    const r = await loginUser({ accountOrEmail: 'pm@example.com', password: 'secret123' });
    expect(r.success).toBe(true);
    expect(calls.isolated).toBe(1);
    expect(calls.shared).toBe(0);
  }, 30000); // 第一次載入 actions.ts 較慢，全部一起跑時可能超過預設 5 秒
});
