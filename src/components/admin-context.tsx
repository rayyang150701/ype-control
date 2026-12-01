'use client';

import React, { createContext, useContext, useState, useEffect } from 'react';
import type { CurrentUser, UserRole } from '@/types';
import { syncCurrentUser, logoutSession } from '@/lib/actions';
import { canUseContracts, canUsePmTracker, canViewProjectReview, isTpmAdminRole, showsLockedTab, type AccountScope } from '@/lib/module-access';

// 五大標準角色定義（符合權限管制表）
export type NormalizedRole = 'admin' | 'management' | 'execution' | 'monitor' | 'guest';

export interface ModulePermission {
  canView: boolean;
  canManage: boolean;
}

export interface RolePermissions {
  dashboard: ModulePermission;    // 燁輝進度管制表
  tasks: ModulePermission;        // 專案待辦
  schedules: ModulePermission;    // 專案行程
  /**
   * 專案檢討會（/project-review）。取代原本的「專案 Gap-analysis」（2026-11-30 移除），檢視權限沿用當時的設定。
   * canManage＝可以進編輯模式；實際能改哪些專案在伺服器端再依「負責 PM」判斷（src/lib/review/permissions.ts），
   * 計畫排程另有開關 PLAN_EDIT_POLICY（目前僅管理員）。
   */
  projectReview: ModulePermission;
  /**
   * 問題回饋（/feedback）：客戶對提案／簡報提問，億威統一回覆。
   * canView＝看清單（只有 monitor 燁輝 TPM 可提問，只能改自己未回覆的題目）；canManage＝回覆、改狀態、匯出 Excel。
   * 伺服器端另行把關（src/lib/feedback/permissions.ts）。
   */
  feedback: ModulePermission;
  pmTracker: ModulePermission;    // PM Tracker（僅管理者，見 src/lib/module-access.ts）
  contracts: ModulePermission;    // 合約生成工具（僅管理者與指定帳號，見 src/lib/module-access.ts）
  km: ModulePermission;           // 專案 KM（僅管理者可見）
  map: ModulePermission;          // 專案 MAP（僅管理者可見）
  /** 沒權限的頁籤是否以灰色顯示（億威內部才顯示灰色版，客戶完全看不到） */
  showLockedTabs: boolean;
}

export interface RoleInfo {
  role: NormalizedRole;
  label: string;
  badge: string;
  desc: string;
  icon: string;
}

export const ROLE_CONFIG: Record<NormalizedRole, RoleInfo> = {
  admin: {
    role: 'admin',
    label: '管理者',
    badge: '👑 管理者',
    desc: '系統最高權限（PM Tracker、合約生成工具、專案檢討、專案KM、專案MAP、帳號與客戶管理、全部模組完全管理）',
    icon: '👑',
  },
  management: {
    role: 'management',
    label: '億威 PM',
    badge: '💼 億威 PM',
    desc: '專案管理權限（進度管制表、專案待辦、行程、MA回饋完全管理；合約生成工具、PM Tracker、專案檢討目前僅管理者可用（灰色顯示）；專案KM／MAP 僅管理者可見）',
    icon: '💼',
  },
  execution: {
    role: 'execution',
    label: '億威各部門',
    badge: '⚙️ 億威各部門',
    desc: '內部執行權限（專案行程完全管理；管制表、待辦、MA回饋僅能檢視；合約生成工具／PM Tracker／專案檢討灰色不可用；KM／MAP 無法檢視）',
    icon: '⚙️',
  },
  monitor: {
    role: 'monitor',
    label: '燁輝/其他',
    badge: '📊 燁輝/其他',
    desc: '客戶監控權限（進度管制表完全管理；待辦、行程僅能檢視；MA回饋可提問；合約生成工具／PM Tracker／專案檢討／KM／MAP 無法檢視）',
    icon: '📊',
  },
  guest: {
    role: 'guest',
    label: '訪客',
    badge: '👤 訪客',
    desc: '訪客權限（未登入或訪客帳號一律無法檢視系統資料，請先登入正式帳號）',
    icon: '👤',
  },
};

