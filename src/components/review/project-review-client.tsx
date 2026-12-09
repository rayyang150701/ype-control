'use client';

import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { ClipboardEdit, FileDown, Save, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  convertCorrectiveActionToActionItemAction,
  deleteCorrectiveActionAction,
  deleteDelayReasonAction,
  saveDelayReasonAction,
  importScheduleAction,
  saveCorrectiveActionAction,
  saveReviewSnapshotAction,
} from '@/lib/review/actions';
import { buildReviewSnapshot, computeProjectReview, currentLinks, signed, type CompareBase } from '@/lib/review/calc';
import { fmtDate } from '@/lib/review/dates';
import { demoConvertCa, demoDeleteCa, demoDeleteFa, demoImport, demoSaveCa, demoSaveFa, demoSaveReview } from '@/lib/review/demo-mutations';
import type { DateStr, ProjectScheduleDataset, ReviewDataMode } from '@/lib/review/types';
import { MeetingHistory, ReviewPreparation } from './review-preparation';
import {MeetingAgenda} from './meeting-agenda';
import {agendaSources} from '@/lib/review/preparation';
import type { MeetingDecision, MeetingInput } from '@/lib/review/preparation';
import { PhaseCard } from './phase-card';
import { ProjectTabs } from './project-tabs';
import { SaveReviewDialog } from './review-dialogs';
import { AiReviewButton } from './ai-review-dialog';
import { TrackerEventsPanel } from './tracker-events-panel';
import { useAdmin } from '@/components/admin-context';
import { ReviewGantt } from './review-gantt';
import { BackLink, DelayBadge, ModeBanner, ReviewPrintStyles, ReviewViewGate, withDemo } from './shared';
import { VersionHistoryPanel } from './version-history-panel';
import { useReviewDataset } from './use-review-dataset';

interface Props {
  initial: ProjectScheduleDataset;
  mode: ReviewDataMode;
  notice?: string;
  today: DateStr;
}

function Stat({ label, children, sub }: { label: string; children: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-3 py-2 print:px-2 print:py-1">
      <div className="text-[11px] font-semibold text-slate-500 print:text-[10px] print:leading-tight">{label}</div>
      <div className="text-lg font-bold text-slate-900 print:text-sm print:leading-tight">{children}</div>
      {sub && <div className="text-[11px] text-slate-500 print:text-[9px] print:leading-tight">{sub}</div>}
    </div>
  );
}

export function ProjectReviewClient(props: Props) {
  return (
    <ReviewViewGate mode={props.mode}>
      <ProjectReviewInner {...props} />
    </ReviewViewGate>
  );
}

