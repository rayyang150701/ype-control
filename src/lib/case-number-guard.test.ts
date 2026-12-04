/**
 * 內部專案案號撞號檢查（純函式）。
 */
import { describe, expect, it } from 'vitest';
import { duplicateCaseNumberMessage, findInternalCaseNumberConflict, isGuardedCaseNumber } from './case-number-guard';

const existing = [
  { id: 'int-35', name: '酸洗一線表面檢測', case_number: '35', isInternal: true },
  { id: 'ext-40', name: '外部專案甲', case_number: '40', isInternal: false },
  { id: 'legacy-41', name: '舊資料專案', case_number: ' 41 ' }, // 沒有 isInternal 的舊資料
  { id: 'poc-1', name: '評估案甲', case_number: 'POC', isInternal: true },
  { id: 'pur-1', name: '請購案甲', case_number: 'PUR', isInternal: true },
];

describe('isGuardedCaseNumber', () => {
  it.each(['', '   ', null, undefined, 'POC', 'poc', 'PUR', 'PUR-001', 'pur123'])('%s → 不檢查', (c) => {
    expect(isGuardedCaseNumber(c as any)).toBe(false);
  });
  it.each(['35', ' 35 ', 'PRJ-1234', 'T-001'])('%s → 要檢查', (c) => {
    expect(isGuardedCaseNumber(c)).toBe(true);
  });
});

describe('findInternalCaseNumberConflict', () => {
  it('和既有內部專案同案號 → 撞號', () => {
    expect(findInternalCaseNumberConflict('35', existing)?.id).toBe('int-35');
    expect(findInternalCaseNumberConflict(' 35 ', existing)?.id).toBe('int-35');
  });

  it('只和外部專案同案號 → 不算撞號（刻意的內外配對）', () => {
    expect(findInternalCaseNumberConflict('40', existing)).toBeNull();
  });

  it('舊資料沒有 isInternal → 視為內部專案，算撞號；資料庫裡的空白也忽略', () => {
    expect(findInternalCaseNumberConflict('41', existing)?.id).toBe('legacy-41');
  });

  it('POC、PUR、空白 → 永遠不擋', () => {
    expect(findInternalCaseNumberConflict('POC', existing)).toBeNull();
    expect(findInternalCaseNumberConflict('PUR', existing)).toBeNull();
    expect(findInternalCaseNumberConflict('', existing)).toBeNull();
  });

  it('編輯時排除自己', () => {
    expect(findInternalCaseNumberConflict('35', existing, 'int-35')).toBeNull();
  });

  it('沒人用的案號 → 不撞號', () => {
    expect(findInternalCaseNumberConflict('99', existing)).toBeNull();
  });

  it('錯誤訊息帶出案號與既有專案名稱', () => {
    const msg = duplicateCaseNumberMessage(' 35 ', existing[0]);
    expect(msg).toContain('案號「35」');
    expect(msg).toContain('酸洗一線表面檢測');
  });
});
