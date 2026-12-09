'use client';

import { ArrowDown, CheckCircle2, Flame, Sparkles, Zap } from 'lucide-react';
import { fmtDate } from '@/lib/review/dates';
import type { MitigationOp, RippleSimResult } from '@/lib/review/ripple-sim';

interface Props {
  sim: RippleSimResult;
  appliedMitigations: readonly MitigationOp[];
  onToggleMitigation: (op: MitigationOp) => void;
}

/**
 * 多米諾骨牌因果鏈（Domino Impact Chain）＋ 智慧緩解建議（純演算法規則，免外網 AI）。
 */
export function DominoChainPanel({ sim, appliedMitigations, onToggleMitigation }: Props) {
  const appliedIds = new Set(appliedMitigations.map((m) => m.id));
  const allMitigations = [
    ...appliedMitigations,
    ...sim.suggestions.filter((s) => !appliedIds.has(s.id)),
  ];

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      {/* 左側 2 欄：多米諾骨牌因果鏈 */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-4 lg:col-span-2">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-100">多米諾骨牌因果鏈（Domino Impact Chain）</h3>
            <p className="text-xs text-slate-400">依相依波次展開，一眼看清哪個任務擋住誰、最終推遲多久</p>
          </div>
          {sim.waves.length > 0 && (
            <span className="rounded-full border border-red-500/40 bg-red-500/15 px-2.5 py-0.5 font-mono text-xs font-semibold text-red-300">
              共 {sim.waves.length} 波傳導
            </span>
          )}
        </div>

        {!sim.hasActiveSimulation ? (
          <div className="rounded-lg border border-dashed border-slate-700 bg-slate-950/60 p-8 text-center text-sm text-slate-400">
            請先切回「甘特槓桿表」拉動任一任務的延誤槓桿，系統將自動展開多米諾連鎖衝擊波次。
          </div>
        ) : sim.waves.length === 0 ? (
          <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-6 text-center text-sm text-slate-400">
            目前沒有產生下游連鎖推移。
          </div>
        ) : (
          <div className="space-y-3">
            {sim.waves.map((w, idx) => (
              <div key={w.wave}>
                <div className="mb-1.5 text-[11px] font-semibold tracking-wide text-slate-400">
                  {w.wave === 0 ? '波源任務（初始延誤點）' : `第 ${w.wave} 波連鎖反應（下游受阻）`}
                </div>
                <div className="space-y-2">
                  {w.nodes.map((n) => (
                    <div
                      key={n.uid}
                      className={`rounded-lg border p-3 ${
                        w.wave === 0 || n.simCritical
                          ? 'border-red-500/40 bg-red-950/25'
                          : 'border-amber-500/40 bg-amber-950/20'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-bold text-slate-100">
                            {n.wbs && <span className="mr-1.5 font-mono text-red-400">{n.wbs}</span>}
                            {n.name}
                          </div>
                          <div className="mt-0.5 text-xs text-slate-400">
                            {n.owner && <span className="mr-2">{n.owner}</span>}
                            完成日：
                            <span className="font-mono text-slate-300">{fmtDate(n.baseFinish)}</span>
                            <span className="mx-1 text-slate-500">→</span>
                            <span className="font-mono font-bold text-red-300">{fmtDate(n.simFinish)}</span>
                            {n.causedBy.length > 0 && (
                              <span className="ml-2 text-amber-300">
                                · 受 {n.causedBy.map((c) => c.wbs || c.name).join('、')} 推擠
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="text-right">
                          <div className={`font-mono text-xs font-bold ${w.wave === 0 || n.simCritical ? 'text-red-400' : 'text-amber-300'}`}>
                            {w.wave === 0 ? `延誤 +${n.simDelayWorkdays} 工作日` : `順延 +${n.shiftCalendarDays} 日曆天`}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {n.simCritical ? '關鍵瓶頸' : '緩衝吸收'}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                {idx < sim.waves.length - 1 && (
                  <div className="my-1.5 flex items-center gap-1.5 pl-3 text-[11px] text-red-400/80">
                    <ArrowDown className="h-3.5 w-3.5" />
                    觸發後續相依任務推遲
                  </div>
                )}
              </div>
            ))}

            {/* 最終完工日衝擊結尾卡 */}
            <div className="mt-3 rounded-lg border border-slate-700 bg-slate-950 p-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-bold text-slate-100">
                  <Flame className={`h-4 w-4 ${sim.projectShiftCalendarDays > 0 ? 'text-red-400' : 'text-emerald-400'}`} />
                  最終專案完工日衝擊
                </div>
                <span
                  className={`font-mono text-sm font-extrabold ${
                    sim.projectShiftCalendarDays > 0 ? 'text-red-400' : 'text-emerald-400'
                  }`}
                >
                  {sim.projectShiftCalendarDays > 0
                    ? `延後 +${sim.projectShiftCalendarDays} 日曆天`
                    : '緩衝吸收，如期完工'}
                </span>
              </div>
              <div className="mt-1 text-xs text-slate-400">
                原預估完工 <span className="font-mono text-slate-200">{fmtDate(sim.baseProjectFinish)}</span> → 模擬預測{' '}
                <span className="font-mono font-bold text-slate-100">{fmtDate(sim.simProjectFinish)}</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 右側 1 欄：智慧緩解建議 */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-4">
        <div className="mb-3 flex items-center gap-1.5">
          <Sparkles className="h-4 w-4 text-amber-400" />
          <h3 className="text-sm font-bold text-slate-100">智慧緩解建議</h3>
        </div>
        <p className="mb-3 text-xs text-slate-400">
          依即時要徑演算法自動產生趕工／平行跟進方案，點選即可一鍵試算追回天數（純本機計算，不影響正式資料）。
        </p>

        {allMitigations.length === 0 ? (
          <div className="rounded-lg border border-dashed border-slate-700 bg-slate-950/60 p-6 text-center text-xs text-slate-400">
            {sim.projectShiftCalendarDays > 0
              ? '目前要徑任務工期較短，暫無自動可壓縮建議。'
              : '目前專案未突破完工緩衝，無需啟動趕工緩解方案。'}
          </div>
        ) : (
          <div className="space-y-3">
            {allMitigations.map((op) => {
              const active = appliedIds.has(op.id);
              return (
                <div
                  key={op.id}
                  className={`rounded-lg border p-3 transition ${
                    active ? 'border-emerald-500/60 bg-emerald-950/25' : 'border-slate-700/80 bg-slate-950/70'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-xs font-bold leading-snug text-slate-100">{op.title}</div>
                    <span className="shrink-0 rounded bg-emerald-500/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-300">
                      可追回 {op.recoverableDays} 天
                    </span>
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-slate-400">{op.detail}</p>
                  <button
                    type="button"
                    onClick={() => onToggleMitigation(op)}
                    className={`mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold transition ${
                      active
                        ? 'border border-emerald-500/60 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30'
                        : 'bg-blue-600 text-white hover:bg-blue-500'
                    }`}
                  >
                    {active ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        已套用試算（點擊取消）
                      </>
                    ) : (
                      <>
                        <Zap className="h-3.5 w-3.5" />
                        套用此方案試算
                      </>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
