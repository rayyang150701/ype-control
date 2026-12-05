'use server';

import { revalidatePath } from 'next/cache';
import { createClient as getSupabaseClient, createAuthCheckClient } from '@/lib/supabase/server';
import type { WbsItem, User, ProgressLog, FullProject, SubProjectWithLatestLog, ProjectActionItem, InternalProjectOption, Client, ProjectSourceType, CurrentUser, UserRole, UserStatus, WeeklySnapshotItem, WeeklySnapshotData, ActionItemAttachment, BusinessTrip, TripFilter, Holiday, ProjectPhaseSchedules, AuditLog, AuditDiffItem, AuditOperator } from '@/types';
import { recordAuditLog, getAuditLogs } from '@/lib/audit';
import { deleteFileFromDrive } from '@/lib/drive-upload';
import { subDays, startOfWeek, endOfWeek, format, subWeeks } from 'date-fns';
import { DEFAULT_TAIWAN_HOLIDAYS } from '@/lib/calendar-helper';
import { isTpmPerson, separatePmAndTpm } from '@/lib/tpm-helper';
import { duplicateCaseNumberMessage, findInternalCaseNumberConflict, isGuardedCaseNumber } from '@/lib/case-number-guard';
import { clearSessionCookie, getSessionEmail, setSessionCookie } from '@/lib/session';
import { serverRoleFromDb } from '@/lib/review/permissions';
import { accessRoleOf, canEditHolidays } from '@/lib/module-access';
import { YIEHPHUI_COMPANY, accountScopeOf, canManageAccount, isYiehphuiEmail, type AccountScope } from '@/lib/module-access';

export async function getAuditLogsAction(params?: any) {
    return await getAuditLogs(params);
}



/**
 * 格式化為 ISO 字串
 */
const formatISO = (dateStr: string | null): string => {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    return isNaN(d.getTime()) ? '' : d.toISOString();
};

const formatISOOptional = (dateStr: string | null): string | undefined => {
    if (!dateStr) return undefined;
    const d = new Date(dateStr);
    return isNaN(d.getTime()) ? undefined : d.toISOString();
};

const safeParseDateOrNull = (dateVal: any): string | null => {
    if (!dateVal) return null;
    const d = new Date(dateVal);
    return isNaN(d.getTime()) ? null : d.toISOString();
};

/**
 * 從週報區間字串解析出日期數值 (YYYY/MM/DD)
 */
const getSafeTimeFromPeriod = (period: string): number => {
    if (!period || period === 'Excel 匯入') return 0;
    const match = period.match(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
    if (match) {
        return new Date(parseInt(match[1]), parseInt(match[2]) - 1, parseInt(match[3])).getTime();
    }
    return 0;
};

/**
 * 計算當前的週報區間字串 (格式: YYYY/MM/DD - MM/DD)
 */
const getCurrentReportingPeriod = () => {
    const now = new Date();
    const monday = startOfWeek(now, { weekStartsOn: 1 });
    const sunday = endOfWeek(now, { weekStartsOn: 1 });
    return `${format(monday, 'yyyy/MM/dd')} - ${format(sunday, 'MM/dd')}`;
};

interface ProjectMeta {
    isInternal?: boolean;
    category?: '評估案' | '已開案';
    internalStatus?: 'in_progress' | 'completed' | 'terminated' | 'on_hold';
    sourceType?: ProjectSourceType;
    clientName?: string;
    responsiblePm?: string;
    tpmOfficeContact?: string;
    clientContact?: string;
    expectedCompletionDate?: string | null;
    evaluationDate?: string | null;
    kickoffDate?: string | null;
    vendorOrSupplier?: string;
    autoCompletedByClient?: boolean;
    linkedInternalProjectId?: string;
    linkedCustomerProjectId?: string;
    onHoldNotes?: string;
    phaseSchedules?: ProjectPhaseSchedules;
    wbsItems?: WbsItem[];
    wbsBaselineLockedAt?: string | null;
}

function parseProjectMeta(onHoldNotesRaw: string | null | undefined): ProjectMeta {
    if (!onHoldNotesRaw) return {};
    try {
        const trimmed = onHoldNotesRaw.trim();
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
            return JSON.parse(trimmed);
        }
    } catch (e) {
        // Plain text notes
    }
    return { onHoldNotes: onHoldNotesRaw };
}

function serializeProjectMeta(meta: ProjectMeta): string {
    return JSON.stringify(meta);
}

// --- 使用者認證與成員管理 (需求 2) ---

/**
 * 使用者登入驗證 (支援帳號 / Email + 密碼，含 master admin 備援)
 */
export async function loginUser(credentials: { accountOrEmail: string; password: string }): Promise<{
    success: boolean;
    message?: string;
    user?: CurrentUser;
}> {
    const { accountOrEmail, password } = credentials;
    if (!accountOrEmail?.trim() || !password?.trim()) {
        return { success: false, message: '請輸入帳號與密碼' };
    }

    const cleanAccount = accountOrEmail.trim();

    // 1. 系統最高管理員備援帳號：密碼放在環境變數 ADMIN_FALLBACK_PASSWORD，未設定時停用
    const fallbackPassword = process.env.ADMIN_FALLBACK_PASSWORD;
    if (
        fallbackPassword &&
        (cleanAccount.toLowerCase() === 'admin' || cleanAccount.toLowerCase() === 'admin@emmt.com.tw') &&
        password === fallbackPassword
    ) {
        setSessionCookie('admin@emmt.com.tw'); // 伺服器端登入憑證（見 src/lib/session.ts）
        return {
            success: true,
            user: {
                uid: '9d8f085a-5eb4-4346-93ec-435c33cd59d8',
                username: 'admin@emmt.com.tw',
                displayName: 'admin',
                email: 'admin@emmt.com.tw',
                role: 'super_admin',
                company: '億威電子',
                department: '管理部',
            },
        };
    }

    const supabase = getSupabaseClient();

    try {
        let targetEmail = cleanAccount;

        // 若輸入非 Email 格式，搜尋對應的使用者 Email
        if (!cleanAccount.includes('@')) {
            if (cleanAccount.toLowerCase() === 'admin') {
                targetEmail = 'admin@emmt.com.tw';
            } else {
                // 先從 Supabase Auth metadata 搜尋 username
                const { data: authUsers } = await supabase.auth.admin.listUsers();
                const matchedAuth = authUsers?.users?.find(
                    u => u.user_metadata?.username?.toLowerCase() === cleanAccount.toLowerCase()
                );

                if (matchedAuth?.email) {
                    targetEmail = matchedAuth.email;
                } else {
                    // 從 public.users 資料表搜尋 display_name
                    const { data: dbUsers } = await supabase
                        .from('users')
                        .select('*')
                        .ilike('display_name', cleanAccount);

                    if (dbUsers && dbUsers.length > 0 && dbUsers[0].email) {
                        targetEmail = dbUsers[0].email;
                    } else {
                        return { success: false, message: '找不到此帳號或電子郵件，請確認後再試。' };
                    }
                }
            }
        }

        // 2. 透過 Supabase Auth 驗證密碼
        // 用一次性連線驗證密碼，不可用共用的 supabase（會把登入者身分存進共用連線，導致全站寫入被 RLS 擋下）
        const { data: authResult, error: authError } = await createAuthCheckClient().auth.signInWithPassword({
            email: targetEmail,
            password: password,
        });

        if (authError || !authResult?.user) {
            return { success: false, message: '帳號或密碼錯誤，請重新確認後再試。' };
        }

        // 3. 抓取資料庫確認權限與狀態
        const { data: dbUser } = await supabase
            .from('users')
            .select('*')
            .eq('email', targetEmail)
            .maybeSingle();

        if (dbUser && (dbUser.status === 'pending' || dbUser.status === 'pending_edit')) {
            return { success: false, message: '此帳號尚未啟用或待管理員編輯維護，請聯繫系統管理者。' };
        }

        let role = (dbUser?.role || authResult.user.user_metadata?.role || 'editor') as UserRole;
        if (targetEmail.toLowerCase() === 'admin@emmt.com.tw' || cleanAccount.toLowerCase() === 'admin') {
            role = 'super_admin';
        }

        const displayName = dbUser?.display_name || authResult.user.user_metadata?.displayName || targetEmail.split('@')[0];
        // 統一以 Email 為登入帳號
        const username = authResult.user.user_metadata?.username || targetEmail;
        const company = dbUser?.client_name || authResult.user.user_metadata?.company || '燁輝';
        const department = dbUser?.department || authResult.user.user_metadata?.department || '';

        setSessionCookie(targetEmail); // 伺服器端登入憑證（見 src/lib/session.ts）
        return {
            success: true,
            user: {
                uid: authResult.user.id,
                username,
                displayName,
                email: targetEmail,
                role,
                company,
                department,
            },
        };
    } catch (err: any) {
        console.error('登入驗證異常:', err);
        return { success: false, message: err?.message || '登入系統異常，請稍後再試。' };
    }
}

// ── 成員管理的伺服器端權限（2026-12-01）────────────────────────────
// 原本新增／編輯／刪除帳號、設定密碼在伺服器端完全沒有檢查身分，只靠畫面隱藏按鈕。
// 現在一律以登入 cookie 確認身分，規則見 src/lib/module-access.ts（accountScopeOf／canManageAccount）。

type AccountActor = { email: string; name: string; role: string; department?: string; scope: AccountScope };

async function getAccountActor(): Promise<{ ok: true; actor: AccountActor } | { ok: false; message: string; needLogin?: boolean }> {
    const email = getSessionEmail();
    if (!email) return { ok: false, needLogin: true, message: '為了確認身分，請重新登入一次後再操作' };
    const user = await syncCurrentUser(email);
    if (!user) return { ok: false, needLogin: true, message: '找不到此帳號，請重新登入' };
    return {
        ok: true,
        actor: {
            email,
            name: user.displayName || email,
            role: String(user.role || ''),
            department: user.department,
            scope: accountScopeOf({ role: user.role, department: user.department, email }),
        },
    };
}

type AccountTarget = { uid: string; email: string; role: string; department: string; clientName: string; displayName: string };

async function loadAccountTarget(uid: string): Promise<AccountTarget | null> {
    if (uid === 'admin-master') {
        return { uid, email: 'admin@emmt.com.tw', role: 'super_admin', department: '管理部', clientName: '億威電子', displayName: 'admin' };
    }
    const { data } = await getSupabaseClient().from('users').select('uid, email, role, department, client_name, display_name').eq('uid', uid).maybeSingle();
    if (!data) return null;
    return {
        uid: data.uid,
        email: (data.email || '').trim().toLowerCase(),
        role: data.role || '',
        department: data.department || '',
        clientName: data.client_name || '',
        displayName: data.display_name || '',
    };
}

const SCOPE_DENIED = '燁輝/管理者只能管理燁輝的一般帳號（公司別燁輝、@yiehphui.com.tw），無法變更億威、PM、管理者或其他燁輝/管理者的帳號';

/** 燁輝/管理者送出的帳號資料：角色、公司別固定，email 必須是燁輝網域 */
function enforceYiehphuiFields<T extends { email?: string; role: UserRole; clientName: string }>(data: T): { ok: true; data: T } | { ok: false; message: string } {
    const email = (data.email || '').trim();
    if (!isYiehphuiEmail(email)) return { ok: false, message: '燁輝帳號的電子郵件必須是 @yiehphui.com.tw' };
    return { ok: true, data: { ...data, email, role: 'monitor' as UserRole, clientName: YIEHPHUI_COMPANY } };
}

async function recordAccountAudit(actor: AccountActor, label: string, target: { uid?: string; name?: string; email?: string }, summary: string) {
    await recordAuditLog({
        operator: { name: actor.name, email: actor.email, role: actor.role, department: actor.department },
        actionType: 'OTHER',
        actionLabel: label,
        targetId: target.uid,
        targetName: target.name || target.email,
        summary,
        metadata: { module: '帳號管理', scope: actor.scope, targetEmail: target.email || null },
    }).catch(() => {});
}

export async function getUsers(): Promise<User[]> {
    const supabase = getSupabaseClient();
    try {
        const [{ data: dbUsers, error }, { data: authUsers }] = await Promise.all([
            supabase.from('users').select('*').order('created_at', { ascending: false }),
            supabase.auth.admin.listUsers().catch(() => ({ data: { users: [] } })),
        ]);

        if (error || !dbUsers) return [];

        const authMap = new Map<string, any>();
        authUsers?.users?.forEach(u => {
            if (u.email) authMap.set(u.email.toLowerCase(), u);
            if (u.id) authMap.set(u.id, u);
        });

        return dbUsers.map(doc => {
            const authUser = authMap.get(doc.email?.toLowerCase()) || authMap.get(doc.uid);
            // 登入帳號統一以 Email 為主 (若無 Email 則退回 display_name)
            const username = doc.email || authUser?.user_metadata?.username || doc.display_name || '';
            const role = (doc.email?.toLowerCase() === 'admin@emmt.com.tw' || doc.display_name?.toLowerCase() === 'admin'
                ? 'super_admin'
                : doc.role) || 'viewer';

            return {
                uid: doc.uid,
                username,
                email: doc.email || '',
                displayName: doc.display_name || '',
                role: role as UserRole,
                status: doc.status || 'active',
                department: doc.department || '',
                clientName: doc.client_name || '',
                createdAt: formatISO(doc.created_at),
            };
        });
    } catch (e) {
        console.error('讀取使用者失敗:', e);
        return [];
    }
}

export async function createUser(data: {
    username?: string;
    displayName: string;
    email?: string;
    password?: string;
    role: UserRole;
    status?: UserStatus;
    department: string;
    clientName: string;
}) {
    const auth = await getAccountActor();
    if (!auth.ok) return { success: false, message: auth.message, needLogin: auth.needLogin };
    const { actor } = auth;
    if (actor.scope === 'none') return { success: false, message: '沒有新增帳號的權限' };
    const supabase = getSupabaseClient();
    if (actor.scope === 'yiehphui') {
        const forced = enforceYiehphuiFields(data);
        if (!forced.ok) return { success: false, message: forced.message };
        data = forced.data;
        // 不可用新增帳號去覆蓋既有帳號（包含其他燁輝/管理者）
        const { data: exists } = await supabase.from('users').select('uid').ilike('email', data.email!).maybeSingle();
        if (exists) return { success: false, message: '此電子郵件已有帳號，請改用編輯或設定密碼' };
        const { data: authList } = await supabase.auth.admin.listUsers();
        if (authList?.users?.some(u => u.email?.toLowerCase() === data.email!.toLowerCase())) {
            return { success: false, message: '此電子郵件已有登入帳號，請洽億威管理者處理' };
        }
    }
    try {
        const isActive = data.status === 'active';
        const cleanEmail = (data.email || '').trim();
        const cleanDisplayName = (data.displayName || '').trim();
        const cleanClientName = (data.clientName || '').trim();
        const cleanDepartment = (data.department || '').trim();

        if (!cleanDisplayName) return { success: false, message: '請輸入姓名' };
        if (!cleanClientName) return { success: false, message: '請選擇公司別' };
        if (!cleanDepartment) return { success: false, message: '請輸入部門別' };

        // 僅啟用狀態才強制要求 Email 與密碼
        if (isActive) {
            if (!cleanEmail) return { success: false, message: '帳號啟用時請輸入電子郵件' };
            if (!data.password?.trim()) return { success: false, message: '帳號啟用時請設定密碼' };
        }

        const targetUsername = data.username?.trim() || cleanEmail || cleanDisplayName;
        let authUserId = crypto.randomUUID();

        // 1. 若有提供 Email 且有設定密碼，才建立 Supabase Auth 使用者
        if (cleanEmail && data.password?.trim()) {
            const authRes = await supabase.auth.admin.createUser({
                email: cleanEmail,
                password: data.password.trim(),
                email_confirm: true,
                user_metadata: {
                    username: targetUsername,
                    displayName: cleanDisplayName,
                    role: data.role,
                    company: cleanClientName,
                    department: cleanDepartment,
                },
            });

            if (authRes.data?.user) {
                authUserId = authRes.data.user.id;
            } else if (authRes.error) {
                // 若該 email 已存在於 auth，更新其密碼與 metadata
                const { data: existingAuthUsers } = await supabase.auth.admin.listUsers();
                const existing = existingAuthUsers?.users?.find(
                    u => u.email?.toLowerCase() === cleanEmail.toLowerCase()
                );
                if (existing) {
                    authUserId = existing.id;
                    await supabase.auth.admin.updateUserById(existing.id, {
                        password: data.password.trim(),
                        user_metadata: {
                            username: targetUsername,
                            displayName: cleanDisplayName,
                            role: data.role,
                            company: cleanClientName,
                            department: cleanDepartment,
                        },
                    });
                } else {
                    throw new Error(authRes.error.message);
                }
            }
        }

        // 2. 寫入 public.users 資料表
        const { error: dbError } = await supabase.from('users').upsert({
            uid: authUserId,
            email: cleanEmail || null,
            display_name: cleanDisplayName,
            role: data.role,
            status: data.status || (isActive ? 'active' : 'pending'),
            department: cleanDepartment,
            client_name: cleanClientName || '燁輝',
            created_at: new Date().toISOString(),
        }, { onConflict: 'uid' });

        if (dbError) throw dbError;

        await recordAccountAudit(actor, '新增帳號', { uid: authUserId, name: cleanDisplayName, email: cleanEmail }, `新增帳號「${cleanDisplayName}」（${cleanEmail || '無 Email'}，角色 ${data.role}）`);
        revalidatePath('/users');
        return { success: true, message: `成員「${cleanDisplayName}」已成功建立！` };
    } catch (error: any) {
        console.error('建立成員失敗:', error);
        return { success: false, message: error?.message || '建立成員時發生錯誤。' };
    }
}

export async function updateUser(uid: string, data: {
    username?: string;
    displayName: string;
    email?: string;
    password?: string;
    role: UserRole;
    status: UserStatus;
    department: string;
    clientName: string;
}) {
    const auth = await getAccountActor();
    if (!auth.ok) return { success: false, message: auth.message, needLogin: auth.needLogin };
    const { actor } = auth;
    const target = await loadAccountTarget(uid);
    if (!target) return { success: false, message: '找不到這個帳號' };
    if (!canManageAccount(actor.scope, target, target.email === actor.email)) {
        return { success: false, message: actor.scope === 'yiehphui' ? SCOPE_DENIED : '沒有編輯帳號的權限' };
    }
    if (actor.scope === 'yiehphui') {
        const forced = enforceYiehphuiFields(data);
        if (!forced.ok) return { success: false, message: forced.message };
        data = forced.data;
    }
    const supabase = getSupabaseClient();
    try {
        const cleanEmail = (data.email || '').trim();
        const cleanDisplayName = (data.displayName || '').trim();
        const cleanClientName = (data.clientName || '').trim();
        const cleanDepartment = (data.department || '').trim();
        const hasNewPassword = !!data.password && data.password.trim().length > 0;
        const targetUsername = data.username?.trim() || cleanEmail || cleanDisplayName;
        const metaUpdate = {
            username: targetUsername,
            displayName: cleanDisplayName,
            role: data.role,
            company: cleanClientName,
            department: cleanDepartment,
        };

        // 1. 若有填寫 Email，維護 Supabase Auth
        if (cleanEmail) {
            const { data: authUser } = await supabase.auth.admin.getUserById(uid);
            if (authUser?.user) {
                const updatePayload: any = {
                    email: cleanEmail,
                    user_metadata: metaUpdate,
                };
                if (hasNewPassword) {
                    updatePayload.password = data.password!.trim();
                }
                await supabase.auth.admin.updateUserById(uid, updatePayload);
            } else if (hasNewPassword) {
                // 如果此既有成員尚未有 Auth 帳號，為其自動建立
                await supabase.auth.admin.createUser({
                    email: cleanEmail,
                    password: data.password!.trim(),
                    email_confirm: true,
                    user_metadata: metaUpdate,
                });
            }
        }

        // 2. 更新 public.users 資料表
        const { error } = await supabase.from('users').update({
            email: cleanEmail || null,
            display_name: cleanDisplayName,
            role: data.role,
            status: data.status,
            department: cleanDepartment,
            client_name: cleanClientName,
        }).eq('uid', uid);

        if (error) throw error;
        await recordAccountAudit(actor, '編輯帳號', { uid, name: cleanDisplayName, email: cleanEmail }, `編輯帳號「${cleanDisplayName}」${hasNewPassword ? '（含重設密碼）' : ''}`);
        revalidatePath('/users');
        return { success: true, message: hasNewPassword ? '成員資料及密碼已成功更新！' : '成員資料已成功更新！' };
    } catch (error: any) {
        console.error('更新成員失敗:', error);
        return { success: false, message: error?.message || '更新成員時發生錯誤。' };
    }
}

