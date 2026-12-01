/**
 * 計畫排程寫入的伺服器端權限：直接呼叫 server action（登入 cookie、users 表、資料庫都用假的），
 * 確認非管理員在伺服器端就被擋下、完全不碰資料庫。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  email: null as string | null,
  dbTouched: 0,
}));

const USERS: Record<string, { role: string; department: string; displayName: string }> = {
  'pm@example.com': { role: 'editor', department: 'PM', displayName: '人員 A' }, // 舊版 editor＋PM 部門＝management
  'admin@example.com': { role: 'admin', department: '管理部', displayName: '管理者' },
  'client@example.com': { role: 'monitor', department: '', displayName: '人員 C' },
};

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/headers', () => ({ cookies: () => ({ get: () => undefined, set: vi.fn() }) }));
vi.mock('@/lib/session', () => ({
  getSessionEmail: () => state.email,
  setSessionCookie: vi.fn(),
  clearSessionCookie: vi.fn(),
}));
vi.mock('@/lib/audit', () => ({ recordAuditLog: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: () => {
    state.dbTouched++;
    throw new Error('測試中不應該碰資料庫');
  },
}));
vi.mock('@/lib/actions', () => ({
  syncCurrentUser: async (email: string) => (USERS[email] ? { ...USERS[email], email } : null),
  // 人員 A 是這個專案的負責 PM
  getProjectInfoForReview: async (id: string) => ({ id, name: '專案 X', caseNumber: '', responsiblePm: '人員 A', clientName: '' }),
  getHolidays: async () => [],
  getAllProjectsForInternal: async () => [],
  getUsers: async () => [],
  createActionItem: vi.fn(),
}));

import { lockPlanBaselineAction, publishPlanVersionAction, savePlanDraftAction } from './plan-actions';
import { authorizeEdit } from './server-auth';
import { planFromTemplate } from './plan';
import { PLAN_TEMPLATES } from './templates';
import { PROJECT_REVIEW_ACCESS } from '@/lib/module-access';

// 2026-12-01 起「專案檢討」只開放管理者：非管理者在伺服器端一律先被這句擋下
const REVIEW_LOCKED = PROJECT_REVIEW_ACCESS === 'admin-only';
const LOCKED_MSG = '「專案檢討」目前僅開放管理者使用';

const doc = planFromTemplate(PLAN_TEMPLATES[0], '2026-12-01');

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:59999';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'dummy';
  state.email = null;
  state.dbTouched = 0;
});

describe('計畫排程寫入：伺服器端權限', () => {
  it('負責 PM（非管理員）：儲存草稿、鎖定、另存新版本都被拒絕，且不碰資料庫', async () => {
    state.email = 'pm@example.com';
    for (const res of [
      await savePlanDraftAction('proj-1', doc),
      await lockPlanBaselineAction('proj-1', doc),
      await publishPlanVersionAction('proj-1', doc, '原因'),
    ]) {
      expect(res.success).toBe(false);
      if (!res.success) expect(res.message).toContain(REVIEW_LOCKED ? LOCKED_MSG : '僅管理員');
    }
    expect(state.dbTouched).toBe(0);
  });

  it('同一個負責 PM：實際進度／F/A／C/A 只在專案檢討開放給 PM 後才可編輯', async () => {
    state.email = 'pm@example.com';
    expect((await authorizeEdit('proj-1', 'review')).ok).toBe(!REVIEW_LOCKED);
    expect((await authorizeEdit('proj-1', 'plan')).ok).toBe(false);
  });

  it('客戶帳號：只能檢視', async () => {
    state.email = 'client@example.com';
    const res = await savePlanDraftAction('proj-1', doc);
    expect(res.success).toBe(false);
    if (!res.success) expect(res.message).toContain(REVIEW_LOCKED ? LOCKED_MSG : '只能檢視');
  });

  it('沒有登入 cookie：請重新登入', async () => {
    const res = await savePlanDraftAction('proj-1', doc);
    expect(res.success).toBe(false);
    if (!res.success) expect(res.needLogin).toBe(true);
  });

  it('管理員通過權限檢查，接著才檢查內容（壞資料在寫入前就被擋）', async () => {
    state.email = 'admin@example.com';
    expect((await authorizeEdit('proj-1', 'plan')).ok).toBe(true);
    const res = await savePlanDraftAction('proj-1', { ...doc, tasks: [] });
    expect(res.success).toBe(false);
    if (!res.success) expect(res.message).toContain('至少要有一個任務');
    expect(state.dbTouched).toBe(0);
  });
});
