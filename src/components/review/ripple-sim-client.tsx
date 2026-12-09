'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Activity, AlertTriangle, GitBranch, Layers, Presentation, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { fmtDate } from '@/lib/review/dates';
import { datasetFromVersion, runRippleSimulation, type MitigationOp } from '@/lib/review/ripple-sim';
import type { DateStr, ProjectScheduleDataset, ReviewDataMode } from '@/lib/review/types';
import { summarizeVersionHistory } from '@/lib/review/version-diff';
import { DominoChainPanel } from './domino-chain-panel';
import { ProjectTabs } from './project-tabs';
import { RippleGanttTable } from './ripple-gantt-table';
import { BackLink, ModeBanner, ReviewViewGate, withDemo } from './shared';
import { StakeholderView } from './stakeholder-view';
import { VersionHistoryPanel } from './version-history-panel';
import { useReviewDataset } from './use-review-dataset';

interface Props {
  initial: ProjectScheduleDataset;
  mode: ReviewDataMode;
  notice?: string;
  today: DateStr;
}

type ViewMode = 'pm' | 'stakeholder';
type PmSubView = 'gantt' | 'domino';

export function RippleSimClient(props: Props) {
  return (
    <ReviewViewGate mode={props.mode}>
      <RippleSimInner {...props} />
    </ReviewViewGate>
  );
}

