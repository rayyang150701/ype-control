/**
 * 內部專案「案號重複」檢查。
 *
 * 為什麼要擋：getAllProjectsForInternal 會用案號去重（同案號只留一筆：有待辦的優先，否則留最新），
 * 所以兩個同案號的內部專案，其中一個會在「專案待辦」「專案檢討」完全消失（只剩直接網址進得去），
 * 或把原本的專案擠掉。2026-12-04 匯入舊排程時就發生過（案號 35）。
 *
 * 不擋的情況：
 * - 空白、POC、PUR 開頭：評估案／請購案本來就共用代碼，各自獨立。
 * - 外部專案（meta.isInternal === false）：同名、同案號的「內部＋外部」一組是刻意的配對，不算重複。
 */

export type CaseNumberCandidate = {
  id: string;
  name: string | null;
  case_number: string | null;
  /** 來自 on_hold_notes 的 meta.isInternal；undefined＝舊資料（在內部清單中視為內部專案） */
  isInternal?: boolean;
};

/** 這個案號需不需要檢查重複（空白、POC、PUR 開頭不檢查） */
export function isGuardedCaseNumber(caseNumber: string | null | undefined): boolean {
  const c = (caseNumber ?? '').trim().toUpperCase();
  if (!c) return false;
  if (c === 'POC') return false;
  if (c.startsWith('PUR')) return false;
  return true;
}

/**
 * 找出和 caseNumber 撞號的其他內部專案（找不到回 null）。
 * excludeId：編輯時排除自己。
 */
export function findInternalCaseNumberConflict(
  caseNumber: string | null | undefined,
  candidates: CaseNumberCandidate[],
  excludeId?: string,
): CaseNumberCandidate | null {
  if (!isGuardedCaseNumber(caseNumber)) return null;
  const target = String(caseNumber).trim();
  for (const p of candidates) {
    if (excludeId && p.id === excludeId) continue;
    if (p.isInternal === false) continue; // 外部專案＝刻意的內外配對
    if ((p.case_number ?? '').trim() === target) return p;
  }
  return null;
}

export function duplicateCaseNumberMessage(caseNumber: string, existing: CaseNumberCandidate): string {
  return `案號「${caseNumber.trim()}」已被內部專案「${existing.name || '（未命名）'}」使用。同案號的內部專案在「專案待辦」「專案檢討」只會顯示一筆，請改用其他案號。（同案號的外部專案配對不受影響）`;
}
