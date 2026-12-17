'use client';

import Link from 'next/link';
import { CheckSquare, FileText, Lock, PackageCheck, Wrench } from 'lucide-react';
import { useAdmin } from '@/components/admin-context';

export type CommonToolTab = 'contracts' | 'completion' | 'delivery';

interface ToolsShellProps {
  active: CommonToolTab;
  children: React.ReactNode;
}

export function ToolsShell({ active, children }: ToolsShellProps) {
  const { permissions, isLoaded } = useAdmin();

  if (!isLoaded) return null;

  const canEnterAny = permissions.commonTools.canView || permissions.contracts.canView;
  if (!canEnterAny) {
    return (
      <div className="mx-auto max-w-3xl p-10 text-center text-slate-500">
        「常用工具」目前僅開放內部團隊帳號使用，請先登入正式內部帳號。
      </div>
    );
  }

  const tabs: {
    key: CommonToolTab;
    href: string;
    label: string;
    desc: string;
    icon: React.ReactNode;
    allowed: boolean;
    lockedTitle?: string;
  }[] = [
    {
      key: 'contracts',
      href: '/contracts',
      label: '合約生成工具',
      desc: '上傳簽呈產出合約與驗收單',
      icon: <FileText className="h-4 w-4" />,
      allowed: permissions.contracts.canView,
      lockedTitle: '目前僅開放管理者與指定帳號使用',
    },
    {
      key: 'completion',
      href: '/tools/completion',
      label: '完工單工具',
      desc: '輸入施工與完工欄位自動下載 Word',
      icon: <CheckSquare className="h-4 w-4" />,
      allowed: permissions.commonTools.canView,
    },
    {
      key: 'delivery',
      href: '/tools/delivery',
      label: '出貨單工具',
      desc: '輸入品項明細與聯絡資訊自動下載 Word',
      icon: <PackageCheck className="h-4 w-4" />,
      allowed: permissions.commonTools.canView,
    },
  ];

  return (
    <div className="mx-auto max-w-[1440px] space-y-5 p-4 sm:p-6">
      <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900">
            <Wrench className="h-6 w-6 text-blue-600" />
            <span>常用工具</span>
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            集中管理合約生成、完工單與出貨單產出工具；完工單與出貨單於本機即時組裝 Word 檔，不需上傳伺服器。
          </p>
        </div>
        <nav aria-label="常用工具子分頁" className="flex flex-wrap items-center gap-2">
          {tabs.map((tab) => {
            const isActive = active === tab.key;
            if (!tab.allowed) {
              return (
                <span
                  key={tab.key}
                  aria-disabled="true"
                  title={tab.lockedTitle || '目前未開放此帳號使用'}
                  className="inline-flex cursor-not-allowed select-none items-center gap-1.5 rounded-lg border border-dashed border-slate-300 bg-slate-100/80 px-3.5 py-2 text-sm font-semibold text-slate-400"
                >
                  <Lock className="h-3.5 w-3.5" />
                  <span>{tab.label}</span>
                </span>
              );
            }
            return (
              <Link
                key={tab.key}
                href={tab.href}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 text-sm font-semibold transition-all ${
                  isActive
                    ? 'border-blue-600 bg-blue-600 text-white shadow-sm'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-blue-300 hover:bg-blue-50/50 hover:text-blue-700'
                }`}
                title={tab.desc}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </Link>
            );
          })}
        </nav>
      </div>

      <div>{children}</div>
    </div>
  );
}