export async function deleteUser(uid: string) {
    const auth = await getAccountActor();
    if (!auth.ok) return { success: false, message: auth.message, needLogin: auth.needLogin };
    const { actor } = auth;
    const target = await loadAccountTarget(uid);
    if (!target) return { success: false, message: '找不到這個帳號' };
    const self = target.email !== '' && target.email === actor.email;
    if (self) return { success: false, message: '不能刪除自己的帳號' };
    if (!canManageAccount(actor.scope, target, self)) {
        return { success: false, message: actor.scope === 'yiehphui' ? SCOPE_DENIED : '沒有刪除帳號的權限' };
    }
    const supabase = getSupabaseClient();
    try {
        // 只刪帳號；該帳號提過的 MA回饋等資料保留。users 表刪除失敗要回報（原本 allSettled 會吞掉錯誤）
        const { error: dbError } = await supabase.from('users').delete().eq('uid', uid);
        if (dbError) throw dbError;
        const { error: authError } = await supabase.auth.admin.deleteUser(uid);
        if (authError && !/not.?found/i.test(authError.message || '')) {
            console.warn('刪除登入帳號失敗（成員資料已刪除）:', authError.message);
        }
        await recordAccountAudit(actor, '刪除帳號', { uid, name: target.displayName, email: target.email }, `刪除帳號「${target.displayName}」（${target.email || '無 Email'}）`);
        revalidatePath('/users');
        return { success: true, message: '成員已成功刪除！' };
    } catch (error: any) {
        console.error('刪除成員失敗:', error);
        return { success: false, message: error?.message || '刪除成員時發生錯誤。' };
    }
}

export async function resetUserPassword(uid: string, newPassword: string) {
    if (!newPassword || newPassword.trim().length < 6) {
        return { success: false, message: '新密碼長度至少需 6 個字元' };
    }
    const auth = await getAccountActor();
    if (!auth.ok) return { success: false, message: auth.message, needLogin: auth.needLogin };
    const { actor } = auth;
    const target = await loadAccountTarget(uid);
    if (!target) return { success: false, message: '找不到這個帳號' };
    const self = target.email !== '' && target.email === actor.email;
    // 每個人都可以改自己的密碼；改別人的密碼要有帳號管理權限
    if (!self && !canManageAccount(actor.scope, target, false)) {
        return { success: false, message: actor.scope === 'yiehphui' ? SCOPE_DENIED : '沒有設定他人密碼的權限' };
    }
    const supabase = getSupabaseClient();
    try {
        let targetAuthId = uid;
        if (uid === 'admin-master') {
            const { data: authUsers } = await supabase.auth.admin.listUsers();
            const adminAuth = authUsers?.users?.find(u => u.email?.toLowerCase() === 'admin@emmt.com.tw');
            if (adminAuth) {
                targetAuthId = adminAuth.id;
            }
        }

        const { data: authUser } = await supabase.auth.admin.getUserById(targetAuthId);
        if (authUser?.user) {
            const { error } = await supabase.auth.admin.updateUserById(targetAuthId, {
                password: newPassword.trim(),
            });
            if (error) throw error;
        } else {
            const { data: dbUser } = await supabase.from('users').select('*').eq('uid', uid).maybeSingle();
            if (dbUser?.email) {
                await supabase.auth.admin.createUser({
                    email: dbUser.email,
                    password: newPassword.trim(),
                    email_confirm: true,
                    user_metadata: {
                        username: dbUser.email,
                        displayName: dbUser.display_name,
                        role: dbUser.role,
                        company: dbUser.client_name,
                        department: dbUser.department,
                    },
                });
            } else {
                throw new Error('找不到該成員帳號或 Email');
            }
        }
        if (!self) {
            await recordAccountAudit(actor, '設定密碼', { uid, name: target.displayName, email: target.email }, `為「${target.displayName}」設定／重設登入密碼`);
        }
        revalidatePath('/users');
        return { success: true, message: '登入密碼已成功設定！' };
    } catch (e: any) {
        console.error('設定密碼失敗:', e);
        return { success: false, message: e?.message || '設定密碼失敗，請稍後再試。' };
    }
}

/**
 * 前端掛載時即時同步目前登入使用者的最新資料庫角色與資訊
 */
export async function syncCurrentUser(email: string): Promise<Partial<CurrentUser> | null> {
    if (!email) return null;
    const cleanEmail = email.trim().toLowerCase();
    const supabase = getSupabaseClient();
    try {
        if (cleanEmail === 'admin@emmt.com.tw') {
            return {
                role: 'super_admin',
                displayName: 'admin',
                company: '億威電子',
                department: '管理部',
            };
        }
        const { data: dbUser } = await supabase
            .from('users')
            .select('*')
            .ilike('email', cleanEmail)
            .maybeSingle();

        if (dbUser) {
            return {
                role: (dbUser.role || 'viewer') as UserRole,
                displayName: dbUser.display_name,
                company: dbUser.client_name,
                department: dbUser.department,
            };
        }
    } catch (err) {
        console.error('同步目前使用者失敗:', err);
    }
    return null;
}

// --- 客戶維護管理 ---

export async function getClients(): Promise<Client[]> {
    const supabase = getSupabaseClient();
    const defaultClient: Client = {
        id: 'default-yieh-phui',
        name: '燁輝',
        code: 'YP',
        contactPerson: '黃裕峰',
        contactPhone: '',
        contactEmail: '',
        notes: '系統核心預設客戶',
        createdAt: new Date().toISOString(),
    };

    try {
        const { data, error } = await supabase.from('clients').select('*').order('created_at', { ascending: true });
        if (error || !data || data.length === 0) {
            return [defaultClient];
        }

        const clientList: Client[] = data
            .filter((doc: any) => !doc.name?.startsWith('__'))
            .map((doc: any) => ({
            id: doc.id,
            name: doc.name,
            code: doc.code || '',
            contactPerson: doc.contact_person || '',
            contactPhone: doc.contact_phone || '',
            contactEmail: doc.contact_email || '',
            notes: doc.notes || '',
            createdAt: formatISO(doc.created_at),
            updatedAt: formatISOOptional(doc.updated_at),
        }));

        // 確保「燁輝」必然在清單首位
        if (!clientList.some(c => c.name === '燁輝')) {
            clientList.unshift(defaultClient);
        }

        return clientList;
    } catch (e) {
        return [defaultClient];
    }
}

export async function createClient(data: {
    name: string;
    code?: string;
    contactPerson?: string;
    contactPhone?: string;
    contactEmail?: string;
    notes?: string;
}) {
    const supabase = getSupabaseClient();
    try {
        if (!data.name || !data.name.trim()) {
            return { success: false, message: '客戶名稱為必填' };
        }
        const { error } = await supabase.from('clients').insert({
            name: data.name.trim(),
            code: data.code?.trim() || '',
            contact_person: data.contactPerson?.trim() || '',
            contact_phone: data.contactPhone?.trim() || '',
            contact_email: data.contactEmail?.trim() || '',
            notes: data.notes?.trim() || '',
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
        });
        if (error) throw error;
        revalidatePath('/clients');
        revalidatePath('/internal-tasks');
        revalidatePath('/dashboard');
        return { success: true, message: `客戶「${data.name}」已成功新增！` };
    } catch (err: any) {
        console.error('新增客戶失敗:', err);
        return { success: false, message: err?.message || '新增客戶失敗，請確認資料庫是否已建立 clients 表' };
    }
}

export async function updateClient(id: string, data: {
    name: string;
    code?: string;
    contactPerson?: string;
    contactPhone?: string;
    contactEmail?: string;
    notes?: string;
}) {
    const supabase = getSupabaseClient();
    try {
        if (!data.name || !data.name.trim()) {
            return { success: false, message: '客戶名稱為必填' };
        }
        const { error } = await supabase.from('clients').update({
            name: data.name.trim(),
            code: data.code?.trim() || '',
            contact_person: data.contactPerson?.trim() || '',
            contact_phone: data.contactPhone?.trim() || '',
            contact_email: data.contactEmail?.trim() || '',
            notes: data.notes?.trim() || '',
            updated_at: new Date().toISOString(),
        }).eq('id', id);
        if (error) throw error;
        revalidatePath('/clients');
        revalidatePath('/internal-tasks');
        revalidatePath('/dashboard');
        return { success: true, message: `客戶「${data.name}」已成功更新！` };
    } catch (err: any) {
        console.error('更新客戶失敗:', err);
        return { success: false, message: err?.message || '更新客戶失敗' };
    }
}

export async function deleteClient(id: string, name: string) {
    if (name === '燁輝') {
        return { success: false, message: '「燁輝」為系統預設核心客戶，不可刪除！' };
    }
    const supabase = getSupabaseClient();
    try {
        const { error } = await supabase.from('clients').delete().eq('id', id);
        if (error) throw error;
        revalidatePath('/clients');
        revalidatePath('/internal-tasks');
        revalidatePath('/dashboard');
        return { success: true, message: `客戶「${name}」已成功刪除！` };
    } catch (err: any) {
        console.error('刪除客戶失敗:', err);
        return { success: false, message: err?.message || '刪除客戶失敗' };
    }
}

// --- 專案刪除 (完整級聯刪除) ---

export async function deleteProject(projectId: string) {
    const supabase = getSupabaseClient();
    const hasServiceKey = !!process.env.SUPABASE_SERVICE_ROLE_KEY;
    console.log(`[deleteProject] projectId=${projectId}, hasServiceKey=${hasServiceKey}, keyPrefix=${process.env.SUPABASE_SERVICE_ROLE_KEY?.slice(0, 10) || 'NONE'}`);
    try {
        // 1. 刪除專案所屬內部待辦事項
        const { error: aiErr, count: aiCount } = await supabase.from('project_action_items').delete().eq('project_id', projectId);
        console.log(`[deleteProject] action_items delete: error=${aiErr?.message || 'null'}`);

        // 2. 刪除專案所屬子專案及週報紀錄
        const { data: subProjects } = await supabase.from('sub_projects').select('id').eq('project_id', projectId);
        if (subProjects && subProjects.length > 0) {
            const subProjectIds = subProjects.map(sp => sp.id);
            await supabase.from('progress_logs').delete().in('sub_project_id', subProjectIds);
            await supabase.from('sub_projects').delete().eq('project_id', projectId);
        }

        // 3. 解除可能與其他專案存在的關聯
        const { data: linkedProjs } = await supabase.from('projects').select('id, on_hold_notes');
        if (linkedProjs) {
            for (const p of linkedProjs) {
                const meta = parseProjectMeta(p.on_hold_notes);
                let changed = false;
                if (meta.linkedInternalProjectId === projectId) {
                    delete meta.linkedInternalProjectId;
                    changed = true;
                }
                if (meta.linkedCustomerProjectId === projectId) {
                    delete meta.linkedCustomerProjectId;
                    changed = true;
                }
                if (changed) {
                    await supabase.from('projects').update({
                        on_hold_notes: serializeProjectMeta(meta)
                    }).eq('id', p.id);
                }
            }
        }

        // 4. 刪除主專案
        const { data: deletedRows, error: deleteErr } = await supabase.from('projects').delete().eq('id', projectId).select();
        console.log(`[deleteProject] projects delete: error=${deleteErr?.message || 'null'}, deletedCount=${deletedRows?.length || 0}`);
        if (deleteErr) throw deleteErr;
        if (!deletedRows || deletedRows.length === 0) {
            throw new Error(`刪除失敗：資料庫回傳 0 筆已刪除資料（hasServiceKey=${hasServiceKey}）。請確認 Vercel 環境變數 SUPABASE_SERVICE_ROLE_KEY 是否正確。`);
        }

        revalidatePath('/internal-tasks');
        revalidatePath('/dashboard');
        console.log(`[deleteProject] SUCCESS for projectId=${projectId}`);
        return { success: true, message: '專案及所屬所有項目已成功刪除！' };
    } catch (err: any) {
        console.error('[deleteProject] FAILED:', err);
        return { success: false, message: err?.message || '刪除專案失敗' };
    }
}

/**
 * 內部專案刪除（專供內部專案管制頁面 /internal-tasks 使用）
 * 【核心安全防護】：
 * 1. 嚴格檢查專案來源：若是「🏢 燁輝列管專案」或具備正式管制案號的專案，強制拒絕刪除主檔，防範誤刪對外週報與管制總表！
 * 2. 僅允許刪除純內部 POC / 評估案 / 億威自建專案。
 * 3. 刪除 POC 專案時，若其有被任何燁輝專案關聯，僅解除關聯 ID，絕對不刪除任何燁輝管制總表專案！
 */
export async function deleteInternalProject(projectId: string) {
    const supabase = getSupabaseClient();
    try {
        // 1. 查詢該專案中繼資訊與來源
        const { data: proj, error: fetchErr } = await supabase
            .from('projects')
            .select('*')
            .eq('id', projectId)
            .single();
        if (fetchErr || !proj) throw fetchErr || new Error('找不到該專案');

        const meta = parseProjectMeta(proj.on_hold_notes);
        const cNum = proj.case_number ? String(proj.case_number).trim() : '';
        const isPoc = !cNum || cNum.toUpperCase() === 'POC';
        const isOfficialYiehPhui = (meta.sourceType === '燁輝列管專案' || (!meta.sourceType && !isPoc && meta.isInternal !== true));

        // 2. 刪除該專案在億威內部的待辦事項與雲端附件
        const { data: actionItems } = await supabase
            .from('project_action_items')
            .select('id')
            .eq('project_id', projectId);
        if (actionItems && actionItems.length > 0) {
            for (const ai of actionItems) {
                await deleteActionItem(ai.id).catch(e => console.warn('刪除待辦事項失敗:', e));
            }
        }

        // 3. 解除可能與其他專案存在的關聯（如其他專案關聯此專案，只解除關聯 ID，絕對不刪除其他專案）
        const { data: linkedProjs } = await supabase.from('projects').select('id, on_hold_notes');
        if (linkedProjs) {
            for (const p of linkedProjs) {
                const pMeta = parseProjectMeta(p.on_hold_notes);
                let changed = false;
                if (pMeta.linkedInternalProjectId === projectId) {
                    delete pMeta.linkedInternalProjectId;
                    changed = true;
                }
                if (pMeta.linkedCustomerProjectId === projectId) {
                    delete pMeta.linkedCustomerProjectId;
                    changed = true;
                }
                if (changed) {
                    await supabase.from('projects').update({
                        on_hold_notes: serializeProjectMeta(pMeta)
                    }).eq('id', p.id);
                }
            }
        }

        if (isOfficialYiehPhui) {
            // 【燁輝列管正式專案安全防護】：
            // 僅標記 isInternal = false 自內部專案列表中移出，絕不刪除專案主檔、子專案與週報紀錄！
            meta.isInternal = false;
            delete meta.linkedCustomerProjectId;
            delete meta.linkedInternalProjectId;

            const { error: updateErr } = await supabase.from('projects').update({
                on_hold_notes: serializeProjectMeta(meta)
            }).eq('id', projectId);

            if (updateErr) throw updateErr;

            revalidatePath('/internal-tasks');
            revalidatePath('/dashboard');
            return {
                success: true,
                message: `專案「${proj.name}」已成功自內部專案管制清單移除！（燁輝進度管制總表、子專案與週報紀錄 100% 完整留存）`
            };
        } else {
            // 純內部專案 (POC / 億威自建)：可直接刪除專案主檔
            const { error: deleteErr } = await supabase
                .from('projects')
                .delete()
                .eq('id', projectId);
            if (deleteErr) throw deleteErr;

            revalidatePath('/internal-tasks');
            revalidatePath('/dashboard');
            return { success: true, message: '內部專案及所屬待辦事項已成功刪除！（燁輝管制總表不受任何影響）' };
        }
    } catch (err: any) {
        console.error('刪除內部專案失敗:', err);
        return { success: false, message: err?.message || '刪除內部專案失敗' };
    }
}

/**
 * 清空特定專案的所有內部待辦事項（專案主檔、子專案與週報 100% 完整保留）
 */
export async function clearActionItemsForProject(projectId: string) {
    const supabase = getSupabaseClient();
    try {
        const { data: actionItems, error } = await supabase
            .from('project_action_items')
            .select('id')
            .eq('project_id', projectId);
        if (error) throw error;
        
        if (actionItems && actionItems.length > 0) {
            for (const ai of actionItems) {
                await deleteActionItem(ai.id).catch(e => console.warn('刪除待辦事項失敗:', e));
            }
        }

        revalidatePath('/internal-tasks');
        return { 
            success: true, 
            message: `已成功清空該專案的 ${actionItems?.length || 0} 筆內部待辦事項！（燁輝管制總表與專案主檔 100% 完整保留）` 
        };
    } catch (err: any) {
        console.error('清空內部待辦事項失敗:', err);
        return { success: false, message: err?.message || '清空待辦事項失敗' };
    }
}

// --- 專案管理 ---

export async function createProject(data: any) {
    const supabase = getSupabaseClient();
    const userId = 'admin-user'; 

    try {
        const clientName = data.clientName?.trim() || '燁輝';
        const sourceType: ProjectSourceType = data.sourceType || '燁輝列管專案';
        const tpmOfficeContact = data.tpmOfficeContact !== undefined
            ? data.tpmOfficeContact.trim()
            : (data.responsiblePm !== undefined ? data.responsiblePm.trim() : '');
        const yiehPhuiProjectManager = data.yiehPhuiProjectManager !== undefined
            ? data.yiehPhuiProjectManager.trim()
            : (data.clientContact !== undefined ? data.clientContact.trim() : '');
        const egigaContact = data.egigaContact?.trim() || '';

        const metaPayload: ProjectMeta = {
            isInternal: false,
            sourceType,
            clientName,
            responsiblePm: tpmOfficeContact,
            clientContact: yiehPhuiProjectManager,
            linkedInternalProjectId: data.linkedInternalProjectId || undefined,
        };

        const { data: newProject, error: projectError } = await supabase.from('projects').insert({
            firebase_id: crypto.randomUUID(),
            name: data.name,
            case_number: String(data.caseNumber).trim(),
            status: 'active',
            created_by: userId,
            project_purpose: data.projectPurpose ?? '',
            current_status_and_issues: data.currentStatusAndIssues ?? '',
            yieh_phui_project_manager: yiehPhuiProjectManager,
            tpm_office_contact: tpmOfficeContact,
            egiga_contact: egigaContact,
            is_on_hold: false,
            on_hold_notes: serializeProjectMeta(metaPayload),
        }).select('id').single();

        if (projectError) throw projectError;

        // 若有連結內部專案，將內部專案綁定此客戶專案 ID
        if (data.linkedInternalProjectId) {
            try {
                const { data: internalProj } = await supabase
                    .from('projects')
                    .select('on_hold_notes')
                    .eq('id', data.linkedInternalProjectId)
                    .single();
                const internalMeta = parseProjectMeta(internalProj?.on_hold_notes);
                internalMeta.linkedCustomerProjectId = newProject.id;
                await supabase.from('projects').update({
                    on_hold_notes: serializeProjectMeta(internalMeta)
                }).eq('id', data.linkedInternalProjectId);
            } catch (e) {
                console.error('綁定內部專案失敗:', e);
            }
        }

        if (data.subProjects && data.subProjects.length > 0) {
            const subProjectsToInsert = data.subProjects.map((sp: any) => ({
                firebase_id: crypto.randomUUID(),
                project_id: newProject.id,
                name: sp.name,
                owner: sp.owner || null,
                expected_completion_date: safeParseDateOrNull(sp.expectedCompletionDate),
                actual_completion_date: safeParseDateOrNull(sp.actualCompletionDate),
                is_on_hold: false,
            }));
            const { error: spError } = await supabase.from('sub_projects').insert(subProjectsToInsert);
            if (spError) throw spError;
        }

        revalidatePath('/dashboard');
        revalidatePath('/internal-tasks');
        return { success: true, message: '專案已成功建立！' };
    } catch (error) {
        console.error(error);
        return { success: false, message: '建立專案失敗' };
    }
}

