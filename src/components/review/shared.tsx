'use client';

import Link from 'next/link';
import { AlertTriangle } from 'lucide-react';
import { useAdmin } from '@/components/admin-context';
import type { ReviewDataMode } from '@/lib/review/types';

/** 列印成 PDF 的頁面設定（A4 橫式、保留色塊） */
export function ReviewPrintStyles() {
  return (
    <style>{`
      @media print {
        @page { size: A4 landscape; margin: 8mm; }
        html, body { background: #fff !important; }
        .review-print-color, .review-print-color * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
      }
    `}</style>
  );
}

export function ModeBanner({ mode, notice }: { mode: ReviewDataMode; notice?: string }) {
  if (mode !== 'demo') return null;
  return (
    <div className="mb-4 flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 print:hidden">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>
        <b className="mr-1 rounded bg-amber-200 px-1.5 py-0.5 text-xs">展示假資料</b>
        {notice || '展示模式：以下都是假資料，修改不會寫入資料庫。'}
      </span>
    </div>
  );
}

/** 專案檢討會的檢視權限（與 Gap-analysis 相同，見 admin-context 的 projectReview）；展示模式（虛構資料）不擋 */
export function ReviewViewGate({ mode, children }: { mode: ReviewDataMode; children: React.ReactNode }) {
  const { permissions, isLoaded } = useAdmin();
  if (mode === 'demo') return <>{children}</>;
  if (!isLoaded) return <div className="py-12 text-center text-muted-foreground">載入中…</div>;
  if (!permissions.projectReview.canView) {
    return (
      <div className="py-16 text-center text-slate-600">
        <p className="font-semibold">此帳號沒有檢視「專案檢討會」的權限</p>
        <p className="mt-1 text-sm">請登入有「專案檢討會」檢視權限的帳號（見權限管制表）。</p>
      </div>
    );
  }
  return <>{children}</>;
}

export function withDemo(href: string, mode: ReviewDataMode) {
  if (mode !== 'demo') return href;
  return href.includes('?') ? `${href}&demo=1` : `${href}?demo=1`;
}

export function DelayBadge({ days, size = 'md' }: { days: number | null; size?: 'sm' | 'md' | 'lg' }) {
  const cls =
    size === 'lg' ? 'text-2xl font-extrabold' : size === 'sm' ? 'text-xs font-semibold' : 'text-sm font-bold';
  if (days === null) return <span className={`${cls} text-slate-400`}>—</span>;
  if (days > 0) return <span className={`${cls} text-red-600`}>延誤 +{days} 天</span>;
  if (days < 0) return <span className={`${cls} text-emerald-600`}>提前 {-days} 天</span>;
  return <span className={`${cls} text-emerald-600`}>準時</span>;
}

export function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link href={href} className="text-sm text-blue-700 hover:underline print:hidden">
      ← {label}
    </Link>
  );
}

export const inputCls =
  'h-9 w-full rounded-md border border-slate-300 bg-white px-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-400 disabled:bg-slate-100 disabled:text-slate-500';
