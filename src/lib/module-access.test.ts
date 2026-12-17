import { describe, expect, it } from 'vitest';
import { canUseCommonTools, canUseContracts, canUsePmTracker, canViewProjectReview, isAdminAccount, showsLockedTab } from './module-access';

describe('頁籤開放對象（2026-12-01）', () => {
  it('常用工具（完工單／出貨單）：內部角色可用，客戶與訪客不可用', () => {
    expect(canUseCommonTools('admin')).toBe(true);
    expect(canUseCommonTools('management')).toBe(true);
    expect(canUseCommonTools('execution')).toBe(true);
    expect(canUseCommonTools('monitor')).toBe(false);
    expect(canUseCommonTools('guest')).toBe(false);
  });
  it('合約生成工具：admin 與指定帳號', () => {
    expect(canUseContracts('admin', 'x@emmt.com.tw')).toBe(true);
    expect(canUseContracts('management', 'WinonaLin@emmt.com.tw')).toBe(true);
    expect(canUseContracts('management', 'other@emmt.com.tw')).toBe(false);
    expect(canUseContracts('guest', 'winonalin@emmt.com.tw')).toBe(false);
  });
  it('PM Tracker、專案檢討：只有 admin', () => {
    for (const r of ['management', 'execution', 'monitor', 'guest'] as const) {
      expect(canUsePmTracker(r)).toBe(false);
      expect(canViewProjectReview(r)).toBe(false);
    }
    expect(canUsePmTracker('admin')).toBe(true);
    expect(canViewProjectReview('admin')).toBe(true);
  });
  it('灰色頁籤只給億威內部', () => {
    expect(showsLockedTab('management')).toBe(true);
    expect(showsLockedTab('execution')).toBe(true);
    expect(showsLockedTab('monitor')).toBe(false);
    expect(showsLockedTab('guest')).toBe(false);
  });
  it('伺服器端管理者判斷與畫面一致：PM 部門的 admin 不算管理者', () => {
    expect(isAdminAccount({ role: 'admin', department: 'PM', email: 'pm@emmt.com.tw' })).toBe(false);
    expect(isAdminAccount({ role: 'admin', department: 'PM', email: 'jamesyang@emmt.com.tw' })).toBe(true);
    expect(isAdminAccount({ role: 'super_admin', department: '管理部', email: 'admin@emmt.com.tw' })).toBe(true);
    expect(isAdminAccount({ role: 'management', department: 'PM', email: 'winonalin@emmt.com.tw' })).toBe(false);
  });
});
