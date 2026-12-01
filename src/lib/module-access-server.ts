/**
 * 伺服器端的模組開放檢查（只給 Route Handler／Server Action 用；本檔不是 'use server'）。
 * 身分以登入時伺服器簽發的 httpOnly cookie 為準（src/lib/session.ts），不採信前端傳來的 email。
 * 開放對象的規則在 src/lib/module-access.ts。
 */
import { syncCurrentUser } from '@/lib/actions';
import { getSessionEmail } from '@/lib/session';
import { CONTRACTS_EXTRA_EMAILS, isAdminAccount } from '@/lib/module-access';

export type SessionAccess =
  | { ok: true; email: string; displayName: string; isAdmin: boolean }
  | { ok: false; status: 401 | 403; message: string };

/** 目前登入者（cookie → users 表）。沒 cookie 或查無帳號時回傳失敗原因。 */
export async function getSessionAccess(): Promise<SessionAccess> {
  const email = getSessionEmail();
  if (!email) return { ok: false, status: 401, message: '為了確認身分，請重新登入一次' };
  const user = await syncCurrentUser(email);
  if (!user) return { ok: false, status: 403, message: '查無此帳號權限' };
  return {
    ok: true,
    email,
    displayName: user.displayName || email,
    isAdmin: isAdminAccount({ role: user.role, department: user.department, email }),
  };
}

/** 合約生成工具：admin 或 CONTRACTS_EXTRA_EMAILS */
export async function authorizeContracts(): Promise<SessionAccess> {
  const access = await getSessionAccess();
  if (!access.ok) return access;
  if (access.isAdmin || CONTRACTS_EXTRA_EMAILS.includes(access.email)) return access;
  return { ok: false, status: 403, message: '「合約生成工具」目前僅開放管理者與指定帳號使用' };
}

/** PM Tracker：目前只開放 admin */
export async function authorizePmTracker(): Promise<SessionAccess> {
  const access = await getSessionAccess();
  if (!access.ok) return access;
  if (access.isAdmin) return access;
  return { ok: false, status: 403, message: 'EMMT PM Tracker 目前僅開放管理者使用' };
}

/** AI 分析、AI 智慧診斷、AI 快速輸入：只開放管理者（畫面上同樣只有管理者看得到） */
export async function authorizeAdminAi(): Promise<SessionAccess> {
  const access = await getSessionAccess();
  if (!access.ok) return access;
  if (access.isAdmin) return access;
  return { ok: false, status: 403, message: 'AI 分析功能目前僅開放管理者使用' };
}
