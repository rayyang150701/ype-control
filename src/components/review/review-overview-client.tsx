'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FileDown, FolderPlus, Search, X } from 'lucide-react';
import { useAdmin } from '@/components/admin-context';
import { NewPocProjectDialog } from '@/components/internal/new-poc-project-dialog';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { getUsers } from '@/lib/actions';
import type { User } from '@/types';
import { computeProjectReview, signed, type ProjectSummary } from '@/lib/review/calc';
import { fmtDate } from '@/lib/review/dates';
import type { DateStr, ProjectScheduleDataset, ReviewDataMode } from '@/lib/review/types';
import { DelayBadge, ModeBanner, ReviewPrintStyles, ReviewViewGate, inputCls, withDemo } from './shared';
import { HolidayButton } from './holiday-button';
import { readDemoOverride } from './use-review-dataset';

interface Props {
  datasets: ProjectScheduleDataset[];
  mode: ReviewDataMode;
  notice?: string;
  today: DateStr;
}

export function ReviewOverviewClient(props: Props) {
  return (
    <ReviewViewGate mode={props.mode}>
      <OverviewInner {...props} />
    </ReviewViewGate>
  );
}

/**
 * 「＋新增專案」：和「專案待辦」頁共用同一個新增專案對話框（NewPocProjectDialog → createPocProject，寫同一張 projects 表），
 * 顯示條件也和專案待辦頁一樣（isAdmin＝admin 或 management 角色）。從這裡開啟時類別預設「已開案」。
 * 展示模式不寫資料庫：按鈕停用並提示。
 */
function NewProjectButton({ mode }: { mode: ReviewDataMode }) {
  const { isAdmin, isLoaded } = useAdmin();
  const router = useRouter();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [users, setUsers] = useState<User[]>([]);

  useEffect(() => {
    if (open && !users.length) getUsers().then((u) => setUsers(u ?? [])).catch(() => {});
  }, [open, users.length]);

  if (mode === 'demo') {
    return (
      // 停用的按鈕不會顯示 title，所以提示放在外層
      <span title="展示模式不能新增專案（不會寫入資料庫）" className="inline-flex">
        <Button size="sm" disabled aria-label="新增專案（展示模式不能新增專案）">
          <FolderPlus className="mr-1 h-4 w-4" />
          新增專案
        </Button>
      </span>
    );
  }
  if (!isLoaded || !isAdmin) return null;
  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)}>
        <FolderPlus className="mr-1 h-4 w-4" />
        新增專案
      </Button>
      <NewPocProjectDialog
        open={open}
        onOpenChange={setOpen}
        users={users}
        defaultCategory="已開案"
        source="專案檢討會"
        onSuccess={(proj) => {
          router.refresh(); // 總表重新讀取，出現新專案
          if (proj?.id && proj.projectCategory === '已開案') {
            router.push(`/project-review/${encodeURIComponent(proj.id)}/plan`);
          } else {
            toast({ title: '評估案不會出現在專案檢討', description: '已在「專案待辦」建立；轉成已開案後才會出現在這裡。' });
          }
        }}
      />
    </>
  );
}

