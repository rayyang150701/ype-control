'use client';

import React, { useState } from 'react';
import { LockKeyhole, Loader2, ShieldCheck } from 'lucide-react';
import { useAdmin } from '@/components/admin-context';
import { loginUser } from '@/lib/actions';
import { useToast } from '@/hooks/use-toast';

export function AuthGate({ children }: { children: React.ReactNode }) {
  const { currentUser, role, isLoaded, login } = useAdmin();
  const { toast } = useToast();
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  // 尚未完成 localStorage 登入狀態檢查前，不渲染任何系統內容避免資料閃現
  if (!isLoaded) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-slate-50 text-slate-500 gap-2">
        <Loader2 className="w-6 h-6 animate-spin text-blue-600" />
        <span className="text-sm font-medium">正在驗證登入狀態...</span>
      </div>
    );
  }

  // 未登入者或訪客身分一律阻擋，不可檢視任何頁籤或專案內容
  if (!currentUser || role === 'guest') {
    const handleSubmit = async (e: React.FormEvent) => {
      e.preventDefault();
      if (!account.trim() || !password) {
        setError('請輸入帳號與密碼');
        return;
      }
      setError('');
      setIsLoading(true);
      try {
        const res = await loginUser({
          accountOrEmail: account.trim(),
          password,
        });
        if (!res) {
          setError('無法連線驗證伺服器，請重新整理後再試。');
          return;
        }
        if (res.success && res.user) {
          login(res.user);
          toast({
            title: '登入成功',
            description: `歡迎回來，${res.user.displayName || res.user.username}`,
          });
        } else {
          setError(res.message || '帳號或密碼錯誤，請重新確認後再試。');
        }
      } catch (err: any) {
        setError(err?.message || '登入系統異常，請稍後再試。');
      } finally {
        setIsLoading(false);
      }
    };

    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-slate-900 via-slate-800 to-blue-950 p-4">
        <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl overflow-hidden border border-slate-200">
          <div className="bg-slate-900 px-8 py-6 text-white text-center space-y-2">
            <div className="mx-auto w-12 h-12 rounded-xl bg-blue-600/20 border border-blue-400/40 flex items-center justify-center">
              <LockKeyhole className="w-6 h-6 text-blue-400" />
            </div>
            <h1 className="text-xl font-bold tracking-tight">智慧製造執行方案進度管制表</h1>
            <p className="text-xs text-slate-400">
              本系統為內部專案管控平台，未登入者無法檢視任何資料
            </p>
          </div>

          <form onSubmit={handleSubmit} className="p-8 space-y-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">
                登入帳號 (Email 或 admin)
              </label>
              <input
                type="text"
                required
                autoFocus
                value={account}
                onChange={(e) => setAccount(e.target.value)}
                placeholder="例如：admin 或 user@emmt.com.tw"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">密碼</label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            {error && (
              <div className="text-center text-xs font-medium text-red-700 bg-red-50 py-2.5 px-3 rounded-lg border border-red-200">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={isLoading}
              className="w-full py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>驗證登入中...</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-4 h-4" />
                  <span>立即登入系統</span>
                </>
              )}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