export async function updateProject(
    projectId: string, 
    data: any, 
    originalSubProjectIds: string[],
    operator?: AuditOperator
) {
    const supabase = getSupabaseClient();
    try {
        // 取得現有 metadata 與現有欄位
        const { data: existingProj } = await supabase
            .from('projects')
            .select('name, case_number, on_hold_notes, tpm_office_contact, yieh_phui_project_manager, egiga_contact')
            .eq('id', projectId)
            .single();
        const { data: oldSubProjects } = await supabase
            .from('sub_projects')
            .select('id, name, expected_completion_date')
            .eq('project_id', projectId);

        const currentMeta = parseProjectMeta(existingProj?.on_hold_notes);
        
        const clientName = data.clientName?.trim() || currentMeta.clientName || '燁輝';
        const sourceType: ProjectSourceType = data.sourceType || currentMeta.sourceType || '燁輝列管專案';
        
        // 優先使用表單傳入的 tpmOfficeContact 或 responsiblePm
        const tpmOfficeContact = data.tpmOfficeContact !== undefined
            ? data.tpmOfficeContact.trim()
            : (data.responsiblePm !== undefined ? data.responsiblePm.trim() : (existingProj?.tpm_office_contact || currentMeta.responsiblePm || ''));

        // 優先使用表單傳入的 yiehPhuiProjectManager 或 clientContact
        const yiehPhuiProjectManager = data.yiehPhuiProjectManager !== undefined
            ? data.yiehPhuiProjectManager.trim()
            : (data.clientContact !== undefined ? data.clientContact.trim() : (existingProj?.yieh_phui_project_manager || currentMeta.clientContact || ''));

        const egigaContact = data.egigaContact !== undefined
            ? data.egigaContact.trim()
            : (existingProj?.egiga_contact || '');

        currentMeta.clientName = clientName;
        currentMeta.sourceType = sourceType;
        currentMeta.responsiblePm = tpmOfficeContact;
        currentMeta.clientContact = yiehPhuiProjectManager;
        currentMeta.linkedInternalProjectId = data.linkedInternalProjectId || undefined;
        if (currentMeta.isInternal === undefined) {
            currentMeta.isInternal = false;
        }

        const { error: projectError } = await supabase.from('projects').update({
            case_number: String(data.caseNumber).trim(),
            name: data.name,
            project_purpose: data.projectPurpose ?? '',
            current_status_and_issues: data.currentStatusAndIssues ?? '',
            yieh_phui_project_manager: yiehPhuiProjectManager,
            tpm_office_contact: tpmOfficeContact,
            egiga_contact: egigaContact,
            on_hold_notes: serializeProjectMeta(currentMeta),
        }).eq('id', projectId);

        if (projectError) throw projectError;

        // 若有綁定內部專案，將該內部專案設定關聯
        if (data.linkedInternalProjectId) {
            try {
                const { data: internalProj } = await supabase
                    .from('projects')
                    .select('on_hold_notes')
                    .eq('id', data.linkedInternalProjectId)
                    .single();
                const internalMeta = parseProjectMeta(internalProj?.on_hold_notes);
                internalMeta.linkedCustomerProjectId = projectId;
                await supabase.from('projects').update({
                    on_hold_notes: serializeProjectMeta(internalMeta)
                }).eq('id', data.linkedInternalProjectId);
            } catch (e) {
                console.error('更新內部專案關聯失敗:', e);
            }
        }

        const currentSubProjectIds = data.subProjects.map((sp: any) => sp.id).filter(Boolean) as string[];
        const subProjectsToDelete = originalSubProjectIds.filter(id => !currentSubProjectIds.includes(id));
        
        if (subProjectsToDelete.length > 0) {
            const { error: deleteError } = await supabase.from('sub_projects').delete().in('id', subProjectsToDelete);
            if (deleteError) throw deleteError;
        }

        const subProjectsToInsert = [];
        const subProjectsToUpdate = [];

        for (const spData of data.subProjects) {
            const payload = {
                name: spData.name,
                owner: spData.owner || null,
                expected_completion_date: safeParseDateOrNull(spData.expectedCompletionDate),
                actual_completion_date: safeParseDateOrNull(spData.actualCompletionDate),
                project_id: projectId,
            };

            if (spData.id) {
                subProjectsToUpdate.push({ id: spData.id, ...payload });
            } else {
                subProjectsToInsert.push({ firebase_id: crypto.randomUUID(), is_on_hold: false, ...payload });
            }
        }

        if (subProjectsToInsert.length > 0) {
            const { error } = await supabase.from('sub_projects').insert(subProjectsToInsert);
            if (error) throw error;
        }

        for (const spUpdate of subProjectsToUpdate) {
            const { error } = await supabase.from('sub_projects').update({
                name: spUpdate.name,
                owner: spUpdate.owner,
                expected_completion_date: spUpdate.expected_completion_date,
                actual_completion_date: spUpdate.actual_completion_date
            }).eq('id', spUpdate.id);
            if (error) throw error;
        }

        // 寫入修改履歷
        try {
            const projDiffs: AuditDiffItem[] = [];
            if (existingProj) {
                if (data.name && data.name !== existingProj.name) {
                    projDiffs.push({ field: 'name', label: '專案名稱', oldValue: existingProj.name, newValue: data.name });
                }
                if (data.caseNumber && String(data.caseNumber).trim() !== existingProj.case_number) {
                    projDiffs.push({ field: 'caseNumber', label: '專案案號', oldValue: existingProj.case_number, newValue: String(data.caseNumber).trim() });
                }
                if (tpmOfficeContact !== (existingProj.tpm_office_contact || '')) {
                    projDiffs.push({ field: 'tpmOfficeContact', label: 'TPM 窗口', oldValue: existingProj.tpm_office_contact || '(未指定)', newValue: tpmOfficeContact || '(未指定)' });
                }
            }

            if (oldSubProjects && Array.isArray(data.subProjects)) {
                for (const spData of data.subProjects) {
                    if (spData.id) {
                        const oldSp = oldSubProjects.find(osp => osp.id === spData.id);
                        if (oldSp) {
                            const formatSafeDateStr = (val: any) => {
                                if (!val) return '未設定';
                                const d = new Date(val);
                                return isNaN(d.getTime()) ? '未設定' : format(d, 'yyyy/MM/dd');
                            };
                            const oldDate = formatSafeDateStr(oldSp.expected_completion_date);
                            const newDate = formatSafeDateStr(spData.expectedCompletionDate);
                            if (oldDate !== newDate) {
                                projDiffs.push({
                                    field: `subProject_${spData.id}_date`,
                                    label: `${spData.name || oldSp.name} 預計完成日`,
                                    oldValue: oldDate,
                                    newValue: newDate,
                                });
                            }
                        }
                    }
                }
            }

            await recordAuditLog({
                operator,
                actionType: 'PROJECT_UPDATE',
                actionLabel: '編輯專案',
                projectId,
                projectName: `[${data.caseNumber || existingProj?.case_number || ''}] ${data.name || existingProj?.name || ''}`,
                summary: `更新專案基本資訊與時程${projDiffs.length > 0 ? ` (${projDiffs.map(d => d.label).join('、')})` : ''}`,
                diffs: projDiffs.length > 0 ? projDiffs : [
                    { field: 'info', label: '更新內容', oldValue: '原有資訊', newValue: '已更新儲存' }
                ],
            });
        } catch (e) {
            console.warn('記錄專案更新履歷失敗:', e);
        }

        // 若在專案中指派了未在成員名冊中的人名，自動建置為待編輯人員
        if (data.responsiblePm) await ensureUserDraftIfNeeded(data.responsiblePm, '億威電子');
        if (tpmOfficeContact) await ensureUserDraftIfNeeded(tpmOfficeContact, '燁輝');
        if (yiehPhuiProjectManager) await ensureUserDraftIfNeeded(yiehPhuiProjectManager, clientName);
        if (egigaContact) await ensureUserDraftIfNeeded(egigaContact, '億威電子');
        
        revalidatePath('/dashboard');
        revalidatePath('/internal-tasks');
        return { success: true, message: '專案已成功更新！' };
    } catch (error) {
        console.error(error);
        return { success: false, message: '更新失敗' };
    }
}

// --- 週報管理 ---

export async function addProgressLog(
    projectId: string, 
    subProjectId: string, 
    logData: any,
    operator?: AuditOperator
): Promise<ProgressLog> {
    const supabase = getSupabaseClient();
    const userId = operator?.uid || 'admin-user'; 
    
    const payload = {
        firebase_id: crypto.randomUUID(),
        sub_project_id: subProjectId,
        reporting_period: logData.reportingPeriod,
        execution_summary: logData.executionSummary,
        next_week_plan: logData.nextWeekPlan,
        roadblocks: logData.roadblocks,
        completion_percentage: logData.completionPercentage,
        created_by: userId,
        updated_at: new Date().toISOString(),
    };

    const { data: newLog, error } = await supabase.from('progress_logs').insert(payload).select().single();
    if (error) throw error;

    // 寫入修改履歷
    try {
        const { data: proj } = await supabase.from('projects').select('name, case_number').eq('id', projectId).single();
        const { data: sub } = await supabase.from('sub_projects').select('name').eq('id', subProjectId).single();
        const projTitle = proj ? `[${proj.case_number}] ${proj.name}` : undefined;
        await recordAuditLog({
            operator,
            actionType: 'PROGRESS_LOG_CREATE',
            actionLabel: '新增週報',
            projectId,
            projectName: projTitle,
            targetId: subProjectId,
            targetName: sub?.name || '子專案',
            summary: `新增 ${logData.reportingPeriod} 週報進度 (${logData.completionPercentage}%)`,
            diffs: [
                { field: 'completionPercentage', label: '完成度', oldValue: '-', newValue: `${logData.completionPercentage}%` },
                { field: 'reportingPeriod', label: '提報區間', oldValue: '-', newValue: logData.reportingPeriod },
                { field: 'executionSummary', label: '本週執行摘要', oldValue: '-', newValue: logData.executionSummary },
                { field: 'nextWeekPlan', label: '下週工作計畫', oldValue: '-', newValue: logData.nextWeekPlan },
                { field: 'roadblocks', label: '遭遇問題及風險', oldValue: '-', newValue: logData.roadblocks || '無' },
            ],
        });
    } catch (e) {
        console.warn('記錄週報新增履歷失敗:', e);
    }

    if (Number(logData.completionPercentage) === 100) {
        try {
            const { data: proj } = await supabase.from('projects').select('on_hold_notes').eq('id', projectId).single();
            const meta = parseProjectMeta(proj?.on_hold_notes);
            if (meta.linkedInternalProjectId) {
                await syncInternalProjectCompletion(meta.linkedInternalProjectId, true);
            }
        } catch (e) {
            console.error('週報同步內部專案結案異常:', e);
        }
    }

    revalidatePath('/dashboard');
    
    return {
        id: newLog.id,
        subProjectId,
        reportingPeriod: newLog.reporting_period,
        executionSummary: newLog.execution_summary,
        nextWeekPlan: newLog.next_week_plan,
        roadblocks: newLog.roadblocks,
        completionPercentage: newLog.completion_percentage,
        createdBy: newLog.created_by,
        updatedAt: newLog.updated_at,
    } as ProgressLog;
}

export async function updateProgressLog(
    logId: string, 
    projectId: string, 
    subProjectId: string, 
    logData: any,
    operator?: AuditOperator
): Promise<ProgressLog> {
    const supabase = getSupabaseClient();

    // 取得舊資料以供比對
    let oldLog: any = null;
    try {
        const { data } = await supabase.from('progress_logs').select('*').eq('id', logId).single();
        oldLog = data;
    } catch {}

    const { data: updatedLog, error } = await supabase.from('progress_logs').update({
        reporting_period: logData.reportingPeriod,
        execution_summary: logData.executionSummary,
        next_week_plan: logData.nextWeekPlan,
        roadblocks: logData.roadblocks,
        completion_percentage: logData.completionPercentage,
        updated_at: new Date().toISOString(),
    }).eq('id', logId).select().single();

    if (error) throw error;

    // 計算前後差異並寫入修改履歷
    try {
        const diffs: AuditDiffItem[] = [];
        if (oldLog) {
            if (Number(oldLog.completion_percentage) !== Number(logData.completionPercentage)) {
                diffs.push({
                    field: 'completionPercentage',
                    label: '總體完成度',
                    oldValue: `${oldLog.completion_percentage}%`,
                    newValue: `${logData.completionPercentage}%`,
                });
            }
            if (oldLog.execution_summary !== logData.executionSummary) {
                diffs.push({
                    field: 'executionSummary',
                    label: '本週執行摘要',
                    oldValue: oldLog.execution_summary || '(空白)',
                    newValue: logData.executionSummary || '(空白)',
                });
            }
            if (oldLog.next_week_plan !== logData.nextWeekPlan) {
                diffs.push({
                    field: 'nextWeekPlan',
                    label: '下週工作計畫',
                    oldValue: oldLog.next_week_plan || '(空白)',
                    newValue: logData.nextWeekPlan || '(空白)',
                });
            }
            if ((oldLog.roadblocks || '') !== (logData.roadblocks || '')) {
                diffs.push({
                    field: 'roadblocks',
                    label: '遭遇問題及風險',
                    oldValue: oldLog.roadblocks || '無',
                    newValue: logData.roadblocks || '無',
                });
            }
        }

        const { data: proj } = await supabase.from('projects').select('name, case_number').eq('id', projectId).single();
        const { data: sub } = await supabase.from('sub_projects').select('name').eq('id', subProjectId).single();
        const projTitle = proj ? `[${proj.case_number}] ${proj.name}` : undefined;

        await recordAuditLog({
            operator,
            actionType: 'PROGRESS_LOG_UPDATE',
            actionLabel: '更新週報',
            projectId,
            projectName: projTitle,
            targetId: subProjectId,
            targetName: sub?.name || '子專案',
            summary: `更新 ${logData.reportingPeriod} 週報${diffs.some(d => d.field === 'completionPercentage') ? ` (進度調整至 ${logData.completionPercentage}%)` : ''}`,
            diffs: diffs.length > 0 ? diffs : [
                { field: 'info', label: '更新內容', oldValue: '原週報內容', newValue: '已儲存更新' }
            ],
        });
    } catch (e) {
        console.warn('記錄週報更新履歷失敗:', e);
    }

    if (Number(logData.completionPercentage) === 100) {
        try {
            const { data: proj } = await supabase.from('projects').select('on_hold_notes').eq('id', projectId).single();
            const meta = parseProjectMeta(proj?.on_hold_notes);
            if (meta.linkedInternalProjectId) {
                await syncInternalProjectCompletion(meta.linkedInternalProjectId, true);
            }
        } catch (e) {
            console.error('週報同步內部專案結案異常:', e);
        }
    }

    revalidatePath('/dashboard');
    
    return {
        id: updatedLog.id,
        subProjectId: updatedLog.sub_project_id,
        reportingPeriod: updatedLog.reporting_period,
        executionSummary: updatedLog.execution_summary,
        nextWeekPlan: updatedLog.next_week_plan,
        roadblocks: updatedLog.roadblocks,
        completionPercentage: updatedLog.completion_percentage,
        createdBy: updatedLog.created_by,
        updatedAt: updatedLog.updated_at,
    } as ProgressLog;
}

export async function deleteProgressLog(logId: string, operator?: AuditOperator) {
    const supabase = getSupabaseClient();
    try {
        const { data: logInfo } = await supabase.from('progress_logs').select('reporting_period, sub_project_id').eq('id', logId).single();
        await recordAuditLog({
            operator,
            actionType: 'PROGRESS_LOG_DELETE',
            actionLabel: '刪除週報',
            targetId: logId,
            summary: `刪除 ${logInfo?.reporting_period || ''} 週報紀錄`,
            diffs: [{ field: 'status', label: '操作狀態', oldValue: '已提報', newValue: '已刪除' }],
        });
    } catch {}

    const { error } = await supabase.from('progress_logs').delete().eq('id', logId);
    if (error) throw error;
    revalidatePath('/dashboard');
    return { success: true, message: '週報已成功刪除！' };
}


export async function deleteSubProjects(projectId: string, subProjectIds: string[]) {
    const supabase = getSupabaseClient();
    
    // First, delete related progress logs to avoid foreign key constraints
    const { error: logsError } = await supabase.from('progress_logs').delete().in('sub_project_id', subProjectIds);
    if (logsError) throw logsError;

    // Then, delete the sub projects
    const { error } = await supabase.from('sub_projects').delete().in('id', subProjectIds);
    if (error) throw error;
    
    // Check if the main project has any remaining sub_projects
    const { count, error: countError } = await supabase.from('sub_projects')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', projectId);
        
    // If no sub_projects remain, safely delete the main project
    if (!countError && count === 0) {
        await supabase.from('projects').delete().eq('id', projectId);
    }

    revalidatePath('/dashboard');
}

export async function setProjectOnHold(
    projectId: string, 
    subProjectIds: string[], 
    onHoldData: any,
    operator?: AuditOperator
) {
    const supabase = getSupabaseClient();
    try {
        const onHoldPayload = {
            is_on_hold: true,
            on_hold_reason: onHoldData.reason,
            on_hold_start_date: onHoldData.startDate,
            on_hold_end_date: onHoldData.endDate ?? null,
            on_hold_notes: onHoldData.notes ?? '',
        };

        const { data: subProjectsSnap } = await supabase.from('sub_projects').select('id').eq('project_id', projectId);
        
        if (subProjectsSnap && subProjectIds.length === subProjectsSnap.length) {
            await supabase.from('projects').update({ ...onHoldPayload, status: 'on-hold' }).eq('id', projectId);
        }

        if (subProjectIds.length > 0) {
            await supabase.from('sub_projects').update({ is_on_hold: true }).in('id', subProjectIds);
        }

        // 寫入修改履歷
        try {
            const { data: proj } = await supabase.from('projects').select('name, case_number').eq('id', projectId).single();
            await recordAuditLog({
                operator,
                actionType: 'PROJECT_ON_HOLD',
                actionLabel: '設定暫緩',
                projectId,
                projectName: proj ? `[${proj.case_number}] ${proj.name}` : undefined,
                summary: `設定專案暫緩，原因：${onHoldData.reason}`,
                diffs: [
                    { field: 'status', label: '專案狀態', oldValue: '進行中 (active)', newValue: '暫緩中 (on-hold)' },
                    { field: 'reason', label: '暫緩原因', oldValue: '-', newValue: onHoldData.reason },
                    { field: 'startDate', label: '開始日期', oldValue: '-', newValue: onHoldData.startDate ? format(new Date(onHoldData.startDate), 'yyyy/MM/dd') : '-' },
                    { field: 'notes', label: '備註說明', oldValue: '-', newValue: onHoldData.notes || '無' },
                ],
            });
        } catch (e) {
            console.warn('記錄專案暫緩履歷失敗:', e);
        }

        revalidatePath('/dashboard');
        return { success: true, message: '已成功設定暫緩！' };
    } catch (e) {
        return { success: false, message: '設定失敗' };
    }
}

export async function resumeProject(
    projectId: string, 
    subProjectId?: string,
    operator?: AuditOperator
) {
    const supabase = getSupabaseClient();
    if (subProjectId) {
        await supabase.from('sub_projects').update({ is_on_hold: false }).eq('id', subProjectId);
    } else {
        await supabase.from('projects').update({ status: 'active', is_on_hold: false }).eq('id', projectId);
    }

    // 寫入修改履歷
    try {
        const { data: proj } = await supabase.from('projects').select('name, case_number').eq('id', projectId).single();
        await recordAuditLog({
            operator,
            actionType: 'PROJECT_RESUME',
            actionLabel: '恢復專案',
            projectId,
            projectName: proj ? `[${proj.case_number}] ${proj.name}` : undefined,
            summary: `恢復專案為進行中狀態`,
            diffs: [
                { field: 'status', label: '專案狀態', oldValue: '暫緩中 (on-hold)', newValue: '進行中 (active)' },
            ],
        });
    } catch (e) {
        console.warn('記錄專案恢復履歷失敗:', e);
    }

    revalidatePath('/dashboard');
    return { success: true, message: '專案已恢復！' };
}

export async function resumeProjects(
    projectIds: string[], 
    subProjectsByProject: any,
    operator?: AuditOperator
) {
    const supabase = getSupabaseClient();
    if (projectIds.length > 0) {
        await supabase.from('projects').update({ is_on_hold: false, status: 'active' }).in('id', projectIds);
    }
    
    const allSubProjectIdsToResume: string[] = [];
    for (const pid in subProjectsByProject) {
        allSubProjectIdsToResume.push(...subProjectsByProject[pid]);
    }
    
    if (allSubProjectIdsToResume.length > 0) {
        await supabase.from('sub_projects').update({ is_on_hold: false }).in('id', allSubProjectIdsToResume);
    }

    // 寫入修改履歷
    try {
        await recordAuditLog({
            operator,
            actionType: 'PROJECT_RESUME',
            actionLabel: '批次恢復專案',
            summary: `批次恢復 ${projectIds.length} 個專案與相關子專案為進行中狀態`,
            diffs: [
                { field: 'status', label: '專案狀態', oldValue: '暫緩中 (on-hold)', newValue: '進行中 (active)' },
            ],
        });
    } catch (e) {
        console.warn('記錄批次專案恢復履歷失敗:', e);
    }

    revalidatePath('/dashboard');
    return { success: true, message: '所有選中專案已成功恢復！' };
}


/**
 * 核心資料處理引擎：案號去重、最新週報判定(本週優先)、專案大到小排序、子項目 1,2,3 排序
 */