function RippleSimInner({ initial, mode, notice, today }: Props) {
  const { ds } = useReviewDataset(initial, mode);
  const [viewMode, setViewMode] = useState<ViewMode>('pm');
  const [pmSubView, setPmSubView] = useState<PmSubView>('gantt');
  const [simSourceId, setSimSourceId] = useState<string>('current');
  const [delayMap, setDelayMap] = useState<Record<string, number>>({});
  const [appliedMitigations, setAppliedMitigations] = useState<MitigationOp[]>([]);

  const pid = ds.project.id;
  const allVersions = useMemo(
    () => ds.versions ?? (ds.baseline ? [ds.baseline] : []),
    [ds.versions, ds.baseline],
  );
  const versionEntries = useMemo(() => summarizeVersionHistory(allVersions), [allVersions]);

  const activeEntry = useMemo(
    () => (simSourceId === 'current' ? null : versionEntries.find((e) => e.version.id === simSourceId) ?? null),
    [simSourceId, versionEntries],
  );

  const effectiveDs = useMemo(
    () => (activeEntry ? datasetFromVersion(ds, activeEntry.version) : ds),
    [ds, activeEntry],
  );

  const sim = useMemo(
    () => runRippleSimulation(effectiveDs, today, delayMap, appliedMitigations, { planOnly: !!activeEntry }),
    [effectiveDs, today, delayMap, appliedMitigations, activeEntry],
  );

  const handleSelectSource = (nextId: string) => {
    setSimSourceId(nextId);
    setDelayMap({});
    setAppliedMitigations([]);
  };

  const sourceLabel = activeEntry
    ? `${activeEntry.label}（${fmtDate(activeEntry.version.createdAt.slice(0, 10))}${activeEntry.version.reason ? ` · ${activeEntry.version.reason}` : ''}）`
    : '目前實際進度（最新排程＋已填實際／預計日期）';

  const handleChangeDelay = (uid: string, days: number) => {
    setDelayMap((prev) => {
      const next = { ...prev };
      if (days <= 0) delete next[uid];
      else next[uid] = days;
      return next;
    });
  };

  const handleResetAll = () => {
    setDelayMap({});
    setAppliedMitigations([]);
  };

  const handleToggleMitigation = (op: MitigationOp) => {
    setAppliedMitigations((prev) =>
      prev.some((m) => m.id === op.id) ? prev.filter((m) => m.id !== op.id) : [...prev, op],
    );
  };

  return (
    <div className="mx-auto max-w-[1800px]">
      <ModeBanner mode={mode} notice={notice} />
      <BackLink href={withDemo('/project-review', mode)} label="多專案總表" />

      {/* 頁首標題＋分頁列 */}
      <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs text-slate-500">延誤槓桿衝擊模擬（純沙盒推演，不會寫入資料庫）· 檢討日 {fmtDate(today)}</p>
          <h1 className="text-xl font-extrabold text-slate-900 sm:text-2xl">
            {ds.project.caseNumber && <span className="mr-2 text-slate-400">{ds.project.caseNumber}</span>}
            {ds.project.name}
          </h1>
        </div>
      </div>
      <ProjectTabs projectId={pid} active="simulate" mode={mode} />
      <VersionHistoryPanel versions={allVersions} />

      {/* 深色戰情室容器 */}
      <div className="mt-3 rounded-2xl border border-slate-800 bg-slate-950 p-4 text-slate-100 shadow-2xl sm:p-5">
        {/* 戰情室頂部控制列 */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3.5">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-red-500/15 text-red-400">
              <Activity className="h-4 w-4" />
            </div>
            <div>
              <div className="text-sm font-extrabold tracking-tight text-white">DelayImpact × Project Ripple 戰情室</div>
              <div className="text-[11px] text-slate-400">
                目前模擬依據：<span className="font-semibold text-cyan-300">{sourceLabel}</span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* 模擬基準來源切換（目前實際進度 / 開案版本 / 另存新版本） */}
            {versionEntries.length > 0 && (
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1 text-xs text-slate-300">
                <span className="shrink-0 text-slate-400">模擬基準：</span>
                <select
                  value={simSourceId}
                  onChange={(e) => handleSelectSource(e.target.value)}
                  className="max-w-[240px] bg-slate-900 font-semibold text-cyan-300 focus:outline-none"
                  aria-label="選擇衝擊模擬基準版本"
                >
                  <option value="current">目前實際進度（最新排程）</option>
                  {versionEntries.map((e) => (
                    <option key={e.version.id} value={e.version.id}>
                      {e.label}（{fmtDate(e.version.createdAt.slice(0, 10))}
                      {e.version.reason ? ` - ${e.version.reason.slice(0, 16)}` : ''}）
                    </option>
                  ))}
                </select>
              </label>
            )}
            {/* PM 視圖切換（甘特槓桿表 / 骨牌因果鏈） */}
            {viewMode === 'pm' && sim.hasSchedule && (
              <div className="inline-flex rounded-lg border border-slate-700 bg-slate-900 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setPmSubView('gantt')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-semibold transition ${
                    pmSubView === 'gantt' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  甘特槓桿表
                </button>
                <button
                  type="button"
                  onClick={() => setPmSubView('domino')}
                  className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-semibold transition ${
                    pmSubView === 'domino' ? 'bg-slate-700 text-white' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <GitBranch className="h-3.5 w-3.5" />
                  骨牌衝擊鏈
                  {sim.waves.length > 0 && (
                    <span className="rounded bg-red-500/25 px-1 font-mono text-[10px] text-red-300">{sim.waves.length}</span>
                  )}
                </button>
              </div>
            )}

            {/* 重設按鈕 */}
            {sim.hasActiveSimulation && (
              <button
                type="button"
                onClick={handleResetAll}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-amber-300 transition hover:bg-slate-800"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                重設所有模擬
              </button>
            )}

            {/* 雙模式切換：PM 檢視 ↔ 利害關係人檢視 */}
            <div className="inline-flex rounded-lg border border-slate-700 bg-slate-900 p-0.5 text-xs" role="group" aria-label="檢視模式">
              <button
                type="button"
                onClick={() => setViewMode('pm')}
                className={`inline-flex items-center gap-1 rounded-md px-3 py-1 font-bold transition ${
                  viewMode === 'pm' ? 'bg-white text-slate-950' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                PM 檢視模式
              </button>
              <button
                type="button"
                onClick={() => setViewMode('stakeholder')}
                className={`inline-flex items-center gap-1 rounded-md px-3 py-1 font-bold transition ${
                  viewMode === 'stakeholder' ? 'bg-white text-slate-950' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                <Presentation className="h-3.5 w-3.5" />
                利害關係人檢視
              </button>
            </div>
          </div>
        </div>

        {!sim.hasSchedule ? (
          <div className="mt-6 rounded-xl border border-dashed border-slate-700 p-10 text-center text-slate-400">
            <p className="font-semibold text-slate-200">這個專案還沒有排程資料</p>
            <p className="mt-1 text-sm">
              請先到
              <Link href={withDemo(`/project-review/${pid}/plan`, mode)} className="mx-1 font-semibold text-cyan-400 hover:underline">
                計畫排程
              </Link>
              建立排程後，即可使用延誤槓桿進行衝擊模擬。
            </p>
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            {/* 無相依／引擎警示 */}
            {!sim.hasLinks && (
              <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                <span>
                  這份排程尚未建立任務前置相依（links），拉動延誤槓桿僅會呈現單項任務延長，無法推算下游骨牌連鎖效應；建議先到「計畫排程」補齊相依關係。
                </span>
              </div>
            )}
            {sim.engineError && (
              <div className="flex items-start gap-2 rounded-lg border border-red-500/40 bg-red-950/30 px-3 py-2 text-xs text-red-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-400" />
                <span>排程引擎計算異常（{sim.engineError}），請確認任務相依沒有循環。</span>
              </div>
            )}

            {/* PM 檢視模式的頂部衝擊摘要列（僅聚焦延誤天數，不含預算金額） */}
            {viewMode === 'pm' && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div
                  className={`rounded-xl border p-3.5 ${
                    sim.projectShiftCalendarDays > 0
                      ? 'border-red-500/50 bg-red-950/25'
                      : sim.affectedLeafCount > 0
                        ? 'border-amber-500/40 bg-amber-950/20'
                        : 'border-slate-800 bg-slate-900/90'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-semibold text-slate-400">
                    <span>最終完工日衝擊評估</span>
                    {sim.projectShiftCalendarDays > 0 && (
                      <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] font-bold text-red-300">關鍵路徑受阻</span>
                    )}
                  </div>
                  <div
                    className={`mt-1 font-mono text-2xl font-extrabold tabular-nums ${
                      sim.projectShiftCalendarDays > 0
                        ? 'text-red-400'
                        : sim.affectedLeafCount > 0
                          ? 'text-amber-300'
                          : 'text-emerald-400'
                    }`}
                  >
                    {sim.projectShiftCalendarDays > 0 ? `延後 +${sim.projectShiftCalendarDays} 日曆天` : '準時（+0 天）'}
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-slate-400">
                    原預估 {fmtDate(sim.baseProjectFinish)} → 預測{' '}
                    <span className="font-bold text-slate-200">{fmtDate(sim.simProjectFinish)}</span>
                    {sim.projectShiftWorkdays > 0 && <span className="ml-1 text-slate-500">（約 +{sim.projectShiftWorkdays} 工作日）</span>}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-3.5">
                  <div className="text-[11px] font-semibold text-slate-400">受波及任務</div>
                  <div className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-white">
                    {sim.affectedLeafCount}
                    <span className="ml-1 text-sm font-normal text-slate-500">/ {sim.totalLeafCount}</span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400">
                    {sim.downstreamAffectedCount > 0 ? `含 ${sim.downstreamAffectedCount} 項下游骨牌順延` : '尚未觸發下游連鎖'}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-3.5">
                  <div className="text-[11px] font-semibold text-slate-400">核心瓶頸任務</div>
                  <div className="mt-1 truncate text-base font-bold text-slate-100" title={sim.bottleneck ? `${sim.bottleneck.wbs} ${sim.bottleneck.name}` : ''}>
                    {sim.bottleneck ? `${sim.bottleneck.wbs} ${sim.bottleneck.name}` : '—'}
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-slate-400">
                    {sim.bottleneck ? `工期 ${sim.bottleneck.duration}d · 浮時 ${sim.bottleneck.totalFloat}d` : '無未完成要徑任務'}
                  </div>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-3.5">
                  <div className="text-[11px] font-semibold text-slate-400">模擬槓桿與緩解</div>
                  <div className="mt-1 font-mono text-2xl font-extrabold tabular-nums text-amber-300">
                    +{sim.totalSimulatedWorkdays}
                    <span className="ml-1 text-xs font-normal text-slate-400">工作日</span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-400">
                    {appliedMitigations.length > 0
                      ? `已套用 ${appliedMitigations.length} 項緩解試算`
                      : sim.suggestions.length > 0
                        ? `有 ${sim.suggestions.length} 項智慧緩解建議（見骨牌鏈）`
                        : '拉動下方滑桿開始推演'}
                  </div>
                </div>
              </div>
            )}

            {/* 主內容區 */}
            {viewMode === 'stakeholder' ? (
              <StakeholderView projectName={ds.project.name} sim={sim} appliedMitigations={appliedMitigations} />
            ) : pmSubView === 'gantt' ? (
              <RippleGanttTable
                sim={sim}
                today={today}
                delayMap={delayMap}
                onChangeDelay={handleChangeDelay}
                onResetAll={handleResetAll}
              />
            ) : (
              <DominoChainPanel
                sim={sim}
                appliedMitigations={appliedMitigations}
                onToggleMitigation={handleToggleMitigation}
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