/** 燁輝/管理者的顯示資訊（模組權限沿用 monitor，另有燁輝帳號管理） */
export const TPM_ADMIN_INFO: RoleInfo = {
  role: 'monitor',
  label: '燁輝/管理者',
  badge: '🛡️ 燁輝/管理者',
  desc: '燁輝權限＋燁輝帳號管理（可新增燁輝帳號、改／重設燁輝帳號密碼、刪除燁輝帳號；無法變更億威、PM、管理者帳號）',
  icon: '🛡️',
};

// 權限矩陣解析函式（依據使用者設定之權限管制表嚴格設定）
// 合約生成工具、PM Tracker、專案檢討的開放對象統一由 src/lib/module-access.ts 決定（2026-12-01）
export function getRolePermissions(role: NormalizedRole, email?: string | null): RolePermissions {
  const base = baseRolePermissions(role);
  const contracts = canUseContracts(role, email);
  const pmTracker = canUsePmTracker(role);
  const review = canViewProjectReview(role);
  return {
    ...base,
    contracts: { canView: contracts, canManage: contracts },
    pmTracker: { canView: pmTracker, canManage: pmTracker },
    projectReview: { canView: review, canManage: review && base.projectReview.canManage },
    showLockedTabs: showsLockedTab(role),
  };
}

type BasePermissions = Omit<RolePermissions, 'showLockedTabs'>;

function baseRolePermissions(role: NormalizedRole): BasePermissions {
  switch (role) {
    case 'admin':
      return {
        dashboard: { canView: true, canManage: true },
        tasks: { canView: true, canManage: true },
        schedules: { canView: true, canManage: true },
        projectReview: { canView: true, canManage: true },
        feedback: { canView: true, canManage: true },
        pmTracker: { canView: true, canManage: true },
        contracts: { canView: true, canManage: true },
        km: { canView: true, canManage: true },
        map: { canView: true, canManage: true },
      };
    case 'management':
      return {
        dashboard: { canView: true, canManage: true },
        tasks: { canView: true, canManage: true },
        schedules: { canView: true, canManage: true },
        projectReview: { canView: true, canManage: true }, // 檢討會：自己負責的專案可填
        feedback: { canView: true, canManage: true },
        pmTracker: { canView: true, canManage: true },     // PM Tracker: 億威PM 完全管理
        contracts: { canView: true, canManage: true },     // 合約草稿: 億威PM 完全管理
        km: { canView: false, canManage: false },          // 專案 KM: 僅 Admin 可見
        map: { canView: false, canManage: false },         // 專案 MAP: 僅 Admin 可見
      };
    case 'execution':
      return {
        dashboard: { canView: true, canManage: false },     // 燁輝進度管制表: 僅能檢視
        tasks: { canView: true, canManage: false },         // 專案待辦: 僅能檢視
        schedules: { canView: true, canManage: true },      // 專案行程: 完全管理
        projectReview: { canView: true, canManage: false }, // 檢討會：僅能檢視（是負責 PM 的專案可填）
        feedback: { canView: true, canManage: false },
        pmTracker: { canView: false, canManage: false },
        contracts: { canView: false, canManage: false },
        km: { canView: false, canManage: false },           // 專案 KM: 僅 Admin 可見
        map: { canView: false, canManage: false },          // 專案 MAP: 僅 Admin 可見
      };
    case 'monitor':
      return {
        dashboard: { canView: true, canManage: true },      // 燁輝進度管制表: 完全管理
        tasks: { canView: true, canManage: false },         // 專案待辦: 僅能檢視
        schedules: { canView: true, canManage: false },     // 專案行程: 僅能檢視
        projectReview: { canView: true, canManage: false }, // 檢討會：僅能檢視
        feedback: { canView: true, canManage: false },
        pmTracker: { canView: false, canManage: false },
        contracts: { canView: false, canManage: false },
        km: { canView: false, canManage: false },           // 專案 KM: 僅 Admin 可見
        map: { canView: false, canManage: false },          // 專案 MAP: 僅 Admin 可見
      };
    case 'guest':
    default:
      return {
        dashboard: { canView: false, canManage: false },
        tasks: { canView: false, canManage: false },
        schedules: { canView: false, canManage: false },
        projectReview: { canView: false, canManage: false },
        feedback: { canView: false, canManage: false },
        pmTracker: { canView: false, canManage: false },
        contracts: { canView: false, canManage: false },
        km: { canView: false, canManage: false },
        map: { canView: false, canManage: false },
      };
  }
}

