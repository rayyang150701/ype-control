'use client';

import Link from 'next/link';
import type { ReviewDataMode } from '@/lib/review/types';
import { withDemo } from './shared';

export type ProjectTab = 'review' | 'progress' | 'plan' | 'simulate';

const TABS: { key: ProjectTab; label: string; path: string }[] = [
  { key: 'review', label: '檢討頁', path: '' },
  { key: 'progress', label: '實際進度', path: '/progress' },
  { key: 'plan', label: '計畫排程', path: '/plan' },
  { key: 'simulate', label: '衝擊模擬', path: '/simulate' },
];

/** 單一專案的四個分頁：檢討頁／實際進度／計畫排程／衝擊模擬 */
export function ProjectTabs({ projectId, active, mode }: { projectId: string; active: ProjectTab; mode: ReviewDataMode }) {
  const base = `/project-review/${encodeURIComponent(projectId)}`;
  return (
    <nav className="mt-2 flex gap-1 border-b border-slate-200 print:hidden" aria-label="專案分頁">
      {TABS.map((t) => {
        const on = t.key === active;
        return (
          <Link
            key={t.key}
            href={withDemo(`${base}${t.path}`, mode)}
            aria-current={on ? 'page' : undefined}
            className={`-mb-px rounded-t-md border px-3 py-1.5 text-sm font-semibold transition ${
              on
                ? 'border-slate-200 border-b-white bg-white text-slate-900'
                : 'border-transparent text-slate-500 hover:bg-slate-100 hover:text-slate-800'
            }`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