async function getOptimizedProjectData() {
    const supabase = getSupabaseClient();
    
    const [
        { data: projectsSnap }, 
        { data: subProjectsSnap }, 
        { data: logsSnap }, 
        users
    ] = await Promise.all([
        supabase.from('projects').select('*').order('created_at', { ascending: false }),
        supabase.from('sub_projects').select('*'),
        supabase.from('progress_logs').select('*'),
        getUsers()
    ]);

    const userMap = new Map(users.map(u => [u.uid, u.displayName]));
    const currentPeriod = getCurrentReportingPeriod();

    const projectsMap = new Map<string, FullProject>();
    const caseNumberProcessed = new Set<string>();
    const allProjectsById = new Map<string, any>((projectsSnap || []).map(p => [p.id, p]));
    const caseNumberToDeduplicatedProjectMap = new Map<string, FullProject>();

    if (projectsSnap) {
        // 先排序：優先選取客戶管制專案 (isInternal !== true)，若同為客戶或同為內部專案則以建立時間較新者優先
        const sortedProjects = [...projectsSnap].sort((a, b) => {
            const metaA = parseProjectMeta(a.on_hold_notes);
            const metaB = parseProjectMeta(b.on_hold_notes);
            const isInternalA = metaA.isInternal === true;
            const isInternalB = metaB.isInternal === true;
            
            // 客戶進度管制總表優先顯示客戶專案 (非內部專案)
            if (isInternalA !== isInternalB) {
                return isInternalA ? 1 : -1;
            }
            return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
        });

        sortedProjects.forEach(doc => {
            const caseNumber = String(doc.case_number || '').trim();
            if (!caseNumber || caseNumberProcessed.has(caseNumber)) return;

            caseNumberProcessed.add(caseNumber);
            const meta = parseProjectMeta(doc.on_hold_notes);
            const clientName = meta.clientName?.trim() || '燁輝';
            const isPurCase = caseNumber.toUpperCase().startsWith('PUR');
            const sourceType: ProjectSourceType = meta.sourceType || (isPurCase ? '燁輝請購案' : '燁輝列管專案');
            
            const { responsiblePm, tpmOfficeContact } = separatePmAndTpm(
                meta.responsiblePm,
                meta.tpmOfficeContact,
                doc.tpm_office_contact,
                doc.egiga_contact
            );

            const yiehPhuiProjectManager = (doc.yieh_phui_project_manager && doc.yieh_phui_project_manager.trim() !== '')
                ? doc.yieh_phui_project_manager.trim()
                : (meta.clientContact?.trim() || '');

            const egigaContact = doc.egiga_contact || '';
            const clientContact = meta.clientContact?.trim() || yiehPhuiProjectManager || '';

            const projectObj: FullProject = {
                id: doc.id,
                caseNumber,
                name: doc.name || '',
                status: doc.status || 'active',
                sourceType,
                clientName,
                responsiblePm,
                clientContact,
                linkedInternalProjectId: meta.linkedInternalProjectId,
                projectPurpose: doc.project_purpose || '',
                currentStatusAndIssues: doc.current_status_and_issues || '',
                yiehPhuiProjectManager,
                tpmOfficeContact,
                egigaContact,
                isOnHold: !!doc.is_on_hold,
                phaseSchedules: meta.phaseSchedules || undefined,
            wbsItems: meta.wbsItems || undefined,
            wbsBaselineLockedAt: meta.wbsBaselineLockedAt || null,
                createdAt: formatISO(doc.created_at),
                subProjects: [],
            } as any;

            projectsMap.set(doc.id, projectObj);
            caseNumberToDeduplicatedProjectMap.set(caseNumber, projectObj);
        });
    }

    const latestLogsMap = new Map<string, ProgressLog>();
    if (logsSnap) {
        logsSnap.forEach(doc => {
            if (doc.reporting_period === 'Excel 匯入') return;

            const spId = doc.sub_project_id;
            if (!spId) return;

            const curUpdatedTime = new Date(doc.updated_at).getTime();
            const isCurrentWeek = doc.reporting_period === currentPeriod;

            const existing = latestLogsMap.get(spId);
            if (!existing) {
                latestLogsMap.set(spId, {
                    id: doc.id,
                    subProjectId: spId,
                    reportingPeriod: doc.reporting_period || '',
                    executionSummary: doc.execution_summary || '',
                    nextWeekPlan: doc.next_week_plan || '',
                    roadblocks: doc.roadblocks || '',
                    completionPercentage: doc.completion_percentage || 0,
                    updatedAt: formatISO(doc.updated_at),
                    createdBy: doc.created_by || '',
                    createdByName: userMap.get(doc.created_by) || '未知',
                } as any);
                return;
            }

            const existingUpdatedTime = new Date(existing.updatedAt).getTime();
            const existingIsCurrent = existing.reportingPeriod === currentPeriod;

            let shouldReplace = false;
            if (isCurrentWeek && !existingIsCurrent) {
                shouldReplace = true;
            } else if (isCurrentWeek === existingIsCurrent) {
                if (curUpdatedTime > existingUpdatedTime) {
                    shouldReplace = true;
                }
            }

            if (shouldReplace) {
                latestLogsMap.set(spId, {
                    id: doc.id,
                    subProjectId: spId,
                    reportingPeriod: doc.reporting_period || '',
                    executionSummary: doc.execution_summary || '',
                    nextWeekPlan: doc.next_week_plan || '',
                    roadblocks: doc.roadblocks || '',
                    completionPercentage: doc.completion_percentage || 0,
                    updatedAt: formatISO(doc.updated_at),
                    createdBy: doc.created_by || '',
                    createdByName: userMap.get(doc.created_by) || '未知',
                } as any);
            }
        });
    }

    if (subProjectsSnap) {
        subProjectsSnap.forEach(doc => {
            let project = projectsMap.get(doc.project_id);
            if (!project) {
                const origProj = allProjectsById.get(doc.project_id);
                const caseNum = origProj ? String(origProj.case_number || '').trim() : '';
                if (caseNum && caseNumberToDeduplicatedProjectMap.has(caseNum)) {
                    project = caseNumberToDeduplicatedProjectMap.get(caseNum);
                }
            }
            if (!project) return;

            // 避免同名且同負責人之子專案重複加入
            if (project.subProjects.some(existingSp => existingSp.id === doc.id || (existingSp.name === doc.name && existingSp.owner === doc.owner))) {
                return;
            }

            const rawLatestLog = latestLogsMap.get(doc.id) || null;
            const isCompleted = (rawLatestLog?.completionPercentage ?? 0) === 100;
            const isCurrentWeek = rawLatestLog?.reportingPeriod === currentPeriod;
            
            // 依手冊規範：100% 結案之項目永久自動帶入最後一筆週報；進行中項目若非本週更新則清空本週摘要
            const latestLog = rawLatestLog ? {
                ...rawLatestLog,
                executionSummary: (isCurrentWeek || isCompleted) ? rawLatestLog.executionSummary : '',
                nextWeekPlan: (isCurrentWeek || isCompleted) ? rawLatestLog.nextWeekPlan : '',
                roadblocks: (isCurrentWeek || isCompleted) ? rawLatestLog.roadblocks : '',
            } : null;

            const sp: SubProjectWithLatestLog = {
                id: doc.id,
                projectId: project.id,
                name: doc.name || '',
                owner: doc.owner || '',
                ownerName: userMap.get(doc.owner) || '未知',
                expectedCompletionDate: formatISO(doc.expected_completion_date),
                actualCompletionDate: formatISOOptional(doc.actual_completion_date),
                isOnHold: !!doc.is_on_hold,
                isParentOnHold: project.isOnHold,
                latestLog,
                projectName: project.name,
                projectCaseNumber: project.caseNumber,
                tpmOfficeContact: project.tpmOfficeContact,
                isOverdue: false,
            } as any;

            // 依手冊規範：進行中且未滿 100% 之專案，若當前自然週尚未發布週報，自動標記為紅色「本週未更新」
            if (!sp.isOnHold && !sp.isParentOnHold && !isCompleted) {
                sp.isOverdue = !isCurrentWeek;
            }

            project.subProjects.push(sp);
        });
    }

    const sortByKey = (a: string, b: string) => b.localeCompare(a, undefined, { numeric: true });

    const sortedFullProjects = Array.from(projectsMap.values())
        .filter(p => p.subProjects.length > 0)
        .sort((a, b) => sortByKey(a.caseNumber, b.caseNumber))
        .map(project => {
            project.subProjects.sort((a, b) => a.name.localeCompare(b.name, 'zh-TW', { numeric: true }));
            return project;
        });

    const sortedAllSubProjects: SubProjectWithLatestLog[] = [];
    sortedFullProjects.forEach(p => {
        sortedAllSubProjects.push(...p.subProjects);
    });

    return { 
        allSubProjects: sortedAllSubProjects, 
        fullProjects: sortedFullProjects 
    };
}

export const getSubProjectsWithLatestLogs = async () => (await getOptimizedProjectData()).allSubProjects;
export const getFullProjects = async () => (await getOptimizedProjectData()).fullProjects;

export const getFullProjectById = async (id: string) => {
    const projects = await getFullProjects();
    return projects.find(p => p.id === id) || null;
};

/**
 * 取得單一子專案的所有歷史週報
 */
export const getProgressLogsForSubProject = async (projectId: string, subProjectId: string): Promise<ProgressLog[]> => {
    const supabase = getSupabaseClient();
    const { data: snap } = await supabase.from('progress_logs').select('*').eq('sub_project_id', subProjectId);
    
    if (!snap) return [];

    const users = await getUsers();
    const userMap = new Map(users.map(u => [u.uid, u.displayName]));

    return snap
        .map(doc => {
            return {
                id: doc.id,
                subProjectId: doc.sub_project_id,
                reportingPeriod: doc.reporting_period,
                executionSummary: doc.execution_summary,
                nextWeekPlan: doc.next_week_plan,
                roadblocks: doc.roadblocks,
                completionPercentage: doc.completion_percentage,
                createdBy: doc.created_by,
                updatedAt: formatISO(doc.updated_at),
                createdByName: userMap.get(doc.created_by) || '未知',
            } as any;
        })
        .filter(l => l.reportingPeriod !== 'Excel 匯入')
        .sort((a, b) => {
            const timeA = getSafeTimeFromPeriod(a.reportingPeriod);
            const timeB = getSafeTimeFromPeriod(b.reportingPeriod);
            if (timeA !== timeB) return timeB - timeA;
            return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
        });
};

// --- 內部細部待辦事項與專案歷程追蹤 (Action Items) ---

// 附件、置頂與線上會議解析輔助函式 (雙軌相容：優先真實 attachments/is_pinned 欄位，備援 notes 嵌入標記)
const ATTACHMENTS_MARKER_REGEX = /<!--ATTACHMENTS:([\s\S]*?)-->/g;
const PINNED_MARKER_REGEX = /<!--PINNED:(true|false)-->/gi;
const MEETING_URL_MARKER_REGEX = /<!--MEETING_URL:([\s\S]*?)-->/gi;
const WBS_MARKER_REGEX = /<!--WBS:([\s\S]*?)-->/gi;

function isColumnMissingError(err: any): boolean {
    if (!err) return false;
    const code = String(err.code || '');
    const msg = String(err.message || '').toLowerCase();
    return code === '42703' || code === 'PGRST204' || msg.includes('column') || msg.includes('is_pinned') || msg.includes('attachments') || msg.includes('schema cache');
}

// 標記資料庫是否已具備 is_pinned 實體欄位（預設 false 採 notes 標記無痛儲存，杜絕 PostgREST PGRST204 報錯）
let dbSupportsPinnedColumn = false;

function extractWbsItemId(rawNotes: string | null | undefined): string | null {
    const m = String(rawNotes || '').match(/<!--WBS:([\s\S]*?)-->/i);
    return m && m[1] ? m[1].trim() : null;
}

/** 歷程欄位可能是陣列，也可能是舊資料的 JSON 字串；一律還原為陣列，避免更新時覆蓋既有歷程 */
function parseHistory(raw: unknown): any[] {
    let value = raw;
    for (let i = 0; i < 2 && typeof value === 'string'; i++) {
        try { value = JSON.parse(value); } catch { return []; }
    }
    return Array.isArray(value) ? value : [];
}

function extractAttachments(item: any): { attachments: ActionItemAttachment[]; cleanNotes: string; isPinned: boolean; meetingUrl?: string; wbsItemId: string | null } {
    let list: ActionItemAttachment[] = [];
    const rawNotes = item.notes || '';
    const isPinned = Boolean(item.is_pinned) || /<!--PINNED:true-->/i.test(rawNotes);
    let meetingUrl = item.meeting_url || '';
    if (!meetingUrl && rawNotes) {
        const matchMeeting = rawNotes.match(/<!--MEETING_URL:([\s\S]*?)-->/i);
        if (matchMeeting && matchMeeting[1]) {
            meetingUrl = matchMeeting[1].trim();
        }
    }
    // 徹底清除備註中可能殘留的 <!--ATTACHMENTS:...-->、<!--PINNED:...--> 及 <!--MEETING_URL:...--> 隱藏標記字串，避免外露於使用者介面
    let notes = rawNotes
        .replace(ATTACHMENTS_MARKER_REGEX, '')
        .replace(PINNED_MARKER_REGEX, '')
        .replace(MEETING_URL_MARKER_REGEX, '')
            .replace(WBS_MARKER_REGEX, '')
        .trim();

    if (item.attachments) {
        if (Array.isArray(item.attachments)) {
            list = item.attachments;
        } else if (typeof item.attachments === 'string') {
            try { list = JSON.parse(item.attachments); } catch {}
        }
    }

    if (list.length === 0 && item.notes) {
        const match = item.notes.match(/<!--ATTACHMENTS:([\s\S]*?)-->/);
        if (match && match[1]) {
            try {
                list = JSON.parse(match[1]);
            } catch {}
        }
    }

    return { attachments: list, cleanNotes: notes, isPinned, meetingUrl: meetingUrl || undefined, wbsItemId: extractWbsItemId(item.notes) };
}

function encodeAttachmentsIntoNotes(notes: string, attachments?: ActionItemAttachment[]): string {
    const baseNotes = (notes || '').replace(ATTACHMENTS_MARKER_REGEX, '').replace(PINNED_MARKER_REGEX, '').trim();
    return baseNotes;
}

export async function getActionItems(projectId?: string, preloadedProjects?: any[]): Promise<ProjectActionItem[]> {
    const supabase = getSupabaseClient();
    try {
        let query = supabase.from('project_action_items').select('*');
        if (projectId) {
            query = query.eq('project_id', projectId);
        }
        
        // 並行查詢待辦與專案輔助資料，消除瀑布式等待 (3x 加速)
        const [itemsRes, projectsRes] = await Promise.all([
            query.order('created_at', { ascending: false }),
            preloadedProjects 
                ? Promise.resolve({ data: preloadedProjects, error: null })
                : supabase.from('projects').select('id, name, case_number, status')
        ]);

        const data = itemsRes.data;
        const error = itemsRes.error;
        if (error || !data) {
            console.error('取得待辦事項失敗 (可能尚未建立資料表):', error?.message);
            return [];
        }

        const projectsData = projectsRes.data;
        const projMap = new Map((projectsData || []).map((p: any) => [p.id, { 
            name: p.name, 
            caseNumber: p.case_number || p.caseNumber || '',
            category: (p.status === 'poc' || p.status === 'evaluation' || p.projectCategory === '評估案') ? '評估案' : '已開案'
        }]));

        // 嚴格確保新增項目永遠放在最前面（依照建立時間由新到舊排序）
        const sortedData = [...data].sort((a, b) => {
            const timeA = a.created_at ? new Date(a.created_at).getTime() : 0;
            const timeB = b.created_at ? new Date(b.created_at).getTime() : 0;
            if (timeA !== timeB) return timeB - timeA;
            return String(b.id || '').localeCompare(String(a.id || ''));
        });

        return sortedData.map(item => {
            const proj = projMap.get(item.project_id);
            const { attachments, cleanNotes, isPinned, meetingUrl, wbsItemId } = extractAttachments(item);
            return {
                id: item.id,
                projectId: item.project_id,
                subProjectId: item.sub_project_id || null,
                wbsItemId,
                title: item.title,
                phase: item.phase,
                status: item.status,
                owner: item.owner || '',
                waitingOn: item.waiting_on || '',
                dueDate: item.due_date ? String(item.due_date) : null,
                originalDueDate: item.original_due_date ? String(item.original_due_date) : null,
                startedAt: item.started_at ? String(item.started_at) : null,
                completedAt: item.completed_at ? String(item.completed_at) : null,
                dueDateHistory: parseHistory(item.due_date_history),
                statusHistory: parseHistory(item.status_history),
                notes: cleanNotes,
                lessonLearnt: item.lesson_learnt || '',
                attachments,
                createdAt: formatISO(item.created_at),
                updatedAt: formatISO(item.updated_at),
                projectName: proj?.name || '',
                projectCaseNumber: proj?.caseNumber || '',
                projectCategory: (proj?.category || '已開案') as ('評估案' | '已開案'),
                isPinned,
                meetingUrl,
            };
        });
    } catch (err) {
        console.error('查詢待辦事項異常:', err);
        return [];
    }
}

/**
 * 當待辦事項中指派了未在成員清單的人名時，自動在 public.users 建立「初版」成員資料，
 * 供管理員後續進行帳號細節資料維護（如 Email、登入密碼、部門別與權限啟用）。
 */
export async function ensureUserDraftIfNeeded(
    rawName: string,
    rawCompany?: string
): Promise<{ created: boolean; user?: User } | null> {
    if (!rawName || !rawName.trim()) return null;

    const trimmed = rawName.trim();
    // 排除非人名的常見狀態文字
    const ignoreList = ['未指定', '無', '待確認', '待定', '全部', 'all', 'none', 'n/a', 'na'];
    if (ignoreList.includes(trimmed.toLowerCase())) return null;

    // 解析括號中的補充說明，例如 "Leo (FAE)" 或 "Leo（生管）"
    let cleanName = trimmed;
    let inferredDept = '待維護';
    const matchWithDept = trimmed.match(/^([^\(（]+)[\(（]([^\)）]+)[\)）]$/);
    if (matchWithDept) {
        cleanName = matchWithDept[1].trim();
        inferredDept = matchWithDept[2].trim();
    }

    if (!cleanName) return null;

    // 清理公司名稱
    let company = (rawCompany || '億威電子').trim();
    if (!company || company === '未指定') company = '億威電子';

    // 檢查 cleanName 是否為公司名或單位名（若是單位或廠商名稱，則不建立人員帳號）
    const knownCompanies = ['億威', '億威電子', '燁輝', '燁輝企業', '燁輝燕巢', '宇陽', '宇陽傳動', '荃達'];
    if (knownCompanies.some(c => c.toLowerCase() === cleanName.toLowerCase())) {
        return null;
    }

    const supabase = getSupabaseClient();

    // 查詢 clients 資料表，若 cleanName 為既有客戶名稱，則不當作人名建立
    try {
        const { data: clients } = await supabase.from('clients').select('name');
        if (clients?.some(c => c.name?.trim().toLowerCase() === cleanName.toLowerCase())) {
            return null;
        }
    } catch (e) {
        // ignore
    }

    // 查詢 public.users 資料表，檢查該姓名或 Email 是否已經存在
    try {
        const { data: existingByName } = await supabase
            .from('users')
            .select('uid, display_name, email')
            .ilike('display_name', cleanName);

        if (existingByName && existingByName.length > 0) {
            return null;
        }

        const { data: existingByEmail } = await supabase
            .from('users')
            .select('uid, display_name, email')
            .ilike('email', cleanName);

        if (existingByEmail && existingByEmail.length > 0) {
            return null;
        }

        // 決定預設角色：若公司為億威則為 execution，若燁輝則為 monitor，其他為 viewer
        let defaultRole: UserRole = 'viewer';
        if (company.includes('億威')) {
            defaultRole = 'execution';
        } else if (company.includes('燁輝')) {
            defaultRole = 'monitor';
        }

        const newUid = crypto.randomUUID();
        const nowIso = new Date().toISOString();

        const draftUserPayload = {
            uid: newUid,
            email: null,
            display_name: cleanName,
            role: defaultRole,
            status: 'pending_edit' as UserStatus, // 待編輯人員
            department: inferredDept,
            client_name: company,
            created_at: nowIso,
        };

        const { error: insertError } = await supabase.from('users').insert(draftUserPayload);
        if (insertError) {
            console.warn('建立初版成員帳號失敗 (可能已存在):', insertError.message);
            return null;
        }

        revalidatePath('/users');
        revalidatePath('/internal-tasks');

        const createdUser: User = {
            uid: newUid,
            username: cleanName,
            email: '',
            displayName: cleanName,
            role: defaultRole,
            status: 'pending_edit',
            department: inferredDept,
            clientName: company,
            createdAt: nowIso,
        };

        return {
            created: true,
            user: createdUser,
        };
    } catch (err) {
        console.warn('ensureUserDraftIfNeeded 執行發生錯誤:', err);
        return null;
    }
}

