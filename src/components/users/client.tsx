'use client';

import { useState } from 'react';
import { Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';

import { Button } from '@/components/ui/button';
import { DataTable } from '@/components/users/data-table';
import { columns } from '@/components/users/columns';
import { UserForm } from '@/components/users/user-form';
import { ResetPasswordDialog } from '@/components/users/reset-password-dialog';
import { User, Client } from '@/types';
import { useAdmin } from '@/components/admin-context';
import { Users as UsersIcon } from 'lucide-react';
import { isManagedYiehphuiAccount } from '@/lib/module-access';

interface UsersClientProps {
  data: User[];
  clients?: Client[];
}

export function UsersClient({ data, clients = [] }: UsersClientProps) {
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  const [isResetPasswordOpen, setIsResetPasswordOpen] = useState(false);
  const [selectedResetUser, setSelectedResetUser] = useState<User | null>(null);

  const { isSuperAdmin, accountScope, setIsLoginDialogOpen } = useAdmin();
  const isYiehphuiScope = accountScope === 'yiehphui';
  // 燁輝/管理者只看得到自己能管理的燁輝一般帳號（伺服器端另有把關）
  const rows = isYiehphuiScope ? data.filter((u) => isManagedYiehphuiAccount(u)) : data;
  const router = useRouter();

  const handleOpenForm = (user: User | null = null) => {
    setSelectedUser(user);
    setIsFormOpen(true);
  };

  const handleFormClose = () => {
    setIsFormOpen(false);
    setSelectedUser(null);
    router.refresh();
  };

  const handleOpenResetPassword = (user: User) => {
    setSelectedResetUser(user);
    setIsResetPasswordOpen(true);
  };

  if (accountScope === 'none') {
    return (
      <div className="flex flex-col items-center justify-center py-16 px-4 text-center bg-card rounded-xl border border-slate-200 shadow-xs max-w-lg mx-auto mt-8">
        <div className="p-3 bg-blue-50 rounded-full text-blue-600 mb-3">
          <UsersIcon className="h-8 w-8" />
        </div>
        <h2 className="text-lg font-bold text-slate-800 mb-1">需要管理者權限</h2>
        <p className="text-xs text-muted-foreground mb-5 max-w-sm">
          「成員管理」為系統管理者專屬功能。請登入管理者帳號後再進行維護。
        </p>
        <Button onClick={() => setIsLoginDialogOpen(true)} className="gap-2 text-xs">
          管理者登入
        </Button>
      </div>
    );
  }

  return (
    <>
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
        <div className="text-xs">
          {isYiehphuiScope ? (
            <span className="text-sky-800 bg-sky-50 border border-sky-200 px-2.5 py-1 rounded-md font-medium inline-block">
              🛡️ 您是<strong>燁輝/管理者</strong>：只能新增、編輯、重設密碼與刪除<strong>燁輝帳號</strong>（@yiehphui.com.tw），新帳號一律為「燁輝/其他」權限。
            </span>
          ) : isSuperAdmin ? (
            <span className="text-amber-800 bg-amber-50 border border-amber-200 px-2.5 py-1 rounded-md font-medium inline-block">
              👑 您具有<strong>主管理員</strong>權限，可進行成員管理、升降階授權、設定登入密碼與刪除帳號。
            </span>
          ) : (
            <span className="text-slate-600 bg-slate-100 border border-slate-200 px-2.5 py-1 rounded-md font-medium inline-block">
              🛡️ 您以<strong>管理員</strong>身分維護基本成員資料（升降階授權、密碼設定與刪除帳號由主管理員專責執行）。
            </span>
          )}
        </div>
        <Button onClick={() => handleOpenForm()} className="shadow-xs">
          <Plus className="mr-2 h-4 w-4" /> 新增成員
        </Button>
      </div>

      {(() => {
        if (isYiehphuiScope) return null;
        const pendingEditUsers = data.filter((u) => u.status === 'pending_edit');
        if (pendingEditUsers.length === 0) return null;
        return (
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 p-3 bg-amber-50/90 border border-amber-200 rounded-lg text-xs text-amber-900 shadow-2xs">
            <div className="flex items-center gap-2">
              <span className="flex h-2 w-2 rounded-full bg-amber-500 animate-pulse shrink-0" />
              <span>
                共有 <strong>{pendingEditUsers.length}</strong> 位專案或待辦手動鍵入之「待編輯人員」待維護細節：
                <span className="font-semibold ml-1">{pendingEditUsers.map((u) => u.displayName).join('、')}</span>
              </span>
            </div>
            <span className="text-[11px] text-amber-700 font-medium shrink-0">
              點擊列表「編輯」即可設定 Email、密碼與部門並切換啟用
            </span>
          </div>
        );
      })()}
      <DataTable
        columns={columns({
          onEdit: handleOpenForm,
          onResetPassword: handleOpenResetPassword,
          isSuperAdmin: true, // 能進到這裡就有帳號管理權限（範圍由 rows 與伺服器端限制）
        })}
        data={rows}
        searchKey="displayName"
        clients={clients}
      />
      {isFormOpen && (
        <UserForm
          isOpen={isFormOpen}
          onClose={handleFormClose}
          initialData={selectedUser}
          clients={clients}
        />
      )}
      {isResetPasswordOpen && selectedResetUser && (
        <ResetPasswordDialog
          isOpen={isResetPasswordOpen}
          setIsOpen={setIsResetPasswordOpen}
          user={selectedResetUser}
          onSuccess={() => router.refresh()}
        />
      )}
    </>
  );
}
