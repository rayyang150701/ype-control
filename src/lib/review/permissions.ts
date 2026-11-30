/**
 * 檢討會／實際進度的編輯權限（純函式；伺服器端與畫面共用同一套判斷）。
 *
 * 規則（規格 6.1＋本軌道任務）
 * - admin：全部專案可改。
 * - 其他內部角色（management／execution）：只能改自己是 responsiblePm 的專案。
 * - monitor（客戶）、guest：只能看。
 *
 * 角色判斷：伺服器端以 users 表的 role 為準（見 serverRoleFromDb）。
 * 畫面端沿用 admin-context 的 normalizeUserRole 結果。兩者差異：
 * 資料庫標記 admin 但部門為 PM 的帳號，畫面端會降為 management，
 * 伺服器端仍視為 admin（以資料庫為準）。畫面只會更保守，不會多給權限。
 *
 * ⚠ admin-context 是 'use client' 模組，伺服器端無法呼叫 normalizeUserRole，
 *   所以這裡另寫一份；日後建議把角色判斷搬到共用檔，兩邊一起用。
 */

export type ReviewRole = 'admin' | 'management' | 'execution' | 'monitor' | 'guest';

/** 伺服器端：users 表的 role → 檢討會用的角色 */
export function serverRoleFromDb(input: { role?: string | null; department?: string | null }): ReviewRole {
  const raw = (input.role || '').toLowerCase();
  if (raw === 'admin' || raw === 'super_admin') return 'admin';
  if (raw === 'management' || raw === 'execution' || raw === 'monitor' || raw === 'guest') return raw;
  // 舊版角色：editor 且部門為 PM → management；其他舊版角色一律只讀（保守處理）
  if (raw === 'editor' && (input.department || '').toUpperCase() === 'PM') return 'management';
  if (raw === 'editor' || raw === 'viewer') return 'monitor';
  return 'guest';
}

/** 「Alice、Bob / carol」→ ['alice','bob','carol'] */
export function splitPersonNames(s: string | null | undefined): string[] {
  return (s || '')
    .split(/[、,，/／;；|\n]+/)
    .map((x) => x.replace(/["'“”]/g, '').trim().toLowerCase())
    .filter(Boolean);
}

export interface PersonIdentity {
  displayName?: string | null;
  email?: string | null;
  username?: string | null;
}

/** responsiblePm（名字文字）是否指這個人：比對顯示名稱、email、email 帳號名（不分大小寫） */
export function isResponsiblePerson(responsiblePm: string | null | undefined, person: PersonIdentity): boolean {
  const names = splitPersonNames(responsiblePm);
  if (!names.length) return false;
  const email = (person.email || '').trim().toLowerCase();
  const candidates = [person.displayName, person.username, email, email.split('@')[0]]
    .map((x) => (x || '').trim().toLowerCase())
    .filter(Boolean);
  return names.some((n) => candidates.includes(n));
}

export function canEditReviewProject(role: ReviewRole, responsiblePm: string | null | undefined, person: PersonIdentity): boolean {
  if (role === 'admin') return true;
  if (role === 'monitor' || role === 'guest') return false;
  return isResponsiblePerson(responsiblePm, person);
}
