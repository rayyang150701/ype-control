'use client';

import { toDay, fromDay } from '@/lib/schedule-engine';
import { cn } from '@/lib/utils';

export interface GanttRow {
  id: number;
  wbs: string;
  name: string;
  level: number;
  start: string;
  finish: string;
  critical: boolean;
  summary: boolean;
  milestone: boolean;
  /** 修改前的結果（有修改時畫灰色細條） */
  before?: { start: string; finish: string } | null;
  state?: 'edited' | 'pushed' | null;
}

/** 簡單甘特圖：計算結果條、要徑紅色、修改前灰色細條、月份刻度 */
export function LabGantt({ rows }: { rows: GanttRow[] }) {
  if (rows.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  for (const r of rows) {
    for (const d of [r.start, r.finish, r.before?.start, r.before?.finish]) {
      if (!d) continue;
      const n = toDay(d);
      if (n < min) min = n;
      if (n > max) max = n;
    }
  }
  const span = Math.max(1, max - min + 1);
  const pos = (d: string) => ((toDay(d) - min) / span) * 100;
  const width = (s: string, f: string) => (Math.max(1, toDay(f) - toDay(s) + 1) / span) * 100;

  // 月份刻度
  const ticks: Array<{ left: number; label: string }> = [];
  const first = new Date(min * 86_400_000);
  // 從下個月 1 號開始，每月一格（Date.UTC 會自動處理跨年）
  for (let i = 1; i < 240; i++) {
    const day = Math.round(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + i, 1) / 86_400_000);
    if (day > max) break;
    const ym = fromDay(day).slice(0, 7);
    ticks.push({ left: ((day - min) / span) * 100, label: ticks.length === 0 || ym.endsWith('-01') ? ym : `${+ym.slice(5)}月` });
  }
  const tickEvery = Math.max(1, Math.ceil(ticks.length / 12));

  return (
    <div className="overflow-x-auto">
      <div className="min-w-[720px]">
        <div className="flex border-b border-slate-200 text-[10px] text-slate-500">
          <div className="w-56 shrink-0 px-2 py-1">任務</div>
          <div className="relative h-6 flex-1">
            {ticks.map((t, i) =>
              i % tickEvery === 0 ? (
                <span key={t.left} className="absolute top-1 -translate-x-1/2 whitespace-nowrap" style={{ left: `${t.left}%` }}>
                  {t.label}
                </span>
              ) : null,
            )}
          </div>
        </div>
        {rows.map((r) => (
          <div
            key={r.id}
            className={cn(
              'flex items-center border-b border-slate-100 text-xs',
              r.state === 'pushed' && 'bg-amber-50',
              r.state === 'edited' && 'bg-sky-50',
            )}
          >
            <div
              className={cn('w-56 shrink-0 truncate px-2 py-1', r.summary && 'font-semibold')}
              style={{ paddingLeft: `${8 + (r.level - 1) * 10}px` }}
              title={`${r.wbs} ${r.name}`}
            >
              <span className="mr-1 text-slate-400">{r.wbs}</span>
              {r.name}
            </div>
            <div className="relative h-7 flex-1">
              {ticks.map((t, i) =>
                i % tickEvery === 0 ? (
                  <span key={t.left} className="absolute inset-y-0 w-px bg-slate-100" style={{ left: `${t.left}%` }} />
                ) : null,
              )}
              {r.before && (
                <span
                  className="absolute top-[22px] h-[3px] rounded bg-slate-400"
                  style={{ left: `${pos(r.before.start)}%`, width: `${width(r.before.start, r.before.finish)}%` }}
                  title={`修改前 ${r.before.start} ～ ${r.before.finish}`}
                />
              )}
              {r.milestone ? (
                <span
                  className={cn(
                    'absolute top-[7px] h-3 w-3 -translate-x-1/2 rotate-45',
                    r.critical ? 'bg-red-600' : 'bg-slate-700',
                  )}
                  style={{ left: `${pos(r.finish) + width(r.finish, r.finish) / 2}%` }}
                  title={`里程碑 ${r.finish}`}
                />
              ) : (
                <span
                  className={cn(
                    'absolute top-[6px] rounded',
                    r.summary ? 'h-2.5' : 'h-3.5',
                    r.critical ? 'bg-red-500' : r.summary ? 'bg-slate-600' : 'bg-sky-500',
                  )}
                  style={{ left: `${pos(r.start)}%`, width: `${width(r.start, r.finish)}%` }}
                  title={`${r.start} ～ ${r.finish}${r.critical ? '（要徑）' : ''}`}
                />
              )}
            </div>
          </div>
        ))}
        <div className="flex flex-wrap gap-4 px-2 py-2 text-[11px] text-slate-500">
          <span className="flex items-center gap-1">
            <span className="inline-block h-2.5 w-5 rounded bg-sky-500" />一般任務
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2.5 w-5 rounded bg-red-500" />要徑
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-2 w-5 rounded bg-slate-600" />摘要
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-[3px] w-5 rounded bg-slate-400" />修改前
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-3 w-5 rounded bg-amber-100" />被推動
          </span>
          <span className="flex items-center gap-1">
            <span className="inline-block h-3 w-5 rounded bg-sky-100" />自己改過
          </span>
        </div>
      </div>
    </div>
  );
}
