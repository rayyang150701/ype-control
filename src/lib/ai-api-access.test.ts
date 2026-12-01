/**
 * AI 接口（AI 分析、AI 智慧診斷對話、AI 快速輸入）的伺服器端權限：只開放管理者。
 * 登入 cookie、users 表全部用假的；被擋下時不讀任何專案資料。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ email: null as string | null, reads: 0 }));

const USERS: Record<string, { role: string; department: string; displayName: string }> = {
  'jamesyang@emmt.com.tw': { role: 'admin', department: '管理部', displayName: '管理者' },
  'pm@emmt.com.tw': { role: 'management', department: 'PM', displayName: 'PM' },
  'pmadmin@emmt.com.tw': { role: 'admin', department: 'PM', displayName: 'PM 部門的 admin' }, // 畫面上是億威 PM
  'boss@yiehphui.com.tw': { role: 'tpm_admin', department: 'TPM', displayName: '燁輝/管理者' },
};

vi.mock('@/lib/session', () => ({ getSessionEmail: () => state.email }));
vi.mock('@/lib/actions', () => ({
  syncCurrentUser: async (email: string) => USERS[email] ?? null,
  getActionItems: async () => (state.reads++, []),
  getFullProjects: async () => (state.reads++, []),
  getClients: async () => (state.reads++, []),
  getUsers: async () => (state.reads++, []),
}));
vi.mock('@/lib/ai-todo-data', () => ({ getAiTodoScope: async () => (state.reads++, { projects: [], items: [] }) }));

import { POST as analyze } from '@/app/api/ai/analyze-project/route';
import { POST as chat } from '@/app/api/ai/chat/route';
import { POST as parseTodo } from '@/app/api/ai/parse-todo/route';

const req = (body: any) => new Request('http://localhost/api', { method: 'POST', body: JSON.stringify(body) }) as any;
const routes = [
  ['analyze-project', () => analyze(req({}))],
  ['chat', () => chat(req({ messages: [{ role: 'user', content: '哪個專案延誤最多？' }] }))],
  ['parse-todo', () => parseTodo(req({ text: '明天跟催燁輝採購' }))],
] as const;

beforeEach(() => {
  state.email = null;
  state.reads = 0;
});

describe('AI 接口只開放管理者', () => {
  it('沒有登入 cookie → 401，且不讀資料', async () => {
    for (const [, call] of routes) expect((await call()).status).toBe(401);
    expect(state.reads).toBe(0);
  });

  it('億威 PM、PM 部門的 admin、燁輝/管理者 → 403，且不讀資料', async () => {
    for (const email of ['pm@emmt.com.tw', 'pmadmin@emmt.com.tw', 'boss@yiehphui.com.tw']) {
      state.email = email;
      for (const [, call] of routes) expect((await call()).status).toBe(403);
    }
    expect(state.reads).toBe(0);
  });

  it('管理者可以使用', async () => {
    state.email = 'jamesyang@emmt.com.tw';
    const res = await analyze(req({}));
    expect(res.status).toBe(200);
    expect((await res.json()).success).toBe(true);
    expect(state.reads).toBeGreaterThan(0);
  });
});
