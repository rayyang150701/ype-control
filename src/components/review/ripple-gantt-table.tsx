'use client';

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Filter, ListTree, RotateCcw } from 'lucide-react';
import { addDays, diffDays, fmtDate } from '@/lib/review/dates';
import { filterVisibleGanttRows, getCollapsibleUids, getCollapsibleUidsFromDepth, getDescendantCounts } from '@/lib/review/gantt-tree';
import { computeRippleRange, type RippleRow, type RippleSimResult } from '@/lib/review/ripple-sim';
import type { DateStr } from '@/lib/review/types';

interface Props {
  sim: RippleSimResult;
  today: DateStr;
  delayMap: Record<string, number>;
  onChangeDelay: (uid: string, days: number) => void;
  onResetAll: () => void;
}

const monthStart = (d: DateStr) => `${d.slice(0, 7)}-01`;
function nextMonth(d: DateStr): DateStr {
  const y = +d.slice(0, 4);
  const m = +d.slice(5, 7);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

const STRIPE_BG = {
  backgroundImage:
    'repeating-linear-gradient(-45deg, rgba(239,68,68,0.92), rgba(239,68,68,0.92) 4px, rgba(153,27,27,0.95) 4px, rgba(153,27,27,0.95) 8px)',
};

/**
 * Project Ripple 風格深色戰情室表格＋甘特圖：
 * 每列葉節點直接內嵌「延誤槓桿（Delay Slider）」，支援多任務同時拉動，
 * 右側甘特圖毫秒級即時連動，未受波及項目自動淡出。
 */
export function RippleGanttTable({ sim, today, delayMap, onChangeDelay, onResetAll }: Props) {
  const [collapsedUids, setCollapsedUids] = useState<Set<string>>(() => new Set());
  const [onlyAffected, setOnlyAffected] = useState(false);

  const treeRows = useMemo(() => sim.rows.map((r) => r.row), [sim.rows]);
  const collapsibleUids = useMemo(() => getCollapsibleUids(treeRows), [treeRows]);
  const level2CollapseUids = useMemo(() => getCollapsibleUidsFromDepth(treeRows, 2), [treeRows]);
  const descendantCounts = useMemo(() => getDescendantCounts(treeRows), [treeRows]);

  const visibleRows = useMemo(() => {
    const visibleTree = filterVisibleGanttRows(treeRows, collapsedUids);
    const visIds = new Set(visibleTree.map((r) => r.task.uid));
    return sim.rows.filter((r) => {
      if (!visIds.has(r.uid)) return false;
      if (onlyAffected && sim.hasActiveSimulation) {
        return r.impactStatus !== 'unaffected';
      }
      return true;
    });
  }, [sim.rows, sim.hasActiveSimulation, treeRows, collapsedUids, onlyAffected]);

  const range = useMemo(() => {
    const raw = computeRippleRange(sim.rows, today);
    if (!raw) return null;
    const start = monthStart(raw.start);
    const end = addDays(nextMonth(raw.end), -1);
    const total = diffDays(start, end) + 1;
    const months: DateStr[] = [];
    for (let m = start; m <= end; m = nextMonth(m)) months.push(m);
    return { start, end, total, months };
  }, [sim.rows, today]);

  if (!range) {
    return <div className="py-10 text-center text-sm text-slate-400">沒有日期資料可進行模擬</div>;
  }

  const pos = (d: DateStr) => Math.max(0, Math.min(100, (diffDays(range.start, d) / range.total) * 100));
  const span = (s: DateStr, f: DateStr) => {
    const left = pos(s);
    const right = pos(addDays(f, 1));
    return { left: `${left}%`, width: `${Math.max(right - left, 0.6)}%` };
  };
  const labelEvery = range.months.length > 30 ? 6 : range.months.length > 14 ? 3 : 1;
  const todayLeft = `${pos(today)}%`;
  const baseFinishLeft = sim.baseProjectFinish ? `${pos(addDays(sim.baseProjectFinish, 1))}%` : null;
  const simFinishLeft = sim.simProjectFinish && sim.projectShiftCalendarDays > 0 ? `${pos(addDays(sim.simProjectFinish, 1))}%` : null;

  const hasCollapsible = collapsibleUids.length > 0;
  const hasLevel2Collapse = level2CollapseUids.length > 0;
  const allExpanded = collapsibleUids.every((uid) => !collapsedUids.has(uid));
  const atLevel2Only =
    hasLevel2Collapse &&
    collapsedUids.size === level2CollapseUids.length &&
    level2CollapseUids.every((uid) => collapsedUids.has(uid));
  const allCollapsed = hasCollapsible && collapsibleUids.every((uid) => collapsedUids.has(uid));

  const toggleRow = (uid: string) => {
    setCollapsedUids((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/90 shadow-xl">
      {/* 工具列與圖例 */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-slate-800 px-3 py-2.5 text-xs text-slate-300">
        <span className="font-bold text-slate-100">延誤槓桿 × 響應式甘特圖</span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-4 rounded-sm bg-red-500" />
          波源／關鍵延誤
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-4 rounded-sm bg-amber-500" />
          緩衝吸收順延
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-4 rounded-sm bg-blue-500" />
          正常排程
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-4 rounded-sm border border-dashed border-slate-500" />
          原始位置
        </span>
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-3 w-0.5 bg-cyan-400" />
          今天 {fmtDate(today)}
        </span>

        <div className="ml-auto flex flex-wrap items-center gap-1.5">
          {sim.hasActiveSimulation && (
            <button
              type="button"
              onClick={() => setOnlyAffected((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition ${
                onlyAffected
                  ? 'border-red-500/60 bg-red-500/20 text-red-200'
                  : 'border-slate-700 bg-slate-800 text-slate-300 hover:bg-slate-700'
              }`}
            >
              <Filter className="h-3.5 w-3.5" />
              {onlyAffected ? '顯示全部' : '僅看受波及'}
            </button>
          )}
          {hasCollapsible && (
            <>
              <button
                type="button"
                onClick={() => setCollapsedUids(new Set())}
                disabled={allExpanded}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs font-medium text-slate-300 transition hover:bg-slate-700 disabled:opacity-40"
              >
                <ChevronsUpDown className="h-3.5 w-3.5" />
                全部展開
              </button>
              {hasLevel2Collapse && (
                <button
                  type="button"
                  onClick={() => setCollapsedUids(new Set(level2CollapseUids))}
                  disabled={atLevel2Only}
                  title="保留第 1、2 階（1.1、1.2、1.3…），收合更深子任務"
                  className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs font-medium text-slate-300 transition hover:bg-slate-700 disabled:opacity-40"
                >
                  <ListTree className="h-3.5 w-3.5" />
                  縮至第二階
                </button>
              )}
              <button
                type="button"
                onClick={() => setCollapsedUids(new Set(collapsibleUids))}
                disabled={allCollapsed}
                className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs font-medium text-slate-300 transition hover:bg-slate-700 disabled:opacity-40"
              >
                <ChevronsDownUp className="h-3.5 w-3.5" />
                全部縮起
              </button>
            </>
          )}
          {sim.hasActiveSimulation && (
            <button
              type="button"
              onClick={onResetAll}
              className="inline-flex items-center gap-1 rounded-md border border-slate-600 bg-slate-800 px-2 py-1 text-xs font-semibold text-amber-300 transition hover:bg-slate-700"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              重設槓桿
            </button>
          )}
        </div>
      </div>

      {/* 主表格＋甘特時間軸 */}
      <div className="overflow-x-auto">
        <div className="min-w-[1040px]">
          {/* 表頭 */}
          <div className="flex border-b border-slate-800 bg-slate-950/80 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
            <div className="sticky left-0 z-20 flex shrink-0 border-r border-slate-800 bg-slate-950">
              <div className="w-56 px-3 py-2">任務項目</div>
              <div className="w-14 px-1.5 py-2 text-right">工期</div>
              <div className="w-24 px-2 py-2">前置</div>
              <div className="w-44 border-l border-slate-800/80 bg-slate-900/70 px-2.5 py-2 text-center text-amber-300">
                延誤槓桿（工作天）
              </div>
            </div>
            <div className="relative h-8 flex-1">
              {range.months.map((m, i) => (
                <div key={m} className="absolute top-0 h-full border-l border-slate-800/80" style={{ left: `${pos(m)}%` }}>
                  {i % labelEvery === 0 && (
                    <span className="ml-1 whitespace-nowrap font-mono leading-8 text-slate-400">{m.slice(2, 7).replace('-', '/')}</span>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* 任務列 */}
          {visibleRows.map((rr: RippleRow) => {
            const isPhase = rr.depth === 1;
            const canCollapse = !rr.isLeaf;
            const isCollapsed = canCollapse && collapsedUids.has(rr.uid);
            const hiddenCount = isCollapsed ? (descendantCounts.get(rr.uid) ?? 0) : 0;
            const dimmed = sim.hasActiveSimulation && rr.impactStatus === 'unaffected';
            const delayVal = delayMap[rr.uid] ?? 0;

            const barColor = isPhase
              ? rr.impactStatus === 'critical_pushed'
                ? 'bg-red-500/80'
                : rr.impactStatus === 'float_absorbed'
                  ? 'bg-amber-500/80'
                  : 'bg-slate-500'
              : rr.impactStatus === 'source' || rr.impactStatus === 'critical_pushed'
                ? 'bg-red-500'
                : rr.impactStatus === 'float_absorbed'
                  ? 'bg-amber-500'
                  : rr.done
                    ? 'bg-emerald-500'
                    : 'bg-blue-500';

            const rowBg = isPhase
              ? 'bg-slate-900/95'
              : rr.impactStatus === 'source'
                ? 'bg-red-950/25'
                : rr.impactStatus === 'critical_pushed'
                  ? 'bg-red-950/15'
                  : 'bg-slate-950/40';

            return (
              <div
                key={rr.uid}
                className={`flex border-b border-slate-800/70 transition-opacity last:border-b-0 ${rowBg} ${
                  dimmed ? 'opacity-30 hover:opacity-80' : 'opacity-100'
                }`}
              >
                {/* 左側固定表格區 */}
                <div
                  className={`sticky left-0 z-10 flex shrink-0 items-center border-r border-slate-800 text-xs ${
                    isPhase ? 'bg-slate-900' : rr.impactStatus === 'source' ? 'bg-[#1c1017]' : 'bg-slate-950'
                  }`}
                >
                  {/* 任務名稱 */}
                  <div
                    className="flex w-56 items-center gap-1 py-1.5 pr-2"
                    style={{ paddingLeft: `${0.6 + (rr.depth - 1) * 0.75}rem` }}
                  >
                    {canCollapse ? (
                      <button
                        type="button"
                        onClick={() => toggleRow(rr.uid)}
                        aria-expanded={!isCollapsed}
                        className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-cyan-300"
                        title={`${rr.wbs} ${rr.name}`}
                      >
                        {isCollapsed ? (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        )}
                        <span className={`min-w-0 flex-1 truncate ${isPhase ? 'font-bold text-slate-100' : 'font-semibold text-slate-200'}`}>
                          {rr.wbs && <span className="mr-1 font-mono text-slate-500">{rr.wbs}</span>}
                          {rr.name}
                        </span>
                        {isCollapsed && hiddenCount > 0 && (
                          <span className="shrink-0 rounded bg-slate-800 px-1 font-mono text-[10px] text-slate-400">
                            +{hiddenCount}
                          </span>
                        )}
                      </button>
                    ) : (
                      <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate" title={`${rr.wbs} ${rr.name}`}>
                        {rr.simCritical && !rr.done && (
                          <span className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-red-500" title="要徑任務" />
                        )}
                        <span className={`min-w-0 flex-1 truncate ${rr.impactStatus === 'source' ? 'font-semibold text-red-200' : 'text-slate-200'}`}>
                          {rr.wbs && <span className="mr-1 font-mono text-slate-500">{rr.wbs}</span>}
                          {rr.name}
                        </span>
                      </span>
                    )}
                  </div>

                  {/* 工期 */}
                  <div className="w-14 px-1.5 text-right font-mono text-[11px] tabular-nums text-slate-400">
                    {rr.isLeaf ? (
                      <span>
                        {rr.baseDuration}d
                        {delayVal > 0 && <span className="ml-0.5 text-red-400">+{delayVal}</span>}
                      </span>
                    ) : (
                      <span className="text-slate-600">—</span>
                    )}
                  </div>

                  {/* 前置任務 */}
                  <div className="flex w-24 flex-wrap items-center gap-1 px-2">
                    {rr.predLabels.length > 0 ? (
                      rr.predLabels.slice(0, 2).map((p) => (
                        <span
                          key={`${p.uid}-${p.type}`}
                          className="rounded border border-slate-700 bg-slate-800/90 px-1 py-0.5 font-mono text-[10px] text-slate-300"
                          title={`前置：${p.wbs} ${p.name}（${p.type}${p.lagDays ? ` ${p.lagDays > 0 ? `+${p.lagDays}` : p.lagDays}d` : ''}）`}
                        >
                          {p.wbs || p.uid}
                        </span>
                      ))
                    ) : (
                      <span className="text-[10px] text-slate-600">—</span>
                    )}
                    {rr.predLabels.length > 2 && (
                      <span className="text-[10px] text-slate-500">+{rr.predLabels.length - 2}</span>
                    )}
                  </div>

                  {/* 延誤槓桿（Delay Slider） */}
                  <div className="flex w-44 items-center gap-2 border-l border-slate-800/80 bg-slate-900/50 px-2.5 py-1">
                    {rr.isLeaf ? (
                      <>
                        <input
                          type="range"
                          min={0}
                          max={30}
                          step={1}
                          value={delayVal}
                          onChange={(e) => onChangeDelay(rr.uid, Number(e.target.value))}
                          aria-label={`${rr.name} 模擬延誤工作天`}
                          className="h-1.5 w-24 cursor-pointer accent-red-500"
                        />
                        <span
                          className={`w-10 text-right font-mono text-[11px] font-bold tabular-nums ${
                            delayVal > 0 ? 'text-red-400' : 'text-slate-500'
                          }`}
                        >
                          {delayVal > 0 ? `+${delayVal}d` : '0'}
                        </span>
                      </>
                    ) : (
                      <div className="w-full text-center font-mono text-[10px] text-slate-500">
                        {rr.shiftCalendarDays > 0 ? (
                          <span className="font-bold text-red-400">順延 +{rr.shiftCalendarDays} 日曆天</span>
                        ) : (
                          '—'
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* 右側甘特時間軸 */}
                <div className="relative h-9 flex-1">
                  {/* 月份格線 */}
                  {range.months.map((m) => (
                    <div key={m} className="absolute top-0 h-full border-l border-slate-800/40" style={{ left: `${pos(m)}%` }} />
                  ))}

                  {/* 原始位置虛線框（當模擬造成位移時保留原位對照） */}
                  {rr.baseStart && rr.baseFinish && (rr.shiftCalendarDays > 0 || rr.simDelayWorkdays > 0) && (
                    <div
                      className={`absolute rounded-sm border border-dashed border-slate-500/80 bg-slate-800/30 ${
                        isPhase ? 'top-2.5 h-2.5' : 'top-2 h-4'
                      }`}
                      style={span(rr.baseStart, rr.baseFinish)}
                      title={`原排程：${fmtDate(rr.baseStart)} – ${fmtDate(rr.baseFinish)}`}
                    />
                  )}

                  {/* 模擬後甘特條 */}
                  {rr.simStart && rr.simFinish && (
                    <div
                      className={`absolute rounded-sm transition-all duration-150 ${barColor} ${
                        isPhase ? 'top-3 h-2' : 'top-2 h-4'
                      }`}
                      style={span(rr.simStart, rr.simFinish)}
                      title={`${rr.name}：${fmtDate(rr.simStart)} – ${fmtDate(rr.simFinish)}${
                        rr.shiftCalendarDays > 0 ? `（順延 +${rr.shiftCalendarDays} 日曆天）` : ''
                      }`}
                    />
                  )}

                  {/* 波源延誤斜紋延伸段（超過原完成日的部分） */}
                  {rr.impactStatus === 'source' &&
                    rr.baseFinish &&
                    rr.simFinish &&
                    rr.simFinish > rr.baseFinish && (
                      <div
                        className="absolute top-2 h-4 rounded-r-sm border border-red-400/70"
                        style={{
                          ...span(addDays(rr.baseFinish, 1), rr.simFinish),
                          ...STRIPE_BG,
                        }}
                        title={`模擬延誤延伸：+${rr.simDelayWorkdays} 工作日（+${rr.shiftCalendarDays} 日曆天）`}
                      />
                    )}

                  {/* 順延標籤 */}
                  {rr.isLeaf && rr.shiftCalendarDays > 0 && rr.simFinish && (
                    <span
                      className={`pointer-events-none absolute top-2 ml-1.5 whitespace-nowrap font-mono text-[10px] font-bold ${
                        rr.impactStatus === 'float_absorbed' ? 'text-amber-300' : 'text-red-300'
                      }`}
                      style={{ left: `${pos(addDays(rr.simFinish, 1))}%` }}
                    >
                      +{rr.shiftCalendarDays}天
                    </span>
                  )}

                  {/* 今天垂直線 */}
                  <div className="pointer-events-none absolute top-0 h-full w-px bg-cyan-400/70" style={{ left: todayLeft }} />
                  {/* 原定完工線 */}
                  {baseFinishLeft && (
                    <div
                      className="pointer-events-none absolute top-0 h-full border-l border-dashed border-emerald-400/60"
                      style={{ left: baseFinishLeft }}
                    />
                  )}
                  {/* 預測新完工線 */}
                  {simFinishLeft && (
                    <div
                      className="pointer-events-none absolute top-0 h-full w-0.5 bg-red-500/90"
                      style={{ left: simFinishLeft }}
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