export function normalizeUserRole(user?: CurrentUser | null): NormalizedRole {
  if (!user) return 'guest';
  const rawRole = (user.role || '').toLowerCase();

  if (rawRole === 'admin' || rawRole === 'super_admin') {
    // 只有 admin 或系統主管理員才是 admin
    if (
      user.email?.toLowerCase() === 'admin@emmt.com.tw' ||
      user.email?.toLowerCase() === 'jamesyang@emmt.com.tw' ||
      user.username?.toLowerCase() === 'admin'
    ) {
      return 'admin';
    }
    // 其他原標為 admin 但屬於 PM 部門者，標準對應為 management
    if (user.department?.toUpperCase() === 'PM') {
      return 'management';
    }
    return 'admin';
  }

  if (rawRole === 'management') return 'management';
  // 燁輝/管理者：模組權限與燁輝/其他相同，另有燁輝帳號管理（accountScope）
  if (rawRole === 'tpm_admin') return 'monitor';
  if (rawRole === 'execution') return 'execution';
  if (rawRole === 'monitor') return 'monitor';
  if (rawRole === 'guest') return 'guest';

  // 舊版 editor 相容判斷
  if (rawRole === 'editor') {
    if (user.department?.toUpperCase() === 'PM') return 'management';
    if (user.clientName === '燁輝' || user.company === '燁輝' || user.email?.includes('yiehphui.com.tw')) {
      return 'monitor';
    }
    if (user.clientName === '億威電子' || user.company === '億威電子') {
      return 'execution';
    }
    return 'monitor';
  }

  // 舊版 viewer 相容判斷
  if (rawRole === 'viewer') {
    if (user.email === 'guest@xxx.xxx') return 'guest';
    return 'monitor';
  }

  return 'guest';
}

interface AdminContextType {
  currentUser: CurrentUser | null;
  role: NormalizedRole;
  roleInfo: RoleInfo;
  permissions: RolePermissions;
  // 向下相容輔助屬性
  isSuperAdmin: boolean;
  isAdmin: boolean;
  isEditor: boolean;
  isGuest: boolean;
  /** 燁輝/管理者（users.role = tpm_admin） */
  isTpmAdmin: boolean;
  /** 帳號管理範圍：all＝管理者、yiehphui＝只能管燁輝一般帳號、none＝不能管理 */
  accountScope: AccountScope;
  isLoaded: boolean;
  setIsAdmin: (val: boolean) => void;
  isLoginDialogOpen: boolean;
  setIsLoginDialogOpen: (val: boolean) => void;
  login: (user: CurrentUser) => void;
  logout: () => void;
}

const defaultAdminUser: CurrentUser = {
  uid: '9d8f085a-5eb4-4346-93ec-435c33cd59d8',
  username: 'admin@emmt.com.tw',
  displayName: 'admin',
  email: 'admin@emmt.com.tw',
  role: 'admin',
  company: '億威電子',
  department: '管理部',
};

const defaultPermissions = getRolePermissions('guest', null);

const AdminContext = createContext<AdminContextType>({
  currentUser: null,
  role: 'guest',
  roleInfo: ROLE_CONFIG.guest,
  permissions: defaultPermissions,
  isSuperAdmin: false,
  isAdmin: false,
  isEditor: false,
  isGuest: true,
  isTpmAdmin: false,
  accountScope: 'none',
  isLoaded: false,
  setIsAdmin: () => {},
  isLoginDialogOpen: false,
  setIsLoginDialogOpen: () => {},
  login: () => {},
  logout: () => {},
});

