'use client';

import { AlertTriangle, CheckCircle2, Flag, ShieldAlert } from 'lucide-react';
import { fmtDate } from '@/lib/review/dates';
import type { MitigationOp, RippleSimResult } from '@/lib/review/ripple-sim';

interface Props {
  projectName: string;
  sim: RippleSimResult;
  appliedMitigations: readonly MitigationOp[];
}

/**
 * 利害關係人檢視模式（高層簡報摘要）：
 * 隱藏技術滑桿與任務設定，聚焦紅黃綠狀態燈、各階段里程碑達標狀態、關鍵瓶頸與風險摘要。
 * （依需求先不做預算／商業金額，聚焦延誤天數與里程碑衝擊。）
 */
export function StakeholderView({ projectName, sim, appliedMitigations }: Props) {
  const statusLevel: 'red' | 'amber' | 'green' =
    sim.projectShiftCalendarDays > 0 ? 'red' : sim.affectedLeafCount > 0 ? 'amber' : 'green';

  const statusMeta = {
    red: {
      badge: '紅燈 · 上線延誤警示',
      badgeCls: 'border-red-500/50 bg-red-500/15 text-red-300',
      dotCls: 'bg-red-500',
      headline: `最終完工預計延後 +${sim.projectShiftCalendarDays} 日曆天`,
      desc: `模擬延誤已突破關鍵路徑，影響 ${sim.affectedLeafCount} 項交付任務，預測完工日由 ${fmtDate(sim.baseProjectFinish)} 推遲至 ${fmtDate(sim.simProjectFinish)}。`,
    },
    amber: {
      badge: '黃燈 · 緩衝消耗警戒',
      badgeCls: 'border-amber-500/50 bg-amber-500/15 text-amber-300',
      dotCls: 'bg-amber-400',
      headline: '目前延誤由緩衝吸收，總完工日維持不變',
      desc: `已有 ${sim.affectedLeafCount} 項任務受波及，雖尚未推遲最終完工日（${fmtDate(sim.simProjectFinish)}），但剩餘緩衝縮減，須密切追蹤。`,
    },
    green: {
      badge: '綠燈 · 排程如期推進',
      badgeCls: 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300',
      dotCls: 'bg-emerald-400',
      headline: `專案預計如期於 ${fmtDate(sim.simProjectFinish)} 完工`,
      desc: '目前模擬情境下無新增延誤衝擊，各階段里程碑皆按計畫推進。',
    },
  }[statusLevel];

  const sources = sim.rows.filter((r) => r.simDelayWorkdays > 0);

  return (
    <div className="space-y-4">
      {/* 頂部高層整體狀態卡 */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/95 p-5 shadow-xl">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold tracking-wide text-slate-400">專案整體狀態（高層簡報視角）</span>
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold ${statusMeta.badgeCls}`}>
            <span className={`h-2 w-2 rounded-full ${statusMeta.dotCls}`} />
            {statusMeta.badge}
          </span>
        </div>
        <h2 className="mt-2 text-2xl font-extrabold text-slate-100">{statusMeta.headline}</h2>
        <p className="mt-1.5 text-sm text-slate-300">{statusMeta.desc}</p>

        <div className="mt-4 grid grid-cols-2 gap-3 border-t border-slate-800 pt-4 text-xs sm:grid-cols-4">
          <div>
            <div className="text-slate-400">專案名稱</div>
            <div className="mt-0.5 font-bold text-slate-100">{projectName}</div>
          </div>
          <div>
            <div className="text-slate-400">原預估完工 → 模擬預測</div>
            <div className="mt-0.5 font-mono font-bold text-slate-100">
              {fmtDate(sim.baseProjectFinish)} →{' '}
              <span className={sim.projectShiftCalendarDays > 0 ? 'text-red-400' : 'text-emerald-400'}>
                {fmtDate(sim.simProjectFinish)}
              </span>
            </div>
          </div>
          <div>
            <div className="text-slate-400">受波及交付項目</div>
            <div className="mt-0.5 font-mono font-bold text-slate-100">
              {sim.affectedLeafCount} / {sim.totalLeafCount} 項
            </div>
          </div>
          <div>
            <div className="text-slate-400">已套用緩解方案</div>
            <div className="mt-0.5 font-mono font-bold text-emerald-300">{appliedMitigations.length} 項試算中</div>
          </div>
        </div>
      </div>

      {/* 下方雙欄：即將到來的里程碑 ＋ 目前風險與處置 */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* 左：階段里程碑 */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-4">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-sm font-bold text-slate-100">
              <Flag className="h-4 w-4 text-cyan-400" />
              各階段里程碑達標狀況
            </div>
            <span className="font-mono text-xs text-slate-400">{sim.milestones.length} 個階段檢核點</span>
          </div>
          <div className="divide-y divide-slate-800/80">
            {sim.milestones.map((m) => (
              <div key={m.uid} className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <div className="truncate text-sm font-semibold text-slate-100">
                    {m.wbs && <span className="mr-1.5 font-mono text-slate-500">{m.wbs}</span>}
                    {m.name}
                  </div>
                  <div className="text-xs text-slate-400">
                    共 {m.leafCount} 項交付{m.affectedLeafCount > 0 ? ` · ${m.affectedLeafCount} 項受波及` : ''}
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="font-mono text-xs font-bold text-slate-200">{fmtDate(m.simFinish)}</div>
                  <div
                    className={`mt-0.5 text-[11px] font-bold ${
                      m.status === 'delayed'
                        ? 'text-red-400'
                        : m.status === 'at_risk'
                          ? 'text-amber-300'
                          : 'text-emerald-400'
                    }`}
                  >
                    {m.status === 'delayed'
                      ? `延後 +${m.shiftCalendarDays} 日曆天`
                      : m.status === 'at_risk'
                        ? '緩衝消耗'
                        : '如期達成'}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 右：目前風險與關注項目 */}
        <div className="rounded-xl border border-slate-800 bg-slate-900/90 p-4">
          <div className="mb-3 flex items-center gap-1.5 text-sm font-bold text-slate-100">
            <ShieldAlert className="h-4 w-4 text-amber-400" />
            目前的風險與關注項目
          </div>
          <div className="space-y-2.5">
            {sim.projectShiftCalendarDays > 0 && (
              <div className="rounded-lg border border-red-500/40 bg-red-950/25 p-3">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-xs font-bold text-red-200">
                    <AlertTriangle className="h-3.5 w-3.5 text-red-400" />
                    最終完工日推遲 +{sim.projectShiftCalendarDays} 日曆天
                  </span>
                  <span className="rounded bg-red-500/20 px-1.5 py-0.5 text-[10px] font-bold text-red-300">高風險</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-slate-300">
                  起因於「{sources.map((s) => `${s.wbs} ${s.name} (+${s.simDelayWorkdays}工作日)`).join('、')}」，造成{' '}
                  {sim.downstreamAffectedCount} 項下游交付連鎖順延，需評估趕工或調整作業重疊。
                </p>
              </div>
            )}

            {sim.bottleneck && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-950/20 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-amber-200">
                    關鍵路徑瓶頸：{sim.bottleneck.wbs} {sim.bottleneck.name}
                  </span>
                  <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">重點監控</span>
                </div>
                <p className="mt-1 text-xs text-slate-300">
                  工期 {sim.bottleneck.duration} 工作日、剩餘浮時 {sim.bottleneck.totalFloat} 工作日；任何停滯皆會等比例推遲專案總完工日。
                </p>
              </div>
            )}

            {appliedMitigations.length > 0 && (
              <div className="rounded-lg border border-emerald-500/40 bg-emerald-950/20 p-3">
                <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-200">
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                  已套用之緩解處置試算（{appliedMitigations.length} 項）
                </div>
                <ul className="mt-1.5 space-y-1 text-xs text-slate-300">
                  {appliedMitigations.map((m) => (
                    <li key={m.id}>• {m.title}（追回約 {m.recoverableDays} 日曆天）</li>
                  ))}
                </ul>
              </div>
            )}

            {sim.projectShiftCalendarDays === 0 && appliedMitigations.length === 0 && (
              <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/15 p-3 text-xs text-emerald-200">
                目前無重大完工推遲風險，建議持續追蹤要徑任務如期啟動。
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
