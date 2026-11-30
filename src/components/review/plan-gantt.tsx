'use client';

import { useMemo } from 'react';
import { addDays, diffDays, fmtDate } from '@/lib/review/dates';
import type { PlanRowResult } from '@/lib/review/plan-engine';
import type { DateStr } from '@/lib/review/types';

const monthStart = (d: DateStr) => `${d.slice(0, 7)}-01`;
function nextMonth(d: DateStr): DateStr {
  const y = +d.slice(0, 4);
  const m = +d.slice(5, 7);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

interface Props {
  rows: (PlanRowResult & { name: string; level: number })[];
  today: DateStr;
  /** 有問題的列（循環相依等） */
  badRows?: number[];
}

/** 計畫排程的甘特圖：紅色＝要徑、藍色＝有浮時、深灰＝摘要、菱形＝里程碑、綠色＝已完成 */
export function PlanGantt({ rows, today, badRows = [] }: Props) {
  const range = useMemo(() => {
    if (!rows.length) return null;
    const lo = rows.reduce((m, r) => (r.start < m ? r.start : m), rows[0].start);
    const hi = rows.reduce((m, r) => (r.finish > m ? r.finish : m), rows[0].finish);
    const start = monthStart(lo);
    const end = addDays(nextMonth(hi), -1);
    const total = diffDays(start, end) + 1;
    const months: DateStr[] = [];
    for (let m = start; m <= end; m = nextMonth(m)) months.push(m);
    return { start, end, total, months };
  }, [rows]);

  if (!range) return <div className="py-8 text-center text-sm text-slate-500">還沒有任務</div>;

  const pos = (d: DateStr) => (diffDays(range.start, d) / range.total) * 100;
  const labelEvery = range.months.length > 30 ? 6 : range.months.length > 14 ? 3 : 1;
  const showToday = today >= range.start && today <= range.end;

  return (
    <div className="review-print-color">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
        <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-6 rounded-sm bg-red-500" />要徑</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-6 rounded-sm bg-blue-500" />有浮時</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-6 rounded-sm bg-emerald-500" />已完成</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-1.5 w-6 rounded-sm bg-slate-700" />摘要</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-2.5 rotate-45 bg-slate-800" />里程碑</span>
        {showToday && <span className="flex items-center gap-1.5"><span className="inline-block h-3 w-0.5 bg-amber-500" />今天 {fmtDate(today)}</span>}
      </div>
      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <div className="min-w-[760px]">
          <div className="flex border-b border-slate-200 bg-slate-50 text-[11px] text-slate-500">
            <div className="sticky left-0 z-10 w-44 shrink-0 border-r border-slate-200 bg-slate-50 px-2 py-1 sm:w-60">任務</div>
            <div className="relative h-6 flex-1">
              {range.months.map((m, i) => (
                <div key={m} className="absolute top-0 h-full border-l border-slate-200" style={{ left: `${pos(m)}%` }}>
                  {i % labelEvery === 0 && <span className="ml-1 whitespace-nowrap leading-6">{m.slice(2, 7).replace('-', '/')}</span>}
                </div>
              ))}
            </div>
          </div>
          {rows.map((r) => {
            const bad = badRows.includes(r.row);
            const done = !!r.actualFinish;
            const left = pos(r.start);
            const width = Math.max(pos(addDays(r.finish, 1)) - left, 0.4);
            const color = done ? 'bg-emerald-500' : r.critical ? 'bg-red-500' : 'bg-blue-500';
            return (
              <div key={r.uid} className={`flex border-b border-slate-100 text-xs last:border-b-0 ${bad ? 'bg-red-50' : ''}`}>
                <div
                  className="sticky left-0 z-10 w-44 shrink-0 truncate border-r border-slate-200 bg-white px-2 py-1 sm:w-60"
                  style={{ paddingLeft: `${0.5 + (r.level - 1) * 0.9}rem` }}
                  title={`${r.row}. ${r.name}`}
                >
                  <span className="mr-1 text-slate-400">{r.row}</span>
                  <span className={r.summary ? 'font-bold text-slate-800' : 'text-slate-700'}>{r.name || '（未命名）'}</span>
                </div>
                <div className="relative h-6 flex-1">
                  {range.months.map((m) => (
                    <div key={m} className="absolute top-0 h-full border-l border-slate-100" style={{ left: `${pos(m)}%` }} />
                  ))}
                  {showToday && <div className="absolute top-0 h-full w-px bg-amber-500" style={{ left: `${pos(today)}%` }} />}
                  {r.milestone ? (
                    <div
                      className={`absolute top-1.5 h-3 w-3 -translate-x-1/2 rotate-45 ${r.critical && !done ? 'bg-red-600' : done ? 'bg-emerald-600' : 'bg-slate-800'}`}
                      style={{ left: `${(pos(r.finish) + pos(addDays(r.finish, 1))) / 2}%` }}
                      title={`${r.name}：${fmtDate(r.finish)}`}
                    />
                  ) : r.summary ? (
                    <div
                      className={`absolute top-2 h-1.5 rounded-sm ${r.critical ? 'bg-red-800' : 'bg-slate-700'}`}
                      style={{ left: `${left}%`, width: `${width}%` }}
                      title={`${r.name}：${fmtDate(r.start)}～${fmtDate(r.finish)}`}
                    />
                  ) : (
                    <div
                      className={`absolute top-1 h-4 rounded-sm ${color}`}
                      style={{ left: `${left}%`, width: `${width}%` }}
                      title={`${r.name}：${fmtDate(r.start)}～${fmtDate(r.finish)}（${r.duration} 工作日${r.critical ? '，要徑' : `，浮時 ${r.totalFloat} 天`}）`}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