export async function createActionItem(data: {
    projectId: string;
    requestItemId?: string;
    subProjectId?: string | null;
    title: string;
    phase: string;
    status: string;
    owner: string;
    waitingOn?: string;
    startedAt?: string | null;
    dueDate?: string | null;
    completedAt?: string | null;
    notes?: string;
    lessonLearnt?: string;
    attachments?: ActionItemAttachment[];
    isPinned?: boolean;
    meetingUrl?: string;
    wbsItemId?: string | null;
    updatedAt?: string | null;
    operator?: AuditOperator;
    skipUserDraft?: boolean; // true 時不因等候對象自動建立人員
}) {
    const supabase = getSupabaseClient();
    try {
        const nowIso = new Date().toISOString();
        const initialStatus = data.status || 'pending';
        const isStarting = initialStatus === 'in_progress' || initialStatus === 'blocked';
        const initialStatusHistory = [{ from: 'new', to: initialStatus, at: nowIso }];
        const isPinned = Boolean(data.isPinned);
        const meetingUrl = data.meetingUrl ? data.meetingUrl.trim() : '';
        let cleanNotes = (data.notes || '')
            .replace(ATTACHMENTS_MARKER_REGEX, '')
            .replace(PINNED_MARKER_REGEX, '')
            .replace(MEETING_URL_MARKER_REGEX, '')
            .replace(WBS_MARKER_REGEX, '')
            .trim();
        if (isPinned) {
            cleanNotes = `${cleanNotes}\n<!--PINNED:true-->`.trim();
        }
        if (meetingUrl) {
            cleanNotes = `${cleanNotes}\n<!--MEETING_URL:${meetingUrl}-->`.trim();
        }
        if (data.wbsItemId) {
            cleanNotes = `${cleanNotes}\n<!--WBS:${data.wbsItemId}-->`.trim();
        }

        const insertPayload: any = {
            ...(data.requestItemId ? { id: data.requestItemId } : {}),
            project_id: data.projectId,
            sub_project_id: data.subProjectId || null,
            title: data.title,
            phase: data.phase || '開發階段',
            status: initialStatus,
            owner: data.owner || '',
            waiting_on: data.waitingOn || '',
            due_date: data.dueDate || null,
            original_due_date: data.dueDate || null,
            started_at: data.startedAt ? new Date(data.startedAt).toISOString() : (isStarting ? nowIso : null),
            completed_at: initialStatus === 'completed' ? (data.completedAt || nowIso) : null,
            due_date_history: [],
            status_history: initialStatusHistory,
            notes: cleanNotes,
            lesson_learnt: data.lessonLearnt || '',
            created_at: nowIso,
            updated_at: data.updatedAt ? new Date(data.updatedAt).toISOString() : nowIso,
        };

        if (dbSupportsPinnedColumn) {
            insertPayload.is_pinned = isPinned;
        }

        if (data.attachments && data.attachments.length > 0) {
            insertPayload.attachments = JSON.stringify(data.attachments);
        }

        let insertRes = await supabase.from('project_action_items').insert(insertPayload).select('*').single();

        // 若資料庫尚未建立 is_pinned 或 attachments 欄位，自動移除欄位重試，依賴 notes 備援標記
        if (insertRes.error && isColumnMissingError(insertRes.error)) {
            if (insertPayload.is_pinned !== undefined) {
                delete insertPayload.is_pinned;
                dbSupportsPinnedColumn = false;
            }
            if (insertPayload.attachments !== undefined) delete insertPayload.attachments;
            insertRes = await supabase.from('project_action_items').insert(insertPayload).select('*').single();
        }

        if (insertRes.error) throw insertRes.error;
        const inserted = insertRes.data;

        // 取得專案名稱與案號作為輔助
        const { data: projData } = await supabase
            .from('projects')
            .select('name, case_number, status')
            .eq('id', data.projectId)
            .single();

        const userNotes = (data.notes || '')
            .replace(ATTACHMENTS_MARKER_REGEX, '')
            .replace(PINNED_MARKER_REGEX, '')
            .replace(MEETING_URL_MARKER_REGEX, '')
            .replace(WBS_MARKER_REGEX, '')
            .trim();

        const newItem: ProjectActionItem = {
            id: inserted.id,
            projectId: inserted.project_id,
            subProjectId: inserted.sub_project_id || null,
            wbsItemId: data.wbsItemId || null,
            title: inserted.title,
            phase: inserted.phase,
            status: inserted.status,
            owner: inserted.owner || '',
            waitingOn: inserted.waiting_on || '',
            dueDate: inserted.due_date ? String(inserted.due_date) : null,
            originalDueDate: inserted.original_due_date ? String(inserted.original_due_date) : null,
            startedAt: inserted.started_at ? String(inserted.started_at) : null,
            completedAt: inserted.completed_at ? String(inserted.completed_at) : null,
            dueDateHistory: [],
            statusHistory: initialStatusHistory,
            notes: userNotes,
            lessonLearnt: inserted.lesson_learnt || '',
            attachments: data.attachments || [],
            createdAt: nowIso,
            updatedAt: nowIso,
            projectName: projData?.name || '',
            projectCaseNumber: projData?.case_number || '',
            projectCategory: (projData?.status === 'poc' || projData?.status === 'evaluation') ? '評估案' : '已開案',
            isPinned,
            meetingUrl: meetingUrl || undefined,
        };

        // 寫入修改履歷
        try {
            const projTitle = projData ? (projData.case_number ? `[${projData.case_number}] ${projData.name}` : projData.name) : '未指定專案';
            const op = data.operator || (data.owner ? { name: data.owner } : undefined);
            await recordAuditLog({
                operator: op,
                actionType: 'ACTION_ITEM_CREATE',
                actionLabel: '新增待辦',
                projectId: data.projectId,
                projectName: projTitle,
                targetId: inserted.id,
                targetName: data.title,
                summary: `新增待辦事項「${data.title}」${data.owner ? ` (負責人: ${data.owner})` : ''}`,
            });
        } catch (auditErr) {
            console.warn('[AuditLog] 記錄新增待辦履歷失敗:', auditErr);
        }

        // 若有指派等候對象且尚未建立為成員，自動建置初版人員資料
        let createdUserDraft: User | undefined = undefined;
        if (data.waitingOn && !data.skipUserDraft) {
            const draftRes = await ensureUserDraftIfNeeded(data.waitingOn, data.owner);
            if (draftRes?.created && draftRes.user) {
                createdUserDraft = draftRes.user;
            }
        }

        revalidatePath('/internal-tasks');
        return {
            success: true,
            message: createdUserDraft
                ? `待辦事項已建立，並已為「${createdUserDraft.displayName}」自動建置為待編輯人員！`
                : '待辦事項已建立！',
            data: newItem,
            createdUserDraft,
        };
    } catch (err: any) {
        console.error('建立待辦事項失敗:', err);
        return { success: false, message: err?.message || '建立待辦事項失敗' };
    }
}

export async function updateActionItem(id: string, data: Partial<{
    title: string;
    phase: string;
    status: string;
    owner: string;
    waitingOn: string;
    startedAt: string | null;
    dueDate: string | null;
    completedAt: string | null;
    notes: string;
    lessonLearnt: string;
    attachments: ActionItemAttachment[];
    isPinned: boolean;
    meetingUrl?: string;
    wbsItemId: string | null;
    dueDateReason: string;
    dueDateReasonCategory: string;
    updatedAt: string | null;
    operator?: AuditOperator;
    skipUserDraft?: boolean; // true 時不因等候對象自動建立人員
}>) {
    const supabase = getSupabaseClient();
    try {
        const nowIso = new Date().toISOString();

        // 先讀取現有記錄，以便比對變更並自動追蹤時程歷程
        const { data: existing, error: fetchErr } = await supabase
            .from('project_action_items')
            .select('*')
            .eq('id', id)
            .single();
        if (fetchErr || !existing) throw fetchErr || new Error('找不到待辦事項');

        const updatePayload: any = {
            updated_at: data.updatedAt ? new Date(data.updatedAt).toISOString() : nowIso
        };

        if (data.title !== undefined) updatePayload.title = data.title;
        if (data.phase !== undefined) updatePayload.phase = data.phase;
        if (data.status !== undefined) updatePayload.status = data.status;
        if (data.owner !== undefined) updatePayload.owner = data.owner;
        if (data.waitingOn !== undefined) updatePayload.waiting_on = data.waitingOn;
        if (data.lessonLearnt !== undefined) updatePayload.lesson_learnt = data.lessonLearnt;

        // 處理置頂、會議連結與備註（雙軌相容：真實欄位 + 備援嵌入標記）
        const targetPinned = data.isPinned !== undefined
            ? Boolean(data.isPinned)
            : (Boolean(existing.is_pinned) || /<!--PINNED:true-->/i.test(existing.notes || ''));

        let existingMeetingUrl = existing.meeting_url || '';
        if (!existingMeetingUrl && existing.notes) {
            const matchM = existing.notes.match(/<!--MEETING_URL:([\s\S]*?)-->/i);
            if (matchM && matchM[1]) existingMeetingUrl = matchM[1].trim();
        }
        const targetMeetingUrl = data.meetingUrl !== undefined
            ? (data.meetingUrl ? data.meetingUrl.trim() : '')
            : existingMeetingUrl;

        const existingWbsId = extractWbsItemId(existing.notes);
        const targetWbsId = data.wbsItemId !== undefined ? (data.wbsItemId || null) : existingWbsId;

        if (data.notes !== undefined || data.isPinned !== undefined || data.meetingUrl !== undefined || data.wbsItemId !== undefined) {
            const rawNotes = data.notes !== undefined ? data.notes : (existing.notes || '');
            let clean = (rawNotes || '')
                .replace(ATTACHMENTS_MARKER_REGEX, '')
                .replace(PINNED_MARKER_REGEX, '')
                .replace(MEETING_URL_MARKER_REGEX, '')
            .replace(WBS_MARKER_REGEX, '')
                .trim();
            if (targetPinned) {
                clean = `${clean}\n<!--PINNED:true-->`.trim();
            }
            if (targetMeetingUrl) {
                clean = `${clean}\n<!--MEETING_URL:${targetMeetingUrl}-->`.trim();
            }
            if (targetWbsId) {
                clean = `${clean}\n<!--WBS:${targetWbsId}-->`.trim();
            }
            updatePayload.notes = clean;
        }

        if (data.attachments !== undefined) {
            updatePayload.attachments = JSON.stringify(data.attachments);
        }

        // ─── 自動追蹤：due_date 變更歷程 ───
        if (data.dueDate !== undefined) {
            const newDueDate = data.dueDate || null;
            const oldDueDate = existing.due_date ? String(existing.due_date) : null;
            updatePayload.due_date = newDueDate;

            // 首次設定 original_due_date（鎖定初版基準日，此後永不覆寫）
            if (!existing.original_due_date && newDueDate) {
                updatePayload.original_due_date = newDueDate;
            }

            // 若日期有實質變更，自動追加到 due_date_history
            if (oldDueDate !== newDueDate && (oldDueDate || newDueDate)) {
                const history = parseHistory(existing.due_date_history);
                const delayDays = (oldDueDate && newDueDate)
                    ? Math.round((new Date(newDueDate).getTime() - new Date(oldDueDate).getTime()) / (1000 * 60 * 60 * 24))
                    : 0;
                const reason = (data.dueDateReason || '').trim();
                history.push({
                    from: oldDueDate,
                    to: newDueDate,
                    changedAt: nowIso,
                    delayDays,
                    ...(reason ? { reason } : {}),
                    ...(data.dueDateReasonCategory ? { reasonCategory: data.dueDateReasonCategory } : {}),
                });
                updatePayload.due_date_history = history;
            }
        }

        // ─── 自動追蹤：status 變更歷程 ───
        if (data.status !== undefined && data.status !== existing.status) {
            const statusHist = parseHistory(existing.status_history);
            statusHist.push({
                from: existing.status,
                to: data.status,
                at: nowIso,
            });
            updatePayload.status_history = statusHist;

            // 自動偵測開始日：首次離開 pending → 記錄 started_at
            if (!existing.started_at && existing.status === 'pending' && 
                (data.status === 'in_progress' || data.status === 'blocked')) {
                updatePayload.started_at = nowIso;
            }
        }

        // ─── 自動追蹤：started_at 與 completed_at ───
        if (data.startedAt !== undefined) {
            updatePayload.started_at = data.startedAt ? new Date(data.startedAt).toISOString() : null;
        }
        if (data.status === 'completed') {
            // 若前端有傳入手動修正的完成日期，優先使用；否則用系統當下時間
            updatePayload.completed_at = data.completedAt || nowIso;
        } else if (data.status && data.status !== 'completed') {
            updatePayload.completed_at = null;
        }

        let updateRes = await supabase
            .from('project_action_items')
            .update(updatePayload)
            .eq('id', id)
            .select('*')
            .single();

        // 若資料庫尚未建立 is_pinned 或 attachments 欄位，自動移除欄位後重試
        if (updateRes.error && isColumnMissingError(updateRes.error)) {
            if (updatePayload.is_pinned !== undefined) {
                delete updatePayload.is_pinned;
                dbSupportsPinnedColumn = false;
            }
            if (updatePayload.attachments !== undefined) delete updatePayload.attachments;
            updateRes = await supabase
                .from('project_action_items')
                .update(updatePayload)
                .eq('id', id)
                .select('*')
                .single();
        }

        if (updateRes.error) throw updateRes.error;
        const updated = updateRes.data;

        const { attachments: extractedAtt, cleanNotes: extractedNotes, isPinned: updatedPinned, meetingUrl: updatedMeetingUrl } = extractAttachments(updated);

        // 寫入修改履歷
        try {
            const projId = updated?.project_id || existing?.project_id;
            let projTitle = '未指定專案';
            if (projId) {
                const { data: proj } = await supabase.from('projects').select('name, case_number').eq('id', projId).maybeSingle();
                if (proj) {
                    projTitle = proj.case_number ? `[${proj.case_number}] ${proj.name}` : proj.name;
                }
            }

            const itemTitle = updated?.title || data.title || existing?.title || '待辦事項';
            const op = data.operator || (updated?.owner ? { name: updated.owner } : (existing?.owner ? { name: existing.owner } : undefined));

            let actionDesc = `更新待辦事項「${itemTitle}」`;
            if (data.isPinned !== undefined && existing) {
                actionDesc = `更新待辦事項「${itemTitle}」為【${data.isPinned ? '📌 置頂追蹤' : '取消置頂'}】`;
            } else if (data.status && existing && data.status !== existing.status) {
                const statusNames: Record<string, string> = {
                    pending: '待處理',
                    in_progress: '進行中',
                    completed: '已完成',
                    blocked: '卡關/等待中',
                    cancelled: '已取消',
                };
                actionDesc = `更新待辦事項「${itemTitle}」狀態為【${statusNames[data.status] || data.status}】`;
            } else if (data.owner && existing && data.owner !== existing.owner) {
                actionDesc = `變更待辦事項「${itemTitle}」負責人為【${data.owner}】`;
            } else if (data.dueDate && existing && data.dueDate !== existing.due_date) {
                actionDesc = `調整待辦事項「${itemTitle}」截止日為【${data.dueDate}】`;
            } else if (data.phase && existing && data.phase !== existing.phase) {
                actionDesc = `變更待辦事項「${itemTitle}」階段為【${data.phase}】`;
            }

            await recordAuditLog({
                operator: op,
                actionType: 'ACTION_ITEM_UPDATE',
                actionLabel: '更新待辦',
                projectId: projId,
                projectName: projTitle,
                targetId: id,
                targetName: itemTitle,
                summary: actionDesc,
            });
        } catch (auditErr) {
            console.warn('[AuditLog] 記錄更新待辦履歷失敗:', auditErr);
        }

        // 若有指派等候對象且尚未建立為成員，自動建置初版人員資料
        let createdUserDraft: User | undefined = undefined;
        if (data.waitingOn && !data.skipUserDraft) {
            const draftRes = await ensureUserDraftIfNeeded(data.waitingOn, data.owner || existing.owner);
            if (draftRes?.created && draftRes.user) {
                createdUserDraft = draftRes.user;
            }
        }

        revalidatePath('/internal-tasks');
        return { 
            success: true, 
            createdUserDraft,
            message: createdUserDraft
                ? `待辦歷程已更新，並已為「${createdUserDraft.displayName}」自動建置為待編輯人員！`
                : '待辦事項已更新！',
            data: updated ? {
                id: updated.id,
                projectId: updated.project_id,
                subProjectId: updated.sub_project_id || null,
                wbsItemId: extractWbsItemId(updated.notes),
                title: updated.title,
                phase: updated.phase,
                status: updated.status,
                owner: updated.owner || '',
                waitingOn: updated.waiting_on || '',
                dueDate: updated.due_date ? String(updated.due_date) : null,
                originalDueDate: updated.original_due_date ? String(updated.original_due_date) : null,
                startedAt: updated.started_at ? String(updated.started_at) : null,
                completedAt: updated.completed_at ? String(updated.completed_at) : null,
                dueDateHistory: parseHistory(updated.due_date_history),
                statusHistory: parseHistory(updated.status_history),
                notes: extractedNotes,
                lessonLearnt: updated.lesson_learnt || '',
                attachments: extractedAtt,
                createdAt: formatISO(updated.created_at),
                updatedAt: formatISO(updated.updated_at),
                isPinned: updatedPinned,
                meetingUrl: updatedMeetingUrl,
            } : undefined
        };
    } catch (err: any) {
        console.error('更新待辦事項失敗:', err);
        return { success: false, message: err?.message || '更新待辦事項失敗' };
    }
}

export async function deleteActionItem(id: string, operator?: AuditOperator) {
    const supabase = getSupabaseClient();
    try {
        const { data: deletedRows, error } = await supabase
            .from('project_action_items')
            .delete()
            .eq('id', id)
            .select();

        if (error) throw error;
        if (!deletedRows || deletedRows.length === 0) {
            throw new Error('刪除失敗：資料庫權限不足未能真正刪除。請確認 Vercel 環境變數是否已加入 SUPABASE_SERVICE_ROLE_KEY！');
        }

        // 寫入修改履歷
        try {
            const item = deletedRows[0];
            let projTitle = '未指定專案';
            if (item?.project_id) {
                const { data: proj } = await supabase.from('projects').select('name, case_number').eq('id', item.project_id).maybeSingle();
                if (proj) {
                    projTitle = proj.case_number ? `[${proj.case_number}] ${proj.name}` : proj.name;
                }
            }
            await recordAuditLog({
                operator,
                actionType: 'ACTION_ITEM_DELETE',
                actionLabel: '刪除待辦',
                projectId: item?.project_id,
                projectName: projTitle,
                targetId: id,
                targetName: item?.title || '待辦事項',
                summary: `刪除待辦事項「${item?.title || id}」`,
            });
        } catch (auditErr) {
            console.warn('[AuditLog] 記錄刪除待辦履歷失敗:', auditErr);
        }

        // 同步自 Google 雲端硬碟將該待辦附帶的附件移至垃圾桶
        try {
            const item = deletedRows[0];
            let atts: ActionItemAttachment[] = [];
            if (item.attachments && Array.isArray(item.attachments)) {
                atts = item.attachments;
            } else if (item.notes && typeof item.notes === 'string' && item.notes.includes('<!--ATTACHMENTS:')) {
                const match = item.notes.match(/<!--ATTACHMENTS:(.*?)-->/);
                if (match && match[1]) {
                    atts = JSON.parse(decodeURIComponent(match[1]));
                }
            }
            if (atts && atts.length > 0) {
                for (const att of atts) {
                    const fid = att.id || att.fileId;
                    if (fid) {
                        deleteFileFromDrive(fid).catch((e) => console.warn('刪除待辦附帶雲端檔案失敗:', e));
                    }
                }
            }
        } catch (syncErr) {
            console.warn('解析或刪除待辦附帶雲端檔案失敗:', syncErr);
        }

        revalidatePath('/internal-tasks');
        return { success: true, message: '待辦事項已刪除！' };
    } catch (err: any) {
        console.error('刪除待辦事項失敗:', err);
        return { success: false, message: err?.message || '刪除待辦事項失敗' };
    }
}