function ProjectReviewInner({ initial, mode, notice, today }: Props) {
  const { ds, busy, canEdit, run } = useReviewDataset(initial, mode);
  const [base, setBase] = useState<CompareBase>('baseline');
  const [saveOpen, setSaveOpen] = useState(false);
  const view = useMemo(() => computeProjectReview(ds, today), [ds, today]);
  const { role } = useAdmin();
  const { summary, phases, rows, lastReview } = view;
  const pid = ds.project.id;
  const [showPrep,setShowPrep] = useState(false);
  const [draft,setDraft] = useState<MeetingInput | null>(null);
  const request = useRef<MeetingInput | null>(null);
  const decisions = draft?.decisions ?? lastReview?.snapshot.decisions ?? [];
  function changeDecisions(items:MeetingDecision[]) {
    const input = {requestId:crypto.randomUUID(),previousId:draft ? draft.previousId : lastReview?.id ?? null,decisions:items};
    request.current = input;
    setDraft(input);
  }
  async function saveMeeting(note:string) {
    const input = request.current ?? {requestId:crypto.randomUUID(),previousId:lastReview?.id ?? null,decisions};
    request.current = input;
    const saved = await run(()=>saveReviewSnapshotAction(pid,note,input),cur=>demoSaveReview(cur,today,note,input));
    if (saved) { request.current=null; setDraft(null); }
    return saved;
  }

  return (
    <div className="mx-auto max-w-[1800px] print:max-w-none">
      <ReviewPrintStyles />
      <ModeBanner mode={mode} notice={notice} />
      <BackLink href={withDemo('/project-review', mode)} label="多專案總表" />

      {/* 標題列 */}
      <div className="mt-2 flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between print:mt-0 print:gap-0">
        <div className="print:flex print:w-full print:flex-wrap print:items-baseline print:justify-between print:gap-x-4">
          <div>
            <p className="text-xs text-slate-500 print:text-[10px] print:leading-tight">
              專案進度與{base === 'baseline' ? '開案版本' : '上次檢討'}比較 · 檢討日 {fmtDate(today)}
            </p>
            <h1 className="text-xl font-extrabold text-slate-900 sm:text-2xl print:text-base print:leading-snug">
              {ds.project.caseNumber && <span className="mr-2 text-slate-400">{ds.project.caseNumber}</span>}
              {ds.project.name}
            </h1>
          </div>
          <p className="text-sm text-slate-600 print:text-[11px]">
            負責人：{ds.project.responsiblePm || '未設定'}
            {ds.project.clientName && <span className="ml-3">客戶：{ds.project.clientName}</span>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5 text-sm" role="group" aria-label="比較基準">
            {(['baseline', 'lastReview'] as CompareBase[]).map((b) => (
              <button
                key={b}
                type="button"
                onClick={() => setBase(b)}
                disabled={b === 'lastReview' && !lastReview}
                className={`rounded-md px-3 py-1 font-semibold transition ${
                  base === b ? 'bg-slate-800 text-white' : 'text-slate-600 hover:bg-slate-100 disabled:text-slate-300'
                }`}
              >
                {b === 'baseline' ? '比開案版本' : '比上次檢討'}
              </button>
            ))}
          </div>
          {role === 'admin' && summary.hasSchedule && <AiReviewButton view={view} ds={ds} live={mode === 'live'} />}
          <Button asChild variant="outline" size="sm">
            <Link href={withDemo(`/project-review/${pid}/progress`, mode)}>
              <ClipboardEdit className="mr-1 h-4 w-4" />
              實際進度
            </Link>
          </Button>
          {canEdit && (
            <Button size="sm" onClick={() => setSaveOpen(true)} disabled={!summary.hasSchedule}>
              <Save className="mr-1 h-4 w-4" />
              存成本次檢討
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => window.print()}>
            <FileDown className="mr-1 h-4 w-4" />
            匯出 PDF
          </Button>
        </div>
      </div>
      <ProjectTabs projectId={pid} active="review" mode={mode} />
      <VersionHistoryPanel versions={ds.versions ?? (ds.baseline ? [ds.baseline] : [])} />
      <TrackerEventsPanel ypeProjectId={pid} mode={mode} />

      {!summary.hasSchedule ? (
        <div className="mt-6 rounded-xl border border-dashed border-slate-300 p-10 text-center text-slate-600">
          <p className="font-semibold">這個專案還沒有排程資料</p>
          <p className="mt-1 text-sm">
            請到
            <Link href={withDemo(`/project-review/${pid}/plan`, mode)} className="mx-1 font-semibold text-blue-700 hover:underline">
              計畫排程
            </Link>
            建立（可直接匯入 MS Project XML）並鎖定為開案版本。
          </p>
        </div>
      ) : (
        <>
          {view.reschedule.status !== 'engine' && (
            <p className="mt-3 rounded bg-slate-100 px-3 py-2 text-xs text-slate-600 print:hidden">
              {view.reschedule.status === 'no-links'
                ? '這份排程沒有任務相依資料（例如只有日期的舊匯入檔），預估完工只看各任務自己填的日期，後面的任務不會自動順延，也無法拆出「被推遲」的天數。'
                : `排程引擎無法依相依重推（${view.reschedule.message ?? '原因不明'}），預估完工只看各任務自己填的日期，後面的任務不會自動順延。`}
            </p>
          )}
          {!summary.hasBaseline && (
            <p className="mt-3 rounded bg-amber-50 px-3 py-2 text-sm text-amber-800">尚未匯入開案版本，延遲天數無法計算。</p>
          )}
          {/* 摘要 */}
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6 print:mt-1.5 print:grid-cols-6 print:gap-1.5">
            <Stat label="完成進度">{summary.progress}%</Stat>
            <Stat label="原定完工">{fmtDate(summary.baselineFinish)}</Stat>
            <Stat label="預估完工">{fmtDate(summary.forecastFinish)}</Stat>
            <Stat label="專案延遲">
              <DelayBadge days={summary.delayDays} />
            </Stat>
            <Stat
              label="上次檢討"
              sub={summary.forecastMovedDays !== null ? `完工日移動 ${signed(summary.forecastMovedDays)} 天` : undefined}
            >
              {fmtDate(summary.lastReviewDate)}
            </Stat>
            <Stat label="待追蹤 C/A" sub={summary.needsUpdateCount ? `${summary.needsUpdateCount} 個任務待更新進度` : undefined}>
              {summary.openCaCount} 條
            </Stat>
          </div>

          <div className="mt-4 flex gap-2 print:hidden">
            <Button aria-expanded={showPrep} onClick={()=>setShowPrep(!showPrep)}>{showPrep ? '收合本次準備' : '本次準備'}</Button>
            {ds.reviews.length>0 && <a href="#meeting-history" className="self-center px-2 text-sm text-blue-700 underline">查閱歷次檢討</a>}
          </div>
          {showPrep && <ReviewPreparation ds={ds} view={view} today={today} decisions={decisions} onChange={changeDecisions} editable={canEdit && !busy}/>}
          {showPrep && canEdit && (mode==='demo' || role==='admin') && <MeetingAgenda
            projectId={pid} live={mode==='live'}
            phases={phases.map(p=>({id:p.row.task.id,name:p.row.task.name}))}
            sample={mode==='demo' ? agendaSources(ds,buildReviewSnapshot(ds,today,view),today).slice(0,3).map(s=>({...s,question:'請確認「'+s.fact+'」的最新狀況及下一步。',missing:'現場回覆'})) : []}
            save={input=>run(()=>saveCorrectiveActionAction(pid,null,input),cur=>demoSaveCa(cur,null,input))}
          />}
          {/* 甘特圖 */}
          <section className="mt-4 rounded-xl border border-slate-200 bg-white p-3 print:mt-1.5 print:rounded-lg print:p-2">
            <h2 className="mb-2 text-sm font-bold text-slate-800 print:mb-1 print:text-xs">甘特圖</h2>
            <ReviewGantt rows={rows} base={base} lastReview={lastReview} today={today} links={currentLinks(ds)} />
          </section>

          {/* 階段卡 */}
          <section className="mt-4 print:break-before-page">
            <h2 className="mb-2 text-sm font-bold text-slate-800">各階段延遲（日曆天）</h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4 print:grid-cols-4">
              {phases.map((p) => (
                <div key={p.row.task.id} id={"phase-"+p.row.task.id}><PhaseCard
                  phase={p}
                  base={base}
                  canEdit={canEdit}
                  busy={busy}
                  onSaveCa={(caId, input) =>
                    run(() => saveCorrectiveActionAction(pid, caId, input), (cur) => demoSaveCa(cur, caId, input))
                  }
                  onDeleteCa={(c) => run(() => deleteCorrectiveActionAction(pid, c.id), (cur) => demoDeleteCa(cur, c.id))}
                  faTasks={rows.filter((r) => r.phaseId === p.row.task.id && r.isLeaf)}
                  onSaveFa={(id, input) => run(() => saveDelayReasonAction(pid, id, input), (cur) => demoSaveFa(cur, id, input))}
                  onDeleteFa={(r) => run(() => deleteDelayReasonAction(pid, r.id), (cur) => demoDeleteFa(cur, r.id))}
                  onConvertCa={(c) =>
                    run(() => convertCorrectiveActionToActionItemAction(pid, c.id), (cur) => demoConvertCa(cur, c.id))
                  }
                /></div>
              ))}
            </div>
          </section>

          <MeetingHistory records={ds.reviews}/>
        </>
      )}

      <SaveReviewDialog
        open={saveOpen}
        onOpenChange={setSaveOpen}
        today={today}
        summary={summary}
        busy={busy}
        onSave={saveMeeting}
      />
    </div>
  );
}
