/**
 * 頁籤／模組的「開放對象」設定（畫面與伺服器端共用；本檔不是 'use client' 也不是 'use server'）。
 *
 * 2026-12-01 Ray 調整：
 * - 合約生成工具（原合約草稿）：只開放 admin 與 CONTRACTS_EXTRA_EMAILS 裡的帳號。
 * - PM Tracker：只開放 admin。
 * - 專案檢討（原專案檢討會）：只開放 admin。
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

/** 常用工具（完工單／出貨單）：開放給內部團隊角色（管理者、PM、各部門）；客戶與訪客看不到 */
export function canUseCommonTools(role: AccessRole): boolean {
  return role === 'admin' || role === 'management' || role === 'execution';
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

// ── 帳號管理範圍（2026-12-01 新增「燁輝/管理者」tpm_admin）────────────────
//
// - 管理者（isAdminAccount）：可管理所有帳號（原本行為）。
// - 燁輝/管理者（users.role = 'tpm_admin'）：本身權限與「燁輝/其他」相同，另外可以管理「燁輝一般帳號」：
//     新增（角色固定燁輝/其他、公司固定燁輝、email 必須是 @yiehphui.com.tw）、編輯、改／重設密碼、刪除。
//   碰不到億威任何部門、PM、管理者，也碰不到其他燁輝/管理者與自己的帳號（自己的密碼從右上角改）。
//   刪除只刪帳號，該帳號提過的 MA回饋等資料保留。
// - 所有人都可以改自己的密碼。

export const TPM_ADMIN_ROLE = 'tpm_admin';
export const YIEHPHUI_COMPANY = '燁輝';
export const YIEHPHUI_EMAIL_DOMAIN = '@yiehphui.com.tw';

export type AccountScope = 'all' | 'yiehphui' | 'none';

export function isTpmAdminRole(role?: string | null): boolean {
  return norm(role) === TPM_ADMIN_ROLE;
}

export function accountScopeOf(user: { role?: string | null; department?: string | null; email?: string | null }): AccountScope {
  if (isAdminAccount(user)) return 'all';
  if (isTpmAdminRole(user.role)) return 'yiehphui';
  return 'none';
}

export function isYiehphuiEmail(email?: string | null): boolean {
  const e = norm(email);
  return e.length > YIEHPHUI_EMAIL_DOMAIN.length && e.endsWith(YIEHPHUI_EMAIL_DOMAIN);
}

/** 燁輝/管理者可以管理的帳號：公司別＝燁輝、email＝@yiehphui.com.tw、角色是一般燁輝帳號（不含燁輝/管理者） */
export function isManagedYiehphuiAccount(target: {
  role?: string | null;
  department?: string | null;
  email?: string | null;
  clientName?: string | null;
}): boolean {
  if ((target.clientName || '').trim() !== YIEHPHUI_COMPANY) return false;
  if (!isYiehphuiEmail(target.email)) return false;
  const raw = norm(target.role);
  if (raw === 'monitor' || raw === 'viewer') return true;
  // 舊版 editor：部門 PM 的是億威 PM，其餘視同燁輝一般帳號
  return raw === 'editor' && (target.department || '').trim().toUpperCase() !== 'PM';
}

/** 能不能對這個帳號做管理動作（編輯、改密碼、刪除）。self＝目標就是自己 */
export function canManageAccount(scope: AccountScope, target: Parameters<typeof isManagedYiehphuiAccount>[0], self: boolean): boolean {
  if (scope === 'all') return true;
  if (scope === 'yiehphui') return !self && isManagedYiehphuiAccount(target);
  return false;
}

// ── 伺服器端的角色判斷（和畫面端 admin-context 的 normalizeUserRole 同一套規則）──────────
//
// 畫面上看到的角色（admin／management／execution／monitor／guest）在伺服器端用同一套規則推得，
// 才不會出現「畫面有按鈕、伺服器卻拒絕」或反過來的情況。資料來源是 users 表（syncCurrentUser）。

export function accessRoleOf(user: {
  role?: string | null;
  department?: string | null;
  email?: string | null;
  company?: string | null;
}): AccessRole {
  const raw = norm(user.role);
  const dept = (user.department || '').trim().toUpperCase();
  if (raw === 'admin' || raw === 'super_admin') return isAdminAccount(user) ? 'admin' : 'management';
  if (raw === 'management' || raw === 'execution' || raw === 'monitor' || raw === 'guest') return raw;
  if (raw === TPM_ADMIN_ROLE) return 'monitor';
  if (raw === 'editor') {
    if (dept === 'PM') return 'management';
    if ((user.company || '') === YIEHPHUI_COMPANY || isYiehphuiEmail(user.email)) return 'monitor';
    if ((user.company || '') === INTERNAL_COMPANY) return 'execution';
    return 'monitor';
  }
  if (raw === 'viewer') return 'monitor';
  return 'guest';
}

/** 公司內部帳號的公司名稱（users.client_name；舊版 editor 帳號靠它判斷是不是 execution，同 normalizeUserRole） */
export const INTERNAL_COMPANY = '億威電子';

/**
 * 假日管理（專案行程、專案檢討的「假日管理」）可以新增／修改／刪除假日的角色。
 * 2026-12-02 Ray 決定：只有 admin 與 management。
 * 其他能開假日管理的人（例如 execution）只能看清單，看不到新增／編輯／刪除（對話框 readOnly）。
 * 畫面（專案行程、專案檢討）與伺服器（saveHolidaysBatch／deleteHoliday）都讀這個設定。
 */
export const HOLIDAY_EDIT_ROLES: readonly AccessRole[] = ['admin', 'management'];

export function canEditHolidays(role: AccessRole): boolean {
  return HOLIDAY_EDIT_ROLES.includes(role);
}