export const getAllProjectsForInternal = async (): Promise<FullProject[]> => {
    const supabase = getSupabaseClient();
    const [
        { data: projectsData, error: projErr },
        { data: actionItemsData }
    ] = await Promise.all([
        supabase.from('projects').select('*'),
        supabase.from('project_action_items').select('project_id')
    ]);
        
    if (projErr || !projectsData) return [];

    const projectsWithItems = new Set((actionItemsData || []).map(i => i.project_id));

    // 去除重覆案號（若有相同案號者，優先保留已有待辦事項的紀錄，否則保留最新紀錄以避免畫面上出現兩張一模一樣的卡片）
    // 注意：POC 評估案每個案名與 ID 皆為獨立專案，案號皆為 'POC' 或無案號，不可視為同案號去重合併！
    const uniqueMap = new Map<string, any>();
    for (const doc of projectsData) {
        const cNum = doc.case_number ? String(doc.case_number).trim() : '';
        const isPocCase = !cNum || cNum.toUpperCase() === 'POC';
        const key = isPocCase ? doc.id : cNum;
        const existing = uniqueMap.get(key);
        if (!existing) {
            uniqueMap.set(key, doc);
        } else {
            const curHasItems = projectsWithItems.has(doc.id);
            const existHasItems = projectsWithItems.has(existing.id);
            if (curHasItems && !existHasItems) {
                uniqueMap.set(key, doc);
            } else if (!curHasItems && existHasItems) {
                // 保留既有具待辦事項之紀錄
            } else {
                const existingTime = new Date(existing.created_at).getTime();
                const curTime = new Date(doc.created_at).getTime();
                if (curTime > existingTime) {
                    uniqueMap.set(key, doc);
                }
            }
        }
    }

    const projectsList = Array.from(uniqueMap.values()).filter(doc => {
        const meta = parseProjectMeta(doc.on_hold_notes);
        // 如果明確標記為非內部專案 (來自客戶管制表開案)，則排除
        if (meta.isInternal === false) return false;

        // 如果明確標記為內部專案、或是評估案/POC、或已有建立待辦事項
        if (meta.isInternal === true) return true;
        if (doc.status === 'evaluation' || doc.status === 'poc') return true;
        if (projectsWithItems.has(doc.id)) return true;

        // 原有既存專案保留
        return true;
    });

    return projectsList.map(doc => {
        const meta = parseProjectMeta(doc.on_hold_notes);
        const isEval = meta.category ? meta.category === '評估案' : (doc.status === 'poc' || doc.status === 'evaluation');
        
        let internalStatus: 'in_progress' | 'completed' | 'terminated' | 'on_hold' = 'in_progress';
        if (meta.internalStatus) {
            internalStatus = meta.internalStatus;
        } else if (doc.status === 'completed') {
            internalStatus = 'completed';
        } else if (doc.status === 'terminated' || doc.status === 'cancelled') {
            internalStatus = 'terminated';
        } else if (doc.status === 'on_hold' || doc.status === 'on-hold' || doc.is_on_hold) {
            internalStatus = 'on_hold';
        }

        const clientName = meta.clientName?.trim() || '燁輝';
        const isPurCase = (doc.case_number || '').toUpperCase().startsWith('PUR');
        const sourceType: ProjectSourceType = meta.sourceType || (isPurCase ? '燁輝請購案' : (isEval ? '億威內部自建專案' : '燁輝列管專案'));
        const { responsiblePm, tpmOfficeContact } = separatePmAndTpm(
            meta.responsiblePm,
            meta.tpmOfficeContact,
            doc.tpm_office_contact,
            doc.egiga_contact
        );
        const clientContact = meta.clientContact?.trim() || doc.yieh_phui_project_manager || '';
        const evalDate = meta.evaluationDate || (isEval ? (doc.created_at ? String(doc.created_at).slice(0, 10) : null) : null);
        const kickoffDate = meta.kickoffDate || (!isEval && meta.evaluationDate ? (doc.created_at ? String(doc.created_at).slice(0, 10) : null) : null);
        const vendorOrSupplier = meta.vendorOrSupplier?.trim() || '';

        return {
            id: doc.id,
            caseNumber: doc.case_number,
            name: doc.name,
            status: (doc.status || 'active') as any,
            isInternal: true,
            projectCategory: isEval ? '評估案' : '已開案',
            internalStatus,
            sourceType,
            clientName,
            responsiblePm,
            clientContact,
            expectedCompletionDate: meta.expectedCompletionDate || null,
            evaluationDate: evalDate,
            kickoffDate: kickoffDate,
            vendorOrSupplier,
            autoCompletedByClient: !!meta.autoCompletedByClient,
            linkedCustomerProjectId: meta.linkedCustomerProjectId,
            projectPurpose: doc.project_purpose || '',
            currentStatusAndIssues: doc.current_status_and_issues || '',
            yiehPhuiProjectManager: clientContact,
            tpmOfficeContact,
            egigaContact: doc.egiga_contact || '',
            isOnHold: !!doc.is_on_hold,
            phaseSchedules: meta.phaseSchedules || undefined,
            wbsItems: meta.wbsItems || undefined,
            wbsBaselineLockedAt: meta.wbsBaselineLockedAt || null,
            createdAt: formatISO(doc.created_at),
            createdBy: doc.created_by || '',
            subProjects: [],
        };
    });
};

/** 新增專案時記在修改紀錄的「來源頁」 */
export type ProjectCreateSource = '專案待辦' | '專案檢討會' | '專案行程' | '新增待辦時建立';

/**
 * 新增專案的伺服器端權限（2026-11-30 Ray 決定）：
 * 以登入時伺服器簽發的 httpOnly 簽章 cookie 取得登入者（src/lib/session.ts），不採信前端傳來的身分；
 * 角色以 users 表為準（serverRoleFromDb）：只有 admin（含 super_admin）與 management 角色可以新增。
 */
async function authorizeProjectCreate(): Promise<
    { ok: true; operator: AuditOperator } | { ok: false; message: string; needLogin?: boolean }
> {
    const email = getSessionEmail();
    if (!email) return { ok: false, needLogin: true, message: '為了確認身分，請重新登入一次後再新增專案' };
    const user = await syncCurrentUser(email);
    if (!user) return { ok: false, needLogin: true, message: '找不到此帳號，請重新登入' };
    const role = serverRoleFromDb({ role: user.role, department: user.department });
    if (role !== 'admin' && role !== 'management') {
        return { ok: false, message: '沒有新增專案的權限（只有管理者與 PM 可以新增專案）' };
    }
    setSessionCookie(email); // 通過驗證 → 延長登入憑證有效期
    return { ok: true, operator: { name: user.displayName || email, email, role, department: user.department } };
}

/**
 * 內部專案案號撞號檢查（見 case-number-guard.ts）：回傳錯誤訊息，沒撞號回 null。
 * 外部專案（isInternal === false）的同案號配對不算撞號。
 */
async function checkInternalCaseNumberConflict(supabase: any, caseNumber: string, excludeId?: string): Promise<string | null> {
    if (!isGuardedCaseNumber(caseNumber)) return null;
    const { data, error } = await supabase.from('projects').select('id, name, case_number, on_hold_notes');
    if (error) throw error;
    const candidates = ((data as any[]) || []).map((p) => ({
        id: p.id,
        name: p.name,
        case_number: p.case_number,
        isInternal: parseProjectMeta(p.on_hold_notes).isInternal,
    }));
    const conflict = findInternalCaseNumberConflict(caseNumber, candidates, excludeId);
    return conflict ? duplicateCaseNumberMessage(caseNumber, conflict) : null;
}

export async function createInternalProject(data: {
    name: string;
    caseNumber?: string;
    category?: '評估案' | '已開案';
    sourceType?: ProjectSourceType;
    clientName?: string;
    responsiblePm?: string;
    clientContact?: string;
    vendorOrSupplier?: string;
    projectPurpose?: string;
    tpmOfficeContact?: string;
    expectedCompletionDate?: string | null;
    evaluationDate?: string | null;
    kickoffDate?: string | null;
    /** 從哪一頁新增（只用來寫修改紀錄） */
    source?: ProjectCreateSource;
}) {
    const auth = await authorizeProjectCreate();
    if (!auth.ok) return { success: false as const, message: auth.message, needLogin: auth.needLogin };
    const supabase = getSupabaseClient();
    try {
        const category = data.category || '評估案';
        const isEval = category === '評估案';
        const isPur = data.sourceType === '燁輝請購案';
        let caseNum = data.caseNumber?.trim();
        if (!caseNum) {
            // 請購案預設 PUR，評估案自動帶 POC
            caseNum = isPur ? 'PUR' : (isEval ? 'POC' : `PRJ-${Date.now().toString().slice(-4)}`);
        } else if (category === '已開案' && !isPur) {
            // 已開案自動移除 POC 前綴 (非請購案)
            caseNum = caseNum.replace(/^POC[\s\-_]*/i, '').trim();
        }

        const dupMessage = await checkInternalCaseNumberConflict(supabase, caseNum);
        if (dupMessage) return { success: false as const, message: dupMessage, duplicateCaseNumber: true as const };

        const isPurCase = (caseNum || '').toUpperCase().startsWith('PUR');
        const sourceType: ProjectSourceType = data.sourceType || (isPurCase ? '燁輝請購案' : (isEval ? '億威內部自建專案' : '燁輝列管專案'));
        const clientName = data.clientName?.trim() || '燁輝';
        const { responsiblePm, tpmOfficeContact } = separatePmAndTpm(
            data.responsiblePm,
            data.tpmOfficeContact
        );
        const clientContact = data.clientContact?.trim() || '';
        const vendorOrSupplier = data.vendorOrSupplier?.trim() || '';
        const todayStr = new Date().toISOString().slice(0, 10);
        const evalDate = data.evaluationDate !== undefined ? data.evaluationDate : (isEval ? todayStr : null);
        const kickoffDate = data.kickoffDate !== undefined ? data.kickoffDate : (!isEval ? todayStr : null);

        const meta: ProjectMeta = {
            isInternal: true,
            category,
            internalStatus: 'in_progress',
            sourceType,
            clientName,
            responsiblePm,
            tpmOfficeContact,
            clientContact,
            vendorOrSupplier: vendorOrSupplier || undefined,
            expectedCompletionDate: data.expectedCompletionDate || null,
            evaluationDate: evalDate,
            kickoffDate: kickoffDate,
        };

        const { data: newProject, error } = await supabase.from('projects').insert({
            firebase_id: crypto.randomUUID(),
            name: data.name.trim(),
            case_number: caseNum,
            status: isEval ? 'evaluation' : 'active',
            project_purpose: data.projectPurpose || (sourceType === '燁輝請購案' ? '燁輝請購案項目' : (isEval ? '內部評估案 / POC 項目' : '內部自主開案項目')),
            tpm_office_contact: tpmOfficeContact,
            yieh_phui_project_manager: clientContact,
            is_on_hold: false,
            on_hold_notes: serializeProjectMeta(meta),
            created_at: new Date().toISOString()
        }).select('id, name, case_number, status, tpm_office_contact, yieh_phui_project_manager, project_purpose, created_at, on_hold_notes').single();

        if (error) throw error;

        await recordAuditLog({
            operator: auth.operator,
            actionType: 'PROJECT_CREATE',
            actionLabel: '新增專案',
            projectId: newProject.id,
            projectName: caseNum ? `[${caseNum}] ${newProject.name}` : newProject.name,
            targetId: newProject.id,
            targetName: newProject.name,
            summary: `新增${category}「${newProject.name}」（案號 ${caseNum || '—'}，來源：${data.source || '專案待辦'}）`,
            metadata: { caseNumber: caseNum, category, sourceType, clientName, responsiblePm, sourcePage: data.source || '專案待辦' },
        });

        // 若在專案中指派了未在成員名冊中的人名，自動建置為待編輯人員
        if (responsiblePm) await ensureUserDraftIfNeeded(responsiblePm, '億威電子');
        if (tpmOfficeContact) await ensureUserDraftIfNeeded(tpmOfficeContact, '燁輝');
        if (clientContact) await ensureUserDraftIfNeeded(clientContact, clientName);

        revalidatePath('/internal-tasks');
        revalidatePath('/dashboard');
        return { 
            success: true, 
            message: `內部「${category}」已建立！`, 
            data: {
                ...newProject,
                caseNumber: newProject.case_number,
                isInternal: true,
                projectCategory: category,
                internalStatus: 'in_progress' as const,
                sourceType,
                clientName,
                responsiblePm,
                tpmOfficeContact,
                clientContact,
                vendorOrSupplier,
                expectedCompletionDate: meta.expectedCompletionDate || null,
                evaluationDate: meta.evaluationDate || null,
                kickoffDate: meta.kickoffDate || null,
                subProjects: []
            } 
        };
    } catch (err: any) {
        console.error('建立內部專案失敗:', err);
        return { success: false, message: err?.message || '建立內部專案失敗' };
    }
}

export async function updateInternalProject(projectId: string, data: {
    name: string;
    caseNumber?: string;
    category?: '評估案' | '已開案';
    internalStatus?: 'in_progress' | 'completed' | 'terminated' | 'on_hold';
    sourceType?: ProjectSourceType;
    clientName?: string;
    responsiblePm?: string;
    clientContact?: string;
    vendorOrSupplier?: string;
    tpmOfficeContact?: string;
    projectPurpose?: string;
    expectedCompletionDate?: string | null;
    evaluationDate?: string | null;
    kickoffDate?: string | null;
}) {
    const supabase = getSupabaseClient();
    try {
        const { data: proj, error: fetchErr } = await supabase
            .from('projects')
            .select('*')
            .eq('id', projectId)
            .single();

        if (fetchErr || !proj) throw new Error('找不到專案');

        const meta = parseProjectMeta(proj.on_hold_notes);
        meta.isInternal = true;
        if (data.category) meta.category = data.category;
        if (data.internalStatus) meta.internalStatus = data.internalStatus;
        if (data.expectedCompletionDate !== undefined) meta.expectedCompletionDate = data.expectedCompletionDate;
        if (data.evaluationDate !== undefined) meta.evaluationDate = data.evaluationDate;
        if (data.kickoffDate !== undefined) meta.kickoffDate = data.kickoffDate;
        if (data.category === '已開案' && (!meta.kickoffDate || meta.kickoffDate === null)) {
            meta.kickoffDate = new Date().toISOString().slice(0, 10);
        }
        if (data.sourceType) meta.sourceType = data.sourceType;
        if (data.clientName) meta.clientName = data.clientName.trim();

        const updateData: any = {
            name: data.name.trim(),
        };

        if (data.responsiblePm !== undefined) {
            const pmInput = data.responsiblePm.trim();
            if (isTpmPerson(pmInput)) {
                meta.tpmOfficeContact = pmInput;
                updateData.tpm_office_contact = pmInput;
                meta.responsiblePm = '';
            } else {
                meta.responsiblePm = pmInput;
            }
        }
        if (data.tpmOfficeContact !== undefined) {
            const tpmInput = data.tpmOfficeContact.trim();
            meta.tpmOfficeContact = tpmInput;
            updateData.tpm_office_contact = tpmInput;
        }
        if (data.clientContact !== undefined) meta.clientContact = data.clientContact.trim();
        if (data.vendorOrSupplier !== undefined) meta.vendorOrSupplier = data.vendorOrSupplier.trim();

        updateData.on_hold_notes = serializeProjectMeta(meta);

        if (data.caseNumber !== undefined) {
            let cNum = data.caseNumber.trim();
            if (data.sourceType === '燁輝請購案' || meta.sourceType === '燁輝請購案') {
                if (!cNum) cNum = 'PUR';
            } else if (data.category === '已開案') {
                cNum = cNum.replace(/^POC[\s\-_]*/i, '').trim();
            } else if (data.category === '評估案' && !cNum) {
                cNum = 'POC';
            }
            updateData.case_number = cNum;
        } else if (data.category === '已開案' && proj.case_number) {
            if (data.sourceType !== '燁輝請購案' && meta.sourceType !== '燁輝請購案') {
                updateData.case_number = proj.case_number.replace(/^POC[\s\-_]*/i, '').trim();
            }
        }

        // 案號有改才檢查撞號（既有資料原本就重複時，不擋其他欄位的修改）
        if (updateData.case_number !== undefined && updateData.case_number.trim() !== String(proj.case_number ?? '').trim()) {
            const dupMessage = await checkInternalCaseNumberConflict(supabase, updateData.case_number, projectId);
            if (dupMessage) return { success: false as const, message: dupMessage, duplicateCaseNumber: true as const };
        }

        if (data.clientContact !== undefined) updateData.yieh_phui_project_manager = data.clientContact.trim();
        if (data.projectPurpose !== undefined) updateData.project_purpose = data.projectPurpose;

        if (data.category === '已開案') {
            updateData.status = 'active';
        } else if (data.category === '評估案') {
            updateData.status = 'evaluation';
        }

        if (data.internalStatus === 'completed') {
            updateData.status = 'completed';
        } else if (data.internalStatus === 'terminated') {
            updateData.status = 'cancelled';
        } else if (data.internalStatus === 'on_hold') {
            updateData.status = 'on_hold';
            updateData.is_on_hold = true;
        } else if (data.internalStatus === 'in_progress') {
            updateData.status = meta.category === '評估案' ? 'evaluation' : 'active';
            updateData.is_on_hold = false;
            meta.autoCompletedByClient = false;
            updateData.on_hold_notes = serializeProjectMeta(meta);
        }

        const { error: updateErr } = await supabase
            .from('projects')
            .update(updateData)
            .eq('id', projectId);

        if (updateErr) throw updateErr;

        // 若在專案中指派了未在成員名冊中的人名，自動建置為待編輯人員
        if (data.responsiblePm) await ensureUserDraftIfNeeded(data.responsiblePm, '億威電子');
        if (data.tpmOfficeContact) await ensureUserDraftIfNeeded(data.tpmOfficeContact, '燁輝');
        if (data.clientContact) await ensureUserDraftIfNeeded(data.clientContact, data.clientName || meta.clientName || '燁輝');

        revalidatePath('/internal-tasks');
        revalidatePath('/dashboard');

        return { 
            success: true, 
            message: '內部專案資料已成功更新！',
            data: {
                id: projectId,
                name: data.name.trim(),
                caseNumber: updateData.case_number ?? (data.caseNumber?.trim() ?? proj.case_number),
                projectCategory: meta.category,
                internalStatus: meta.internalStatus,
                sourceType: meta.sourceType,
                clientName: meta.clientName,
                responsiblePm: meta.responsiblePm,
                clientContact: meta.clientContact,
                vendorOrSupplier: meta.vendorOrSupplier,
                expectedCompletionDate: meta.expectedCompletionDate || null,
                evaluationDate: meta.evaluationDate || null,
                kickoffDate: meta.kickoffDate || null,
                tpmOfficeContact: meta.tpmOfficeContact ?? updateData.tpm_office_contact ?? proj.tpm_office_contact,
                projectPurpose: data.projectPurpose ?? proj.project_purpose,
            }
        };
    } catch (err: any) {
        console.error('更新內部專案失敗:', err);
        return { success: false, message: err?.message || '更新內部專案失敗' };
    }
}

// 舊函式相容別名
export const createPocProject = createInternalProject;

export async function updateInternalProjectStatus(projectId: string, payload: {
    category?: '評估案' | '已開案';
    internalStatus?: 'in_progress' | 'completed' | 'terminated' | 'on_hold';
}) {
    const supabase = getSupabaseClient();
    try {
        const { data: proj, error: fetchErr } = await supabase
            .from('projects')
            .select('*')
            .eq('id', projectId)
            .single();

        if (fetchErr || !proj) throw new Error('找不到專案');

        const meta = parseProjectMeta(proj.on_hold_notes);
        meta.isInternal = true;
        if (payload.category) {
            meta.category = payload.category;
        }
        if (payload.internalStatus) {
            meta.internalStatus = payload.internalStatus;
        }

        let nextCaseNumber = proj.case_number;
        const updateData: any = {};

        if (payload.category === '已開案') {
            updateData.status = 'active';
            if (meta.category !== '已開案' || !meta.kickoffDate) {
                meta.kickoffDate = meta.kickoffDate || new Date().toISOString().slice(0, 10);
            }
            if (proj.case_number) {
                nextCaseNumber = proj.case_number.replace(/^POC[\s\-_]*/i, '').trim();
                updateData.case_number = nextCaseNumber;
            }
        } else if (payload.category === '評估案') {
            updateData.status = 'evaluation';
            if (!proj.case_number || !proj.case_number.trim()) {
                nextCaseNumber = 'POC';
                updateData.case_number = 'POC';
            }
        }

        if (payload.internalStatus === 'completed') {
            updateData.status = 'completed';
        } else if (payload.internalStatus === 'terminated') {
            updateData.status = 'cancelled';
        } else if (payload.internalStatus === 'on_hold') {
            updateData.status = 'on_hold';
            updateData.is_on_hold = true;
        } else if (payload.internalStatus === 'in_progress') {
            updateData.status = meta.category === '評估案' ? 'evaluation' : 'active';
            updateData.is_on_hold = false;
            meta.autoCompletedByClient = false;
        }

        updateData.on_hold_notes = serializeProjectMeta(meta);

        const { error: updateErr } = await supabase
            .from('projects')
            .update(updateData)
            .eq('id', projectId);

        if (updateErr) throw updateErr;

        revalidatePath('/internal-tasks');
        revalidatePath('/dashboard');

        let msg = '內部專案狀態已更新！';
        if (payload.category === '已開案') msg = '已成功轉為「已開案」！';
        else if (payload.internalStatus === 'completed') msg = '專案已標記為「已結案」！';
        else if (payload.internalStatus === 'terminated') msg = '專案已標記為「專案終止」！';
        else if (payload.internalStatus === 'on_hold') msg = '專案已標記為「暫緩」！';
        else if (payload.internalStatus === 'in_progress') msg = '專案已設為「進行中」！';

        return { 
            success: true, 
            message: msg,
            data: {
                id: projectId,
                caseNumber: nextCaseNumber,
                category: meta.category,
                internalStatus: meta.internalStatus,
                evaluationDate: meta.evaluationDate || null,
                kickoffDate: meta.kickoffDate || null,
            }
        };
    } catch (err: any) {
        console.error('更新內部專案狀態失敗:', err);
        return { success: false, message: err?.message || '更新內部專案狀態失敗' };
    }
}