export function AdminProvider({ children }: { children: React.ReactNode }) {
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null);
  const [isLoginDialogOpen, setIsLoginDialogOpen] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);

  useEffect(() => {
    try {
      const savedUserStr =
        localStorage.getItem('ype_current_user') || sessionStorage.getItem('ype_current_user');
      if (savedUserStr) {
        const parsed: CurrentUser = JSON.parse(savedUserStr);
        if (
          parsed.username?.toLowerCase() === 'admin' ||
          parsed.email?.toLowerCase() === 'admin@emmt.com.tw' ||
          parsed.uid === '9d8f085a-5eb4-4346-93ec-435c33cd59d8'
        ) {
          parsed.role = 'admin';
          parsed.username = 'admin@emmt.com.tw';
        }
        setCurrentUser(parsed);

        // 背景同步最新資料庫權限
        if (parsed.email) {
          syncCurrentUser(parsed.email)
            .then((updated) => {
              if (updated && updated.role) {
                setCurrentUser((prev) => {
                  if (!prev) return null;
                  const fresh = { ...prev, ...updated };
                  try {
                    localStorage.setItem('ype_current_user', JSON.stringify(fresh));
                    sessionStorage.setItem('ype_current_user', JSON.stringify(fresh));
                  } catch {}
                  return fresh;
                });
              }
            })
            .catch(() => {});
        }
      } else {
        const legacyAdmin =
          localStorage.getItem('ype_admin_logged_in') ||
          sessionStorage.getItem('ype_admin_logged_in');
        if (legacyAdmin === 'true') {
          setCurrentUser(defaultAdminUser);
        }
      }
    } catch {}
    setIsLoaded(true);
  }, []);

  const login = (user: CurrentUser) => {
    setCurrentUser(user);
    try {
      const serialized = JSON.stringify(user);
      localStorage.setItem('ype_current_user', serialized);
      sessionStorage.setItem('ype_current_user', serialized);
      if (user.role === 'admin' || user.role === 'super_admin') {
        localStorage.setItem('ype_admin_logged_in', 'true');
        sessionStorage.setItem('ype_admin_logged_in', 'true');
      } else {
        localStorage.removeItem('ype_admin_logged_in');
        sessionStorage.removeItem('ype_admin_logged_in');
      }
    } catch {}
  };

  const logout = () => {
    setCurrentUser(null);
    // 一併清除伺服器端登入憑證（httpOnly cookie），失敗不影響前端登出
    logoutSession().catch(() => {});
    try {
      localStorage.removeItem('ype_current_user');
      sessionStorage.removeItem('ype_current_user');
      localStorage.removeItem('ype_admin_logged_in');
      sessionStorage.removeItem('ype_admin_logged_in');
    } catch {}
  };

  const handleSetIsAdmin = (val: boolean) => {
    if (val) {
      login(defaultAdminUser);
    } else {
      logout();
    }
  };

  // 取得當前標準化角色與權限
  const role: NormalizedRole = normalizeUserRole(currentUser);
  const isTpmAdmin = isTpmAdminRole(currentUser?.role);
  const roleInfo: RoleInfo = isTpmAdmin ? TPM_ADMIN_INFO : ROLE_CONFIG[role];
  // 與伺服器端 accountScopeOf 同規則（管理者判斷沿用 normalizeUserRole）
  const accountScope: AccountScope = role === 'admin' ? 'all' : isTpmAdmin ? 'yiehphui' : 'none';
  const permissions: RolePermissions = getRolePermissions(role, currentUser?.email);

  // 向下相容輔助屬性
  const isSuperAdmin = role === 'admin';
  const isAdmin = role === 'admin' || role === 'management';
  const isEditor = role === 'admin' || role === 'management' || role === 'execution' || role === 'monitor';
  const isGuest = role === 'guest';

  return (
    <AdminContext.Provider
      value={{
        currentUser,
        role,
        roleInfo,
        permissions,
        isSuperAdmin,
        isAdmin,
        isEditor,
        isGuest,
        isTpmAdmin,
        accountScope,
        isLoaded,
        setIsAdmin: handleSetIsAdmin,
        isLoginDialogOpen,
        setIsLoginDialogOpen,
        login,
        logout,
      }}
    >
      {children}
    </AdminContext.Provider>
  );
}

export const useAdmin = () => useContext(AdminContext);
