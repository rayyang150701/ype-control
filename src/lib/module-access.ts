/**
 * 頁籤／模組的「開放對象」設定（畫面與伺服器端共用；本檔不是 'use client' 也不是 'use server'）。
 *
 * 2026-12-01 Ray 調整：
 * - 合約生成工具（原合約草稿）：只開放 admin 與 CONTRACTS_EXTRA_EMAILS 裡的帳號。
 * - PM Tracker：只開放 admin。
 * - 專案檢討（原專案檢討會）：只開放 admin。
 * - 專案 KM、專案 Map：只開放 admin，其他人看不到頁籤。
 * 前三個沒權限時，億威內部（億威 PM、億威各部門）看到灰色不能點的頁籤；燁輝／其他（客戶）看不到。
 *
 * 之後要放寬，改這個檔就好（畫面、權限管制表、伺服器端都讀這裡）。
 */

export type AccessRole = 'admin' | 'management' | 'execution' | 'monitor' | 'guest';

/** 除了 admin 之外，可以使用「合約生成工具」的帳號（小寫 email） */
export const CONTRACTS_EXTRA_EMAILS: readonly string[] = ['winonalin@emmt.com.tw'];

/** 專案檢討目前只開放 admin（之後開放時改成 'by-role'） */
export const PROJECT_REVIEW_ACCESS: 'admin-only' | 'by-role' = 'admin-only';

const norm = (s?: string | null) => (s || '').trim().toLowerCase();

export function canUseContracts(role: AccessRole, email?: string | null): boolean {
  if (role === 'admin') return true;
  return role !== 'guest' && CONTRACTS_EXTRA_EMAILS.includes(norm(email));
}

export function canUsePmTracker(role: AccessRole): boolean {
  return role === 'admin';
}

export function canViewProjectReview(role: AccessRole): boolean {
  if (PROJECT_REVIEW_ACCESS === 'admin-only') return role === 'admin';
  return role !== 'guest';
}

/** 沒權限時是否顯示灰色頁籤：只有億威內部角色看得到灰色版 */
export function showsLockedTab(role: AccessRole): boolean {
  return role === 'management' || role === 'execution';
}

/**
 * 伺服器端判斷「管理者」帳號，規則與畫面端 normalizeUserRole 相同：
 * 資料庫 role 為 admin／super_admin，且（是 admin@／jamesyang@ 帳號，或部門不是 PM）。
 * 部門為 PM 的 admin 帳號在畫面上是「億威 PM」，這裡也不當管理者。
 */
export function isAdminAccount(user: { role?: string | null; department?: string | null; email?: string | null }): boolean {
  const raw = norm(user.role);
  if (raw !== 'admin' && raw !== 'super_admin') return false;
  const email = norm(user.email);
  if (email === 'admin@emmt.com.tw' || email === 'jamesyang@emmt.com.tw') return true;
  return (user.department || '').trim().toUpperCase() !== 'PM';
}