export async function syncInternalProjectCompletion(internalProjectId: string, isCompleted: boolean) {
    if (!internalProjectId) return;
    const supabase = getSupabaseClient();
    try {
        const { data: proj } = await supabase
            .from('projects')
            .select('on_hold_notes')
            .eq('id', internalProjectId)
            .single();
        if (!proj) return;

        const meta = parseProjectMeta(proj.on_hold_notes);
        if (isCompleted) {
            meta.internalStatus = 'completed';
            meta.autoCompletedByClient = true;
            await supabase.from('projects').update({
                status: 'completed',
                on_hold_notes: serializeProjectMeta(meta)
            }).eq('id', internalProjectId);
        } else if (meta.autoCompletedByClient) {
            meta.internalStatus = 'in_progress';
            meta.autoCompletedByClient = false;
            await supabase.from('projects').update({
                status: meta.category === '評估案' ? 'evaluation' : 'active',
                on_hold_notes: serializeProjectMeta(meta)
            }).eq('id', internalProjectId);
        }
        revalidatePath('/internal-tasks');
    } catch (e) {
        console.error('同步內部專案結案失敗:', e);
    }
}

export async function getInternalProjectsForDropdown(): Promise<InternalProjectOption[]> {
    const internalProjects = await getAllProjectsForInternal();
    const mapped = internalProjects.map(p => ({
        id: p.id,
        caseNumber: p.caseNumber,
        name: p.name,
        category: p.projectCategory || '已開案',
        internalStatus: p.internalStatus || 'in_progress',
        sourceType: p.sourceType,
        clientName: p.clientName,
        responsiblePm: p.responsiblePm,
        clientContact: p.clientContact,
        vendorOrSupplier: p.vendorOrSupplier || '',
        expectedCompletionDate: p.expectedCompletionDate || null,
        tpmOfficeContact: p.tpmOfficeContact,
    }));

    mapped.sort((a, b) => {
        const numA = (a.caseNumber || '').trim();
        const numB = (b.caseNumber || '').trim();
        if (!numA && !numB) return 0;
        if (!numA) return 1;
        if (!numB) return -1;

        const isPureNumA = /^\d+$/.test(numA);
        const isPureNumB = /^\d+$/.test(numB);
        if (isPureNumA && isPureNumB) {
            return parseInt(numA, 10) - parseInt(numB, 10);
        }
        if (isPureNumA && !isPureNumB) return -1;
        if (!isPureNumA && isPureNumB) return 1;

        return numA.localeCompare(numB, undefined, { numeric: true, sensitivity: 'base' });
    });

    return mapped;
}

export async function getLinkedInternalProjectDetails(internalProjectId: string): Promise<{
    project: FullProject;
    actionItems: ProjectActionItem[];
} | null> {
    const supabase = getSupabaseClient();
    try {
        const [
            { data: proj, error: projErr },
            items
        ] = await Promise.all([
            supabase.from('projects').select('*').eq('id', internalProjectId).single(),
            getActionItems(internalProjectId)
        ]);

        if (projErr || !proj) return null;

        const meta = parseProjectMeta(proj.on_hold_notes);
        const isEval = meta.category ? meta.category === '評估案' : (proj.status === 'poc' || proj.status === 'evaluation');

        const clientName = meta.clientName?.trim() || '燁輝';
        const isPurCase = (proj.case_number || '').toUpperCase().startsWith('PUR');
        const sourceType: ProjectSourceType = meta.sourceType || (isPurCase ? '燁輝請購案' : (clientName.includes('燁輝') ? '燁輝列管專案' : '億威內部自建專案'));
        const { responsiblePm, tpmOfficeContact } = separatePmAndTpm(
            meta.responsiblePm,
            meta.tpmOfficeContact,
            proj.tpm_office_contact,
            proj.egiga_contact
        );
        const clientContact = meta.clientContact?.trim() || proj.yieh_phui_project_manager || '';

        const fullProj: FullProject = {
            id: proj.id,
            caseNumber: proj.case_number,
            name: proj.name,
            status: (proj.status || 'active') as any,
            isInternal: true,
            projectCategory: isEval ? '評估案' : '已開案',
            internalStatus: meta.internalStatus || (proj.status === 'completed' ? 'completed' : proj.status === 'terminated' || proj.status === 'cancelled' ? 'terminated' : proj.status === 'on_hold' || proj.status === 'on-hold' || proj.is_on_hold ? 'on_hold' : 'in_progress'),
            sourceType,
            clientName,
            responsiblePm,
            clientContact,
            expectedCompletionDate: meta.expectedCompletionDate || null,
            autoCompletedByClient: !!meta.autoCompletedByClient,
            linkedCustomerProjectId: meta.linkedCustomerProjectId,
            projectPurpose: proj.project_purpose || '',
            currentStatusAndIssues: proj.current_status_and_issues || '',
            yiehPhuiProjectManager: clientContact,
            tpmOfficeContact,
            egigaContact: proj.egiga_contact || '',
            isOnHold: !!proj.is_on_hold,
            createdAt: formatISO(proj.created_at),
            createdBy: proj.created_by || '',
            subProjects: [],
        };

        return {
            project: fullProj,
            actionItems: items
        };
    } catch (err) {
        console.error('取得關聯內部專案詳情失敗:', err);
        return null;
    }
}

/**
 * 轉存每週管制表快照（同週覆蓋）
 */
export async function saveWeeklySnapshotAction(
    periodKey: string,
    periodLabel: string,
    projects: FullProject[],
    users: User[],
    operatorName?: string
): Promise<{ success: boolean; message: string; savedAt?: string }> {
    const supabase = getSupabaseClient();
    try {
        const savedAt = new Date().toISOString();
        const payload: WeeklySnapshotData = {
            periodKey,
            periodLabel,
            savedAt,
            savedBy: operatorName || '管理者',
            projectsCount: projects.length,
            projects,
            users,
        };

        const fileName = `${periodKey}.json`;
        const buffer = Buffer.from(JSON.stringify(payload), 'utf-8');

        const { error: uploadErr } = await supabase.storage
            .from('weekly_snapshots')
            .upload(fileName, buffer, {
                upsert: true, // 同週重複轉存時直接覆蓋
                contentType: 'application/json',
            });

        if (uploadErr) {
            console.error('上傳每週快照至 Storage 失敗:', uploadErr);
            throw new Error(uploadErr.message || '儲存快照失敗');
        }

        return {
            success: true,
            message: `已成功轉出並儲存 ${periodLabel} 管制表（已覆蓋最新資料）`,
            savedAt,
        };
    } catch (err: any) {
        console.error('saveWeeklySnapshotAction error:', err);
        return {
            success: false,
            message: err.message || '儲存每週快照發生錯誤',
        };
    }
}

/**
 * 取得每週管制表週次清單（含已轉存狀態）
 */
export async function getWeeklySnapshotsListAction(): Promise<WeeklySnapshotItem[]> {
    const supabase = getSupabaseClient();
    try {
        // 1. 查詢 Storage 既有檔案
        const { data: fileList } = await supabase.storage
            .from('weekly_snapshots')
            .list();

        const storedMap = new Map<string, { updatedAt?: string }>();
        if (fileList) {
            fileList.forEach((f) => {
                if (f.name.endsWith('.json')) {
                    const key = f.name.replace(/\.json$/, '');
                    storedMap.set(key, { updatedAt: f.updated_at || undefined });
                }
            });
        }

        // 2. 自動產生本週與過去 12 週標準週次區間
        const weeks: WeeklySnapshotItem[] = [];
        const now = new Date();
        const visitedKeys = new Set<string>();

        for (let i = 0; i < 12; i++) {
            const d = subWeeks(now, i);
            const monday = startOfWeek(d, { weekStartsOn: 1 });
            const sunday = endOfWeek(d, { weekStartsOn: 1 });
            
            const key = `${format(monday, 'yyyy-MM-dd')}_${format(sunday, 'yyyy-MM-dd')}`;
            const label = `${format(monday, 'yyyy/MM/dd')} - ${format(sunday, 'MM/dd')}`;
            visitedKeys.add(key);

            const storedInfo = storedMap.get(key);
            weeks.push({
                key,
                label,
                hasSnapshot: !!storedInfo,
                savedAt: storedInfo?.updatedAt,
            });
        }

        // 3. 補入 Storage 存在但超出前 12 週的歷史檔案
        storedMap.forEach((val, key) => {
            if (!visitedKeys.has(key)) {
                const parts = key.split('_');
                let label = key;
                if (parts.length === 2) {
                    try {
                        const m = new Date(parts[0]);
                        const s = new Date(parts[1]);
                        label = `${format(m, 'yyyy/MM/dd')} - ${format(s, 'MM/dd')}`;
                    } catch {}
                }
                weeks.push({
                    key,
                    label,
                    hasSnapshot: true,
                    savedAt: val.updatedAt,
                });
            }
        });

        // 依週次由新到舊排序
        weeks.sort((a, b) => b.key.localeCompare(a.key));
        return weeks;
    } catch (err) {
        console.error('getWeeklySnapshotsListAction error:', err);
        return [];
    }
}

/**
 * 取得指定週次的快照資料
 */
export async function getWeeklySnapshotDataAction(periodKey: string): Promise<WeeklySnapshotData | null> {
    const supabase = getSupabaseClient();
    try {
        const fileName = `${periodKey}.json`;
        const { data: fileData, error: downErr } = await supabase.storage
            .from('weekly_snapshots')
            .download(fileName);

        if (downErr || !fileData) {
            return null;
        }

        const text = await fileData.text();
        return JSON.parse(text) as WeeklySnapshotData;
    } catch (err) {
        console.error('getWeeklySnapshotDataAction error:', err);
        return null;
    }
}

/**
 * 當指定週次尚未於 Storage 建立快照時，自資料庫依 reporting_period 動態彙整該週專案日誌
 */
export async function getHistoricalWeeklyProjectsAction(periodLabel: string): Promise<FullProject[]> {
    const allProjects = await getFullProjects();
    const supabase = getSupabaseClient();
    
    // 取得該週期的所有 log
    const { data: logsData } = await supabase
        .from('progress_logs')
        .select('*')
        .eq('reporting_period', periodLabel);

    if (!logsData || logsData.length === 0) {
        return allProjects;
    }

    const logsBySubProj = new Map<string, ProgressLog>();
    logsData.forEach((doc) => {
        logsBySubProj.set(doc.sub_project_id, {
            id: doc.id,
            subProjectId: doc.sub_project_id,
            reportingPeriod: doc.reporting_period || '',
            executionSummary: doc.execution_summary || '',
            nextWeekPlan: doc.next_week_plan || '',
            roadblocks: doc.roadblocks || '',
            completionPercentage: doc.completion_percentage || 0,
            updatedAt: formatISO(doc.updated_at),
            createdBy: doc.created_by || '',
        });
    });

    return allProjects.map((p) => ({
        ...p,
        subProjects: p.subProjects.map((sp) => {
            const historicalLog = logsBySubProj.get(sp.id);
            return {
                ...sp,
                latestLog: historicalLog !== undefined ? historicalLog : sp.latestLog,
            };
        }),
    }));
}

// ─────────────────────────────────────────────────────────────
// 8. 出差與行事曆行程管理模組 (Business Trip & Calendar Module)
// ─────────────────────────────────────────────────────────────

/**
 * 客戶端/伺服器通用出差行程篩選過濾器
 */
function applyTripFilters(list: BusinessTrip[], filter: TripFilter): BusinessTrip[] {
    let result = [...list];

    // 關鍵字搜尋（主題、專案、客戶、人員、地點）
    if (filter.searchKeyword && filter.searchKeyword.trim()) {
        const kw = filter.searchKeyword.toLowerCase().trim();
        result = result.filter((trip) =>
            trip.subject.toLowerCase().includes(kw) ||
            (trip.projectName && trip.projectName.toLowerCase().includes(kw)) ||
            (trip.customerName && trip.customerName.toLowerCase().includes(kw)) ||
            trip.location.toLowerCase().includes(kw) ||
            trip.travelers.some((t) => t.toLowerCase().includes(kw))
        );
    }

    // 客戶篩選
    if (filter.customerId) {
        result = result.filter((t) => t.customerId === filter.customerId);
    }

    // 專案篩選
    if (filter.projectId) {
        result = result.filter((t) => t.projectId === filter.projectId);
    }

    // 類別篩選
    if (filter.category) {
        result = result.filter((t) => t.category === filter.category);
    }

    // 狀態篩選
    if (filter.status) {
        result = result.filter((t) => t.status === filter.status);
    }

    // TPM 篩選
    if (filter.tpm) {
        result = result.filter((t) => t.tpm === filter.tpm);
    }

    // 人員篩選
    if (filter.travelers && filter.travelers.length > 0) {
        const target = filter.travelers[0].toLowerCase();
        result = result.filter((t) =>
            t.travelers.some((trav) => trav.toLowerCase().includes(target))
        );
    }

    // 日期範圍篩選
    if (filter.startDate) {
        result = result.filter((t) => t.endDate >= filter.startDate!);
    }
    if (filter.endDate) {
        result = result.filter((t) => t.startDate <= filter.endDate!);
    }

    return result;
}

/**
 * 取得所有出差行程 (支援條件篩選，具備 Supabase 主表與備援機制)
 */
export async function getBusinessTrips(filter?: TripFilter): Promise<BusinessTrip[]> {
    const supabase = getSupabaseClient();
    try {
        // 1. 優先查詢 public.business_trips 主資料表
        const { data, error } = await supabase
            .from('business_trips')
            .select('*')
            .order('start_date', { ascending: false });

        if (!error && data) {
            let list: BusinessTrip[] = data.map((doc: any) => {
                const notesRaw = doc.notes || '';
                const match = notesRaw.match(/<!--MEETING_URL:(.*?)-->/);
                const pmMatch = notesRaw.match(/<!--PM:(.*?)-->/);
                const meetingUrl = doc.meeting_url || (match ? match[1]?.trim() : undefined);
                const pm = doc.pm || (pmMatch ? pmMatch[1]?.trim() : '');
                const cleanNotes = notesRaw
                    .replace(/<!--MEETING_URL:.*?-->\n?/, '')
                    .replace(/<!--PM:.*?-->\n?/, '');

                return {
                    id: doc.id,
                    subject: doc.subject || '',
                    projectId: doc.project_id || undefined,
                    projectName: doc.project_name || '',
                    customerId: doc.customer_id || undefined,
                    customerName: doc.customer_name || '',
                    travelers: Array.isArray(doc.travelers)
                        ? doc.travelers
                        : (typeof doc.travelers === 'string' ? JSON.parse(doc.travelers || '[]') : []),
                    location: doc.location || '',
                    meetingUrl: meetingUrl || undefined,
                    startDate: doc.start_date ? String(doc.start_date).slice(0, 10) : '',
                    endDate: doc.end_date ? String(doc.end_date).slice(0, 10) : '',
                    startTime: doc.start_time || '09:00',
                    endTime: doc.end_time || '17:00',
                    category: doc.category || 'business',
                    pm: pm || '',
                    tpm: doc.tpm || '',
                    status: doc.status || 'pending',
                    lunchBoxes: doc.lunch_boxes || 0,
                    notes: cleanNotes,
                    createdBy: doc.created_by || '',
                    createdAt: formatISO(doc.created_at),
                    updatedAt: formatISO(doc.updated_at),
                };
            });

            if (filter) {
                list = applyTripFilters(list, filter);
            }
            return list;
        }

        // 2. 備援儲存讀取 (當資料表尚未於 Supabase SQL 執行時)
        const { data: fallbackRecord } = await supabase
            .from('clients')
            .select('notes')
            .eq('name', '__SYSTEM_BUSINESS_TRIPS__')
            .maybeSingle();

        if (fallbackRecord && fallbackRecord.notes) {
            try {
                let list: BusinessTrip[] = JSON.parse(fallbackRecord.notes);
                if (filter) {
                    list = applyTripFilters(list, filter);
                }
                return list;
            } catch {}
        }

        return [];
    } catch (err) {
        console.error('取得出差行程失敗:', err);
        return [];
    }
}

/**
 * 建立全新出差行程
 */