function OverviewInner({ datasets: initial, mode, notice, today }: Props) {
  // 假日改了 → 重新讀總表（各專案的自動順延用新的工作日曆）
  const router = useRouter();
  const [datasets, setDatasets] = useState(initial);
  const [pm, setPm] = useState('');
  useEffect(() => {
    // 展示模式：套用這個分頁改過的資料；正式資料：伺服器重新讀取後（router.refresh）換成最新的
    setDatasets(mode === 'demo' ? initial.map((d) => readDemoOverride(d.project.id) ?? d) : initial);
  }, [mode, initial]);

  const rows = useMemo(
    () =>
      datasets
        .map((ds) => ({ ds, s: computeProjectReview(ds, today).summary }))
        .sort((a, b) => (b.s.delayDays ?? -Infinity) - (a.s.delayDays ?? -Infinity) || a.ds.project.name.localeCompare(b.ds.project.name)),
    [datasets, today],
  );
  const [q, setQ] = useState('');
  const [client, setClient] = useState('');
  const [status, setStatus] = useState<StatusFilter>('');
  const [showCompleted, setShowCompleted] = useState(false);
  const completedCount = useMemo(
    () => rows.filter(({ ds }) => ds.project.internalStatus === 'completed').length,
    [rows],
  );
  const visibleBase = useMemo(
    () => (showCompleted ? rows : rows.filter(({ ds }) => ds.project.internalStatus !== 'completed')),
    [rows, showCompleted],
  );
  const pms = Array.from(new Set(visibleBase.map(({ ds }) => ds.project.responsiblePm).filter(Boolean))).sort();
  const clients = Array.from(new Set(visibleBase.map(({ ds }) => ds.project.clientName).filter(Boolean))).sort();
  const needle = q.trim().toLowerCase();
  const shown = visibleBase.filter(({ ds, s }) => {
    if (pm && ds.project.responsiblePm !== pm) return false;
    if (client && ds.project.clientName !== client) return false;
    if (status && statusOf(s) !== status) return false;
    if (needle) {
      const hay = [ds.project.name, ds.project.caseNumber, ds.project.clientName, ds.project.responsiblePm, s.mainReason?.description, s.mainReason?.category]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
  const filtered = !!(pm || client || status || needle);
  const withSchedule = shown.filter((r) => r.s.hasSchedule);
  const late = withSchedule.filter((r) => (r.s.delayDays ?? 0) > 0);

  return (
    <div className="mx-auto max-w-[1800px]">
      <ReviewPrintStyles />
      <ModeBanner mode={mode} notice={notice} />
      <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900 sm:text-2xl">專案檢討 · 多專案總表</h1>
          <p className="text-sm text-slate-600">
            {fmtDate(today)} · {withSchedule.length} 個專案有排程，{late.length} 個延誤中 · 依延遲天數排序（日曆天，比開案版本）
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <Button variant="outline" size="sm" onClick={() => window.print()}>
            <FileDown className="mr-1 h-4 w-4" />
            匯出 PDF
          </Button>
          <HolidayButton mode={mode} onChanged={() => router.refresh()} />
          <NewProjectButton mode={mode} />
        </div>
      </div>

      {/* 搜尋與篩選 */}
      <div className="mt-4 flex flex-col gap-2 rounded-xl border border-slate-200 bg-white p-2 sm:flex-row sm:flex-wrap sm:items-center print:hidden">
        <div className="relative min-w-0 flex-1 sm:min-w-[16rem]">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            className={`${inputCls} pl-8`}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜尋專案名稱、案號、客戶、負責人、延誤原因…"
            aria-label="搜尋專案"
          />
        </div>
        <select className={`${inputCls} sm:w-40`} value={client} onChange={(e) => setClient(e.target.value)} aria-label="客戶篩選">
          <option value="">全部客戶</option>
          {clients.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <select className={`${inputCls} sm:w-36`} value={pm} onChange={(e) => setPm(e.target.value)} aria-label="負責人篩選">
          <option value="">全部負責人</option>
          {pms.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
        <select className={`${inputCls} sm:w-36`} value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)} aria-label="狀態篩選">
          {STATUS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
        {completedCount > 0 && (
          <label className="inline-flex h-9 cursor-pointer select-none items-center gap-1.5 whitespace-nowrap rounded-md border border-slate-200 bg-slate-50 px-2.5 text-sm text-slate-700 hover:bg-slate-100">
            <input
              type="checkbox"
              className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              checked={showCompleted}
              onChange={(e) => setShowCompleted(e.target.checked)}
            />
            <span>顯示已結案（{completedCount}）</span>
          </label>
        )}
        {filtered && (
          <button
            type="button"
            className="inline-flex h-9 items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 text-sm text-slate-600 hover:bg-slate-100"
            onClick={() => {
              setQ('');
              setClient('');
              setPm('');
              setStatus('');
            }}
          >
            <X className="h-4 w-4" />
            清除（{shown.length}/{visibleBase.length}）
          </button>
        )}
      </div>

      {/* 桌機：表格 */}
      <div className="mt-4 hidden overflow-hidden rounded-xl border border-slate-200 bg-white md:block print:block">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs text-slate-500">
            <tr>
              <th className="px-3 py-2">專案</th>
              <th className="px-3 py-2">負責人</th>
              <th className="px-3 py-2 text-right">進度</th>
              <th className="px-3 py-2">原定完工</th>
              <th className="px-3 py-2">預估完工</th>
              <th className="px-3 py-2">延遲天數</th>
              <th className="px-3 py-2">主要原因</th>
              <th className="px-3 py-2">上次檢討</th>
              <th className="px-3 py-2 print:hidden" />
            </tr>
          </thead>
          <tbody>
            {shown.map(({ ds, s }) => (
              <tr key={ds.project.id} className="border-t border-slate-100 align-top hover:bg-slate-50/60">
                <td className="px-3 py-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Link href={withDemo(`/project-review/${ds.project.id}`, mode)} className="font-semibold text-slate-900 hover:text-blue-700 hover:underline">
                      {ds.project.name}
                    </Link>
                    {ds.project.internalStatus === 'completed' && (
                      <span className="inline-flex items-center rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                        已結案
                      </span>
                    )}
                  </div>
                  {ds.project.caseNumber && <div className="text-[11px] text-slate-400">{ds.project.caseNumber}</div>}
                </td>
                <td className="px-3 py-2 text-slate-700">
                  {ds.project.responsiblePm || '—'}
                  <PmAccountWarning ds={ds} />
                </td>
                {s.hasSchedule ? (
                  <>
                    <td className="px-3 py-2 text-right font-semibold">{s.progress}%</td>
                    <td className="px-3 py-2">{fmtDate(s.baselineFinish)}</td>
                    <td className="px-3 py-2">{fmtDate(s.forecastFinish)}</td>
                    <td className="px-3 py-2">
                      <DelayBadge days={s.delayDays} />
                      <ChangeNote s={s} />
                    </td>
                    <td className="px-3 py-2 text-slate-700">
                      <MainReason s={s} />
                    </td>
                    <td className="px-3 py-2 text-slate-600">{fmtDate(s.lastReviewDate)}</td>
                  </>
                ) : (
                  <td colSpan={6} className="px-3 py-2 text-slate-400">尚未建立排程</td>
                )}
                <td className="whitespace-nowrap px-3 py-2 text-right print:hidden">
                  <Link href={withDemo(`/project-review/${ds.project.id}`, mode)} className="text-xs text-blue-700 hover:underline">
                    檢討頁
                  </Link>
                  {s.hasSchedule && (
                    <Link href={withDemo(`/project-review/${ds.project.id}/progress`, mode)} className="ml-3 text-xs text-blue-700 hover:underline">
                      實際進度
                    </Link>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* 手機：卡片 */}
      <div className="mt-4 space-y-2 md:hidden print:hidden">
        {shown.map(({ ds, s }) => (
          <Link
            key={ds.project.id}
            href={withDemo(`/project-review/${ds.project.id}`, mode)}
            className="block rounded-xl border border-slate-200 bg-white p-3 shadow-sm active:bg-slate-50"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <div className="truncate font-bold text-slate-900">{ds.project.name}</div>
                  {ds.project.internalStatus === 'completed' && (
                    <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600">
                      已結案
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-500">
                  負責人 {ds.project.responsiblePm || '—'}
                  <PmAccountWarning ds={ds} />
                </div>
              </div>
              {s.hasSchedule ? <DelayBadge days={s.delayDays} /> : <span className="text-xs text-slate-400">尚未匯入</span>}
            </div>
            {s.hasSchedule && (
              <>
                <div className="mt-1.5 grid grid-cols-3 gap-1 text-xs">
                  <div>
                    <div className="text-slate-400">進度</div>
                    <div className="font-semibold">{s.progress}%</div>
                  </div>
                  <div>
                    <div className="text-slate-400">原定完工</div>
                    <div>{fmtDate(s.baselineFinish)}</div>
                  </div>
                  <div>
                    <div className="text-slate-400">預估完工</div>
                    <div>{fmtDate(s.forecastFinish)}</div>
                  </div>
                </div>
                <div className="mt-1 text-xs text-slate-600">
                  <MainReason s={s} />
                  <ChangeNote s={s} />
                </div>
              </>
            )}
          </Link>
        ))}
      </div>
      {shown.length === 0 && <p className="py-10 text-center text-sm text-slate-500">沒有符合的專案</p>}
      {mode === 'live' && withSchedule.length === 0 && (
        <div className="mt-4 rounded-xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-600 print:hidden">
          <p className="font-semibold">目前還沒有任何專案匯入排程。</p>
          <p className="mt-1">
            負責人可在專案的「計畫排程」頁建立排程（可直接匯入 MS Project XML），鎖定為開案版本後就會出現在這裡。想先看看畫面效果：
            <Link href="/project-review?demo=1" className="ml-1 font-semibold text-blue-700 hover:underline">
              看展示假資料 →
            </Link>
          </p>
        </div>
      )}
    </div>
  );
}

type StatusFilter = '' | 'late' | 'ontime' | 'none';
const STATUS_OPTIONS: { value: StatusFilter; label: string }[] = [
  { value: '', label: '全部狀態' },
  { value: 'late', label: '延誤中' },
  { value: 'ontime', label: '準時／超前' },
  { value: 'none', label: '尚未建立排程' },
];
function statusOf(s: ProjectSummary): Exclude<StatusFilter, ''> {
  if (!s.hasSchedule) return 'none';
  return (s.delayDays ?? 0) > 0 ? 'late' : 'ontime';
}

function MainReason({ s }: { s: ProjectSummary }) {
  if (!s.mainReason) return <span className="text-slate-400">—</span>;
  return (
    <span>
      <span className="mr-1 rounded bg-slate-100 px-1 text-[11px] text-slate-600">{s.mainReason.category}</span>
      {s.mainReason.description}（{s.mainReason.days} D）
    </span>
  );
}

function ChangeNote({ s }: { s: ProjectSummary }) {
  return (
    <>
      {s.latePhase && (
        <div className="text-[11px] text-slate-500" title="延誤最多的階段">
          最慢：{s.latePhase.name} +{s.latePhase.delayDays}
        </div>
      )}
      <ForecastMoved s={s} />
    </>
  );
}

function ForecastMoved({ s }: { s: ProjectSummary }) {
  if (s.forecastMovedDays === null || s.forecastMovedDays === 0) return null;
  return (
    <div className={`text-[11px] font-semibold ${s.forecastMovedDays > 0 ? 'text-red-600' : 'text-emerald-600'}`}>
      比上次 {signed(s.forecastMovedDays)} 天
    </div>
  );
}

function PmAccountWarning({ ds }: { ds: ProjectScheduleDataset }) {
  if (ds.project.responsiblePmIsAccount !== false) return null;
  return (
    <div className="text-[11px] font-semibold text-amber-700 print:hidden" title="請到「專案待辦」編輯專案，把負責 PM 改選為系統帳號">
      ⚠ 不是系統帳號，請改選
    </div>
  );
}
