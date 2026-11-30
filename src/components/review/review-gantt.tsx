'use client';

import { useMemo, useState } from 'react';
import { compareRangeFor, type CompareBase, type TaskRow } from '@/lib/review/calc';
import { addDays, diffDays, fmtDate, maxDate, minDate } from '@/lib/review/dates';
import type { DateStr, ReviewRecord } from '@/lib/review/types';

interface Props {
  rows: TaskRow[];
  base: CompareBase;
  lastReview: ReviewRecord | null;
  today: DateStr;
}

const monthStart = (d: DateStr) => `${d.slice(0, 7)}-01`;
function nextMonth(d: DateStr): DateStr {
  const y = +d.slice(0, 4);
  const m = +d.slice(5, 7);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

/**
 * 甘特圖：灰色細條＝比較基準（開案版本或上次檢討），彩色條＝目前（實際／預估），
 * 紅色＝超過比較基準完成日的延誤段，紅線＝今天。
 */
export function ReviewGantt({ rows, base, lastReview, today }: Props) {
  const [showAll, setShowAll] = useState(false);
  const maxDepth = Math.max(1, ...rows.map((r) => r.depth));
  const visible = rows.filter((r) => showAll || r.depth <= 2);

  const items = useMemo(
    () => visible.map((r) => ({ r, cmp: compareRangeFor(r, base, lastReview) })),
    [visible, base, lastReview],
  );

  const range = useMemo(() => {
    const ds = items.flatMap(({ r, cmp }) => [r.current.start, r.current.finish, cmp?.start, cmp?.finish]);
    const lo = minDate(...ds, today);
    const hi = maxDate(...ds, today);
    if (!lo || !hi) return null;
    const start = monthStart(lo);
    const end = addDays(nextMonth(hi), -1);
    const total = diffDays(start, end) + 1;
    const months: DateStr[] = [];
    for (let m = start; m <= end; m = nextMonth(m)) months.push(m);
    return { start, end, total, months };
  }, [items, today]);

  if (!range) return <div className="py-8 text-center text-sm text-slate-500">沒有日期資料可畫甘特圖</div>;

  const pos = (d: DateStr) => (diffDays(range.start, d) / range.total) * 100;
  const span = (s: DateStr, f: DateStr) => ({ left: `${pos(s)}%`, width: `${Math.max(pos(addDays(f, 1)) - pos(s), 0.4)}%` });
  const labelEvery = range.months.length > 30 ? 6 : range.months.length > 14 ? 3 : 1;
  const todayLeft = `${pos(today)}%`;
  const baseLabel = base === 'baseline' ? '開案版本' : '上次檢討';

  return (
    <div className="review-print-color">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
        <span className="flex items-center gap-1.5"><span className="inline-block h-1 w-6 rounded bg-slate-400" />{baseLabel}</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-6 rounded-sm bg-blue-500" />目前（進行中／預估）</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-6 rounded-sm bg-emerald-500" />已完成</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-6 rounded-sm bg-red-500" />延誤段</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-3 w-0.5 bg-red-600" />今天 {fmtDate(today)}</span>
        {maxDepth > 2 && (
          <button type="button" onClick={() => setShowAll((v) => !v)} className="ml-auto text-blue-700 hover:underline print:hidden">
            {showAll ? '只看前兩層' : `顯示全部 ${maxDepth} 層`}
          </button>
        )}
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-200 print:overflow-visible">
        <div className="min-w-[760px] print:min-w-0">
          {/* 月份刻度 */}
          <div className="flex border-b border-slate-200 bg-slate-50 text-[11px] text-slate-500">
            <div className="sticky left-0 z-10 w-44 shrink-0 border-r border-slate-200 bg-slate-50 px-2 py-1 sm:w-56">任務</div>
            <div className="relative h-6 flex-1">
              {range.months.map((m, i) => (
                <div key={m} className="absolute top-0 h-full border-l border-slate-200" style={{ left: `${pos(m)}%` }}>
                  {i % labelEvery === 0 && <span className="ml-1 whitespace-nowrap leading-6">{m.slice(2, 7).replace('-', '/')}</span>}
                </div>
              ))}
            </div>
          </div>

          {items.map(({ r, cmp }) => {
            const cur = r.current;
            const isPhase = r.depth === 1;
            const barColor = isPhase ? 'bg-slate-700' : r.done ? 'bg-emerald-500' : 'bg-blue-500';
            const late = cmp?.finish && cur.finish && cur.finish > cmp.finish && cur.start;
            const lateStart = late ? maxDate(addDays(cmp!.finish!, 1), cur.start)! : null;
            const delay = cmp?.finish && cur.finish ? diffDays(cmp.finish, cur.finish) : null;
            return (
              <div key={r.task.id} className={`flex border-b border-slate-100 last:border-b-0 ${isPhase ? 'bg-slate-50/70' : ''}`}>
                <div
                  className="sticky left-0 z-10 flex w-44 shrink-0 items-center gap-1 border-r border-slate-200 px-2 py-1 text-xs sm:w-56 print:py-0"
                  style={{ paddingLeft: `${0.5 + (r.depth - 1) * 0.75}rem`, backgroundColor: isPhase ? '#f8fafc' : '#fff' }}
                >
                  <span className={`min-w-0 flex-1 truncate ${isPhase ? 'font-bold text-slate-800' : 'text-slate-700'}`} title={`${r.task.wbs} ${r.task.name}`}>
                    {r.task.wbs && <span className="mr-1 text-slate-400">{r.task.wbs}</span>}
                    {r.task.name}
                  </span>
                  {delay !== null && delay !== 0 && (
                    <span className={`shrink-0 text-[10px] font-bold ${delay > 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                      {delay > 0 ? `+${delay}` : delay}
                    </span>
                  )}
                </div>
                <div className="relative h-8 flex-1 print:h-6">
                  {cmp?.start && cmp.finish && (
                    <div className="absolute h-1 rounded bg-slate-400" style={{ ...span(cmp.start, cmp.finish), top: '70%' }} title={`${baseLabel}：${fmtDate(cmp.start)} – ${fmtDate(cmp.finish)}`} />
                  )}
                  {cur.start && cur.finish && (
                    <div
                      className={`absolute rounded-sm ${barColor} ${isPhase ? 'h-2' : 'h-3'}`}
                      style={{ ...span(cur.start, cur.finish), top: isPhase ? '25%' : '20%' }}
                      title={`目前：${fmtDate(cur.start)} – ${fmtDate(cur.finish)}`}
                    />
                  )}
                  {late && lateStart && lateStart <= cur.finish! && (
                    <div
                      className={`absolute rounded-sm bg-red-500 ${isPhase ? 'h-2' : 'h-3'}`}
                      style={{ ...span(lateStart, cur.finish!), top: isPhase ? '25%' : '20%' }}
                      title={`延誤段：${fmtDate(lateStart)} – ${fmtDate(cur.finish)}`}
                    />
                  )}
                  <div className="absolute top-0 h-full w-0.5 bg-red-600/80" style={{ left: todayLeft }} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