export async function createBusinessTrip(
    tripData: Omit<BusinessTrip, 'id' | 'createdAt' | 'updatedAt'>,
    operator?: AuditOperator
) {
    const supabase = getSupabaseClient();
    try {
        const nowIso = new Date().toISOString();
        let finalNotes = tripData.notes || '';
        if (tripData.meetingUrl?.trim()) {
            finalNotes = `<!--MEETING_URL:${tripData.meetingUrl.trim()}-->\n${finalNotes}`;
        }
        if (tripData.pm?.trim()) {
            finalNotes = `<!--PM:${tripData.pm.trim()}-->\n${finalNotes}`;
        }

        const payload: any = {
            subject: tripData.subject,
            project_id: tripData.projectId || null,
            project_name: tripData.projectName || '',
            customer_id: tripData.customerId || null,
            customer_name: tripData.customerName || '',
            travelers: JSON.stringify(tripData.travelers || []),
            location: tripData.location || '',
            start_date: tripData.startDate,
            end_date: tripData.endDate,
            start_time: tripData.startTime || '09:00',
            end_time: tripData.endTime || '17:00',
            category: tripData.category || 'business',
            tpm: tripData.tpm || '',
            status: tripData.status || 'pending',
            lunch_boxes: tripData.lunchBoxes || 0,
            notes: finalNotes,
            created_by: tripData.createdBy || '',
            created_at: nowIso,
            updated_at: nowIso,
        };

        const { data, error } = await supabase
            .from('business_trips')
            .insert(payload)
            .select('*')
            .single();

        if (!error && data) {
            // 寫入修改履歷
            try {
                await recordAuditLog({
                    operator,
                    actionType: 'TRIP_CREATE',
                    actionLabel: '新增行程',
                    projectId: tripData.projectId,
                    projectName: tripData.projectName || '未指定專案',
                    targetName: tripData.subject,
                    summary: `新增行事曆行程：${tripData.subject} (${tripData.startDate}${tripData.endDate && tripData.endDate !== tripData.startDate ? ` ~ ${tripData.endDate}` : ''})`,
                    diffs: [
                        { field: 'subject', label: '行程主旨', oldValue: '-', newValue: tripData.subject },
                        { field: 'date', label: '行程日期', oldValue: '-', newValue: `${tripData.startDate}${tripData.endDate && tripData.endDate !== tripData.startDate ? ` ~ ${tripData.endDate}` : ''}` },
                        { field: 'time', label: '時間時段', oldValue: '-', newValue: `${tripData.startTime || '09:00'} ~ ${tripData.endTime || '17:00'}` },
                        { field: 'location', label: '地點', oldValue: '-', newValue: tripData.location || '-' },
                        { field: 'travelers', label: '出差/參與人員', oldValue: '-', newValue: Array.isArray(tripData.travelers) ? tripData.travelers.join('、') : '-' },
                    ],
                });
            } catch (e) {
                console.warn('記錄出差行程新增履歷失敗:', e);
            }

            revalidatePath('/schedules');
            return {
                success: true,
                message: '出差行程已成功建立！',
                data: {
                    id: data.id,
                    subject: data.subject,
                    projectId: data.project_id || undefined,
                    projectName: data.project_name || '',
                    customerId: data.customer_id || undefined,
                    customerName: data.customer_name || '',
                    travelers: Array.isArray(data.travelers) ? data.travelers : JSON.parse(data.travelers || '[]'),
                    location: data.location || '',
                    meetingUrl: tripData.meetingUrl?.trim() || undefined,
                    startDate: String(data.start_date).slice(0, 10),
                    endDate: String(data.end_date).slice(0, 10),
                    startTime: data.start_time || '09:00',
                    endTime: data.end_time || '17:00',
                    category: data.category || 'business',
                    pm: tripData.pm || '',
                    tpm: data.tpm || '',
                    status: data.status || 'pending',
                    lunchBoxes: data.lunch_boxes || 0,
                    notes: tripData.notes || '',
                    createdBy: data.created_by || '',
                    createdAt: formatISO(data.created_at),
                    updatedAt: formatISO(data.updated_at),
                } as BusinessTrip,
            };
        }


        // 備援儲存機制
        const newTrip: BusinessTrip = {
            ...tripData,
            id: `trip-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            createdAt: nowIso,
            updatedAt: nowIso,
        };
        const currentList = await getBusinessTrips();
        const updatedList = [newTrip, ...currentList.filter(t => t.id !== newTrip.id)];

        await supabase.from('clients').upsert({
            name: '__SYSTEM_BUSINESS_TRIPS__',
            code: 'SYS_TRIPS',
            notes: JSON.stringify(updatedList),
            updated_at: nowIso,
        }, { onConflict: 'name' });

        revalidatePath('/schedules');
        return { success: true, message: '出差行程已成功建立！', data: newTrip };
    } catch (err: any) {
        console.error('建立出差行程失敗:', err);
        return { success: false, message: err?.message || '建立出差行程失敗' };
    }
}

/**
 * 更新出差行程
 */
export async function updateBusinessTrip(
    id: string, 
    tripData: Partial<BusinessTrip>,
    operator?: AuditOperator
) {
    const supabase = getSupabaseClient();
    try {
        const nowIso = new Date().toISOString();
        const { data: cur } = await supabase.from('business_trips').select('*').eq('id', id).maybeSingle();
        const updatePayload: any = { updated_at: nowIso };

        if (tripData.subject !== undefined) updatePayload.subject = tripData.subject;
        if (tripData.projectId !== undefined) updatePayload.project_id = tripData.projectId || null;
        if (tripData.projectName !== undefined) updatePayload.project_name = tripData.projectName;
        if (tripData.customerId !== undefined) updatePayload.customer_id = tripData.customerId || null;
        if (tripData.customerName !== undefined) updatePayload.customer_name = tripData.customerName;
        if (tripData.travelers !== undefined) updatePayload.travelers = JSON.stringify(tripData.travelers);
        if (tripData.location !== undefined) updatePayload.location = tripData.location;
        if (tripData.startDate !== undefined) updatePayload.start_date = tripData.startDate;
        if (tripData.endDate !== undefined) updatePayload.end_date = tripData.endDate;
        if (tripData.startTime !== undefined) updatePayload.start_time = tripData.startTime;
        if (tripData.endTime !== undefined) updatePayload.end_time = tripData.endTime;
        if (tripData.category !== undefined) updatePayload.category = tripData.category;
        if (tripData.tpm !== undefined) updatePayload.tpm = tripData.tpm;
        if (tripData.status !== undefined) updatePayload.status = tripData.status;
        if (tripData.lunchBoxes !== undefined) updatePayload.lunch_boxes = tripData.lunchBoxes;

        if (tripData.notes !== undefined || tripData.meetingUrl !== undefined || tripData.pm !== undefined) {
            let baseNotes = tripData.notes !== undefined ? tripData.notes : '';
            if (tripData.notes === undefined || tripData.meetingUrl === undefined || tripData.pm === undefined) {
                const curNotes = cur?.notes || '';
                const matchMeeting = curNotes.match(/<!--MEETING_URL:(.*?)-->/);
                const matchPm = curNotes.match(/<!--PM:(.*?)-->/);
                if (tripData.notes === undefined) {
                    baseNotes = curNotes
                        .replace(/<!--MEETING_URL:.*?-->\n?/, '')
                        .replace(/<!--PM:.*?-->\n?/, '');
                }
                const targetUrl = tripData.meetingUrl !== undefined ? tripData.meetingUrl?.trim() : matchMeeting?.[1]?.trim();
                const targetPm = tripData.pm !== undefined ? tripData.pm?.trim() : matchPm?.[1]?.trim();

                let finalNotes = baseNotes;
                if (targetPm) {
                    finalNotes = `<!--PM:${targetPm}-->\n${finalNotes}`;
                }
                if (targetUrl) {
                    finalNotes = `<!--MEETING_URL:${targetUrl}-->\n${finalNotes}`;
                }
                updatePayload.notes = finalNotes;
            } else {
                const targetUrl = tripData.meetingUrl?.trim();
                const targetPm = tripData.pm?.trim();
                let finalNotes = baseNotes;
                if (targetPm) {
                    finalNotes = `<!--PM:${targetPm}-->\n${finalNotes}`;
                }
                if (targetUrl) {
                    finalNotes = `<!--MEETING_URL:${targetUrl}-->\n${finalNotes}`;
                }
                updatePayload.notes = finalNotes;
            }
        }

        const { data, error } = await supabase
            .from('business_trips')
            .update(updatePayload)
            .eq('id', id)
            .select('*')
            .single();

        if (!error && data) {
            // 寫入修改履歷
            try {
                const tripDiffs: AuditDiffItem[] = [];
                if (cur) {
                    if (tripData.subject !== undefined && tripData.subject !== cur.subject) {
                        tripDiffs.push({ field: 'subject', label: '行程主旨', oldValue: cur.subject, newValue: tripData.subject });
                    }
                    const oldStart = cur.start_date ? String(cur.start_date).slice(0, 10) : '';
                    const oldEnd = cur.end_date ? String(cur.end_date).slice(0, 10) : '';
                    const newStart = tripData.startDate !== undefined ? tripData.startDate : oldStart;
                    const newEnd = tripData.endDate !== undefined ? tripData.endDate : oldEnd;
                    if (newStart !== oldStart || newEnd !== oldEnd) {
                        tripDiffs.push({
                            field: 'date',
                            label: '行程日期',
                            oldValue: `${oldStart}${oldEnd && oldEnd !== oldStart ? ` ~ ${oldEnd}` : ''}`,
                            newValue: `${newStart}${newEnd && newEnd !== newStart ? ` ~ ${newEnd}` : ''}`,
                        });
                    }
                    if (tripData.location !== undefined && tripData.location !== cur.location) {
                        tripDiffs.push({ field: 'location', label: '地點', oldValue: cur.location || '(未填)', newValue: tripData.location || '(未填)' });
                    }
                    if (tripData.travelers !== undefined) {
                        const oldTrav = Array.isArray(cur.travelers) ? cur.travelers.join('、') : (typeof cur.travelers === 'string' ? JSON.parse(cur.travelers || '[]').join('、') : '');
                        const newTrav = Array.isArray(tripData.travelers) ? tripData.travelers.join('、') : '';
                        if (oldTrav !== newTrav) {
                            tripDiffs.push({ field: 'travelers', label: '出差/參與同仁', oldValue: oldTrav || '(無)', newValue: newTrav || '(無)' });
                        }
                    }
                    if (tripData.status !== undefined && tripData.status !== cur.status) {
                        tripDiffs.push({ field: 'status', label: '狀態', oldValue: cur.status === 'confirmed' ? '已確認' : '待確認', newValue: tripData.status === 'confirmed' ? '已確認' : '待確認' });
                    }
                }

                await recordAuditLog({
                    operator,
                    actionType: 'TRIP_UPDATE',
                    actionLabel: '更新行程',
                    projectId: tripData.projectId || cur?.project_id,
                    projectName: tripData.projectName || cur?.project_name || '未指定專案',
                    targetId: id,
                    targetName: tripData.subject || cur?.subject,
                    summary: `更新行事曆行程：${tripData.subject || cur?.subject || ''}${tripDiffs.length > 0 ? ` (${tripDiffs.map(d => d.label).join('、')})` : ''}`,
                    diffs: tripDiffs.length > 0 ? tripDiffs : [
                        { field: 'info', label: '更新內容', oldValue: '原有行程資訊', newValue: '儲存更新' }
                    ],
                });
            } catch (e) {
                console.warn('記錄出差行程更新履歷失敗:', e);
            }

            revalidatePath('/schedules');
            const notesRaw = data.notes || '';
            const match = notesRaw.match(/<!--MEETING_URL:(.*?)-->/);
            const pmMatch = notesRaw.match(/<!--PM:(.*?)-->/);
            const meetingUrl = data.meeting_url || (match ? match[1]?.trim() : undefined);
            const pm = data.pm || (pmMatch ? pmMatch[1]?.trim() : '');
            const cleanNotes = notesRaw
                .replace(/<!--MEETING_URL:.*?-->\n?/, '')
                .replace(/<!--PM:.*?-->\n?/, '');

            return {
                success: true,
                message: '行程已更新！',
                data: {
                    id: data.id,
                    subject: data.subject,
                    projectId: data.project_id || undefined,
                    projectName: data.project_name || '',
                    customerId: data.customer_id || undefined,
                    customerName: data.customer_name || '',
                    travelers: Array.isArray(data.travelers) ? data.travelers : JSON.parse(data.travelers || '[]'),
                    location: data.location || '',
                    meetingUrl: meetingUrl || undefined,
                    startDate: String(data.start_date).slice(0, 10),
                    endDate: String(data.end_date).slice(0, 10),
                    startTime: data.start_time || '09:00',
                    endTime: data.end_time || '17:00',
                    category: data.category || 'business',
                    pm: pm || '',
                    tpm: data.tpm || '',
                    status: data.status || 'pending',
                    lunchBoxes: data.lunch_boxes || 0,
                    notes: cleanNotes,
                    createdBy: data.created_by || '',
                    createdAt: formatISO(data.created_at),
                    updatedAt: formatISO(data.updated_at),
                } as BusinessTrip,
            };
        }

        // 備援更新
        const currentList = await getBusinessTrips();
        let updatedTrip: BusinessTrip | undefined;
        const updatedList = currentList.map((t) => {
            if (t.id === id) {
                updatedTrip = { ...t, ...tripData, updatedAt: nowIso };
                return updatedTrip;
            }
            return t;
        });

        await supabase.from('clients').upsert({
            name: '__SYSTEM_BUSINESS_TRIPS__',
            code: 'SYS_TRIPS',
            notes: JSON.stringify(updatedList),
            updated_at: nowIso,
        }, { onConflict: 'name' });

        revalidatePath('/schedules');
        return { success: true, message: '行程已更新！', data: updatedTrip };
    } catch (err: any) {
        console.error('更新出差行程失敗:', err);
        return { success: false, message: err?.message || '更新行程失敗' };
    }
}

/**
 * 刪除出差行程
 */
export async function deleteBusinessTrip(id: string, operator?: AuditOperator) {
    const supabase = getSupabaseClient();
    try {
        const { data: tripData } = await supabase.from('business_trips').select('subject, start_date, location, project_id, project_name, notion_page_id').eq('id', id).maybeSingle();

        // 若此行程來自 Notion，將其 notion_page_id 記錄至已刪除清單，避免後續同步重複加回
        if (tripData?.notion_page_id) {
            const { data: blacklistRow } = await supabase
                .from('clients')
                .select('notes')
                .eq('name', '__DELETED_NOTION_PAGE_IDS__')
                .maybeSingle();

            let deletedIds: string[] = [];
            try {
                if (blacklistRow?.notes) deletedIds = JSON.parse(blacklistRow.notes);
            } catch (e) {
                deletedIds = [];
            }

            if (!deletedIds.includes(tripData.notion_page_id)) {
                deletedIds.push(tripData.notion_page_id);
                await supabase.from('clients').upsert({
                    name: '__DELETED_NOTION_PAGE_IDS__',
                    code: 'NOTION_BLACKLIST',
                    notes: JSON.stringify(deletedIds),
                    updated_at: new Date().toISOString(),
                }, { onConflict: 'name' });
            }
        }

        const { error } = await supabase.from('business_trips').delete().eq('id', id);
        if (error) throw error;
        
        // 寫入修改履歷
        try {
            await recordAuditLog({
                operator,
                actionType: 'TRIP_DELETE',
                actionLabel: '刪除行程',
                projectId: tripData?.project_id,
                projectName: tripData?.project_name || '未指定專案',
                targetId: id,
                targetName: tripData?.subject,
                summary: `刪除行事曆行程：${tripData?.subject || id}`,
                diffs: [
                    { field: 'status', label: '行程狀態', oldValue: '已排定', newValue: '已刪除' },
                    { field: 'date', label: '原定日期', oldValue: `${tripData?.start_date ? String(tripData.start_date).slice(0, 10) : ''}`, newValue: '-' },
                    { field: 'location', label: '地點', oldValue: tripData?.location || '-', newValue: '-' },
                ],
            });
        } catch (e) {
            console.warn('記錄出差行程刪除履歷失敗:', e);
        }

        // 同步處理備援
        const currentList = await getBusinessTrips();
        const updatedList = currentList.filter((t) => t.id !== id);
        await supabase.from('clients').upsert({
            name: '__SYSTEM_BUSINESS_TRIPS__',
            code: 'SYS_TRIPS',
            notes: JSON.stringify(updatedList),
            updated_at: new Date().toISOString(),
        }, { onConflict: 'name' });

        revalidatePath('/schedules');
        return { success: true, message: '出差行程已成功刪除！' };
    } catch (err: any) {
        console.error('刪除出差行程失敗:', err);
        return { success: false, message: err?.message || '刪除行程失敗' };
    }
}

/**
 * 切換出差行程狀態 (已確認 <-> 待確認)
 */
export async function updateBusinessTripStatus(
    id: string, 
    status: 'confirmed' | 'pending',
    operator?: AuditOperator
) {
    return await updateBusinessTrip(id, { status }, operator);
}


/**
 * 取得假日清單 (自動合併台灣法定假日與使用者自訂假日)
 */
export async function getHolidays(): Promise<Holiday[]> {
    const supabase = getSupabaseClient();
    try {
        const { data: record } = await supabase
            .from('clients')
            .select('notes')
            .eq('name', '__SYSTEM_HOLIDAYS__')
            .maybeSingle();

        const customHolidays: Holiday[] = record && record.notes ? JSON.parse(record.notes) : [];

        // 合併預設台灣假日與自訂假日（依日期去重）
        const map = new Map<string, Holiday>();
        DEFAULT_TAIWAN_HOLIDAYS.forEach((h) => map.set(h.date, h));
        customHolidays.forEach((h) => map.set(h.date, h));

        return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
    } catch (err) {
        console.warn('取得假日失敗，回傳預設法定假日:', err);
        return DEFAULT_TAIWAN_HOLIDAYS;
    }
}

/**
 * 假日管理的伺服器端權限（2026-12-02 補上；原本伺服器端沒有檢查）：
 * 以登入時伺服器簽發的 httpOnly 簽章 cookie 取得登入者，角色以 users 表為準（accessRoleOf，和畫面同一套規則），
 * 只有 HOLIDAY_EDIT_ROLES（src/lib/module-access.ts）可以新增／修改／刪除。
 */
async function authorizeHolidayEdit(): Promise<
    { ok: true; operator: AuditOperator } | { ok: false; message: string; needLogin?: boolean }
> {
    const email = getSessionEmail();
    if (!email) return { ok: false, needLogin: true, message: '為了確認身分，請重新登入一次後再修改假日' };
    const user = await syncCurrentUser(email);
    if (!user) return { ok: false, needLogin: true, message: '找不到此帳號，請重新登入' };
    const role = accessRoleOf({ role: user.role, department: user.department, email, company: user.company });
    if (!canEditHolidays(role)) return { ok: false, message: '沒有修改假日的權限' };
    setSessionCookie(email);
    return { ok: true, operator: { name: user.displayName || email, email, role, department: user.department } };
}

/** 假日改了：專案行程、專案檢討（計畫排程的工作日曆、自動順延）都要重新讀 */
function revalidateHolidayPages() {
    revalidatePath('/schedules');
    revalidatePath('/project-review', 'layout');
}

/**
 * 批次新增或更新自訂假日 (支援連續假期起訖區間修改)
 */
export async function saveHolidaysBatch(holidaysToSave: Holiday[], removeIdsOrDates?: string[]) {
    const auth = await authorizeHolidayEdit();
    if (!auth.ok) return { success: false as const, message: auth.message, needLogin: auth.needLogin };
    const supabase = getSupabaseClient();
    try {
        const { data: record } = await supabase
            .from('clients')
            .select('notes')
            .eq('name', '__SYSTEM_HOLIDAYS__')
            .maybeSingle();

        let list: Holiday[] = record && record.notes ? JSON.parse(record.notes) : [];

        // 移除指定欲替換的舊假日 id 或日期
        if (removeIdsOrDates && removeIdsOrDates.length > 0) {
            const removeSet = new Set(removeIdsOrDates);
            list = list.filter((h) => !removeSet.has(h.id) && !removeSet.has(h.date));
        }

        // 逐一更新或寫入
        holidaysToSave.forEach((newH) => {
            const index = list.findIndex((h) => h.id === newH.id || h.date === newH.date);
            if (index >= 0) {
                list[index] = newH;
            } else {
                list.push(newH);
            }
        });

        await supabase.from('clients').upsert({
            name: '__SYSTEM_HOLIDAYS__',
            code: 'SYS_HOLIDAYS',
            notes: JSON.stringify(list),
            updated_at: new Date().toISOString(),
        }, { onConflict: 'name' });

        revalidateHolidayPages();
        const days = holidaysToSave.map((h) => h.date).sort();
        await recordAuditLog({
            operator: auth.operator,
            actionType: 'OTHER',
            actionLabel: '假日管理：儲存假日',
            targetName: holidaysToSave[0]?.name,
            summary: `儲存假日「${holidaysToSave[0]?.name ?? ''}」${days.length > 1 ? `${days[0]}～${days[days.length - 1]}（${days.length} 天）` : days[0] ?? ''}，類別：${holidaysToSave[0]?.category ?? '—'}${removeIdsOrDates?.length ? `；移除舊日期 ${removeIdsOrDates.length} 筆` : ''}`,
            metadata: { saved: holidaysToSave.map((h) => ({ date: h.date, name: h.name, category: h.category })), removed: removeIdsOrDates ?? [] },
        });
        return { success: true, message: `已成功儲存 ${holidaysToSave.length} 筆放假日設定！` };
    } catch (err: any) {
        console.error('批次儲存假日失敗:', err);
        return { success: false, message: err?.message || '批次儲存假日失敗' };
    }
}

/**
 * 新增或更新單筆自訂假日
 */
export async function saveHoliday(holiday: Holiday) {
    return saveHolidaysBatch([holiday]);
}

/**
 * 刪除自訂假日
 */
export async function deleteHoliday(idOrDate: string) {
    const auth = await authorizeHolidayEdit();
    if (!auth.ok) return { success: false as const, message: auth.message, needLogin: auth.needLogin };
    const supabase = getSupabaseClient();
    try {
        const { data: record } = await supabase
            .from('clients')
            .select('notes')
            .eq('name', '__SYSTEM_HOLIDAYS__')
            .maybeSingle();

        let list: Holiday[] = record && record.notes ? JSON.parse(record.notes) : [];
        const removed = list.filter((h) => h.id === idOrDate || h.date === idOrDate);
        list = list.filter((h) => h.id !== idOrDate && h.date !== idOrDate);

        await supabase.from('clients').upsert({
            name: '__SYSTEM_HOLIDAYS__',
            code: 'SYS_HOLIDAYS',
            notes: JSON.stringify(list),
            updated_at: new Date().toISOString(),
        }, { onConflict: 'name' });

        revalidateHolidayPages();
        await recordAuditLog({
            operator: auth.operator,
            actionType: 'OTHER',
            actionLabel: '假日管理：刪除假日',
            targetName: removed[0]?.name,
            summary: `刪除假日${removed.length ? removed.map((h) => `「${h.name}」${h.date}`).join('、') : `（${idOrDate}，自訂清單中沒有這筆）`}`,
            metadata: { idOrDate, removed: removed.map((h) => ({ date: h.date, name: h.name, category: h.category })) },
        });
        return { success: true, message: '已移除自訂假日！' };
    } catch (err: any) {
        console.error('刪除假日失敗:', err);
        return { success: false, message: err?.message || '刪除假日失敗' };
    }
}


// --- 專案檢討會（src/lib/review）使用：只新增、不改既有函式 ---

/**
 * 取得單一專案的基本資料與「負責 PM」（與 getAllProjectsForInternal 相同的判斷方式），
 * 供檢討會 server action 在伺服器端檢查「是否為本專案負責人」。找不到專案回傳 null。
 */
export async function getProjectInfoForReview(projectId: string): Promise<{
    id: string;
    name: string;
    caseNumber: string;
    responsiblePm: string;
    clientName: string;
} | null> {
    if (!projectId) return null;
    const supabase = getSupabaseClient();
    const { data: doc, error } = await supabase
        .from('projects')
        .select('id, name, case_number, on_hold_notes, tpm_office_contact, egiga_contact')
        .eq('id', projectId)
        .maybeSingle();
    if (error || !doc) return null;
    const meta = parseProjectMeta(doc.on_hold_notes);
    const { responsiblePm } = separatePmAndTpm(
        meta.responsiblePm,
        meta.tpmOfficeContact,
        doc.tpm_office_contact,
        doc.egiga_contact
    );
    return {
        id: doc.id,
        name: doc.name || '',
        caseNumber: doc.case_number || '',
        responsiblePm,
        clientName: meta.clientName?.trim() || '',
    };
}

/** 登出時清除伺服器端登入憑證（httpOnly cookie） */
export async function logoutSession(): Promise<void> {
    clearSessionCookie();
}
