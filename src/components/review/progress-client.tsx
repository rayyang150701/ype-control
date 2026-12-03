'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Check, Pencil, Plus, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DELAY_REASON_CATEGORIES } from '@/lib/phase-constants';
import { deleteDelayReasonAction, renameTaskAction, saveDelayReasonAction, updateTaskProgressAction } from '@/lib/review/actions';
import { computeProjectReview, currentLinks, needsAttentionThisWeek, type TaskRow } from '@/lib/review/calc';
import { diffDays, fmtDate } from '@/lib/review/dates';
import { demoDeleteFa, demoRenameTask, demoSaveFa, demoUpdateProgress } from '@/lib/review/demo-mutations';
import type {
  DateStr,
  DelayReason,
  DelayReasonCategory,
  DelayReasonInput,
  ProjectScheduleDataset,
  ReviewDataMode,
  TaskProgressInput,
} from '@/lib/review/types';
import { ProjectTabs } from './project-tabs';
import { ReviewGantt } from './review-gantt';
import { BackLink, DelayBadge, ModeBanner, ReviewViewGate, inputCls, withDemo } from './shared';
import { useReviewDataset } from './use-review-dataset';

interface Props {
  initial: ProjectScheduleDataset;
  mode: ReviewDataMode;
  notice?: string;
  today: DateStr;
}

type Filter = 'week' | 'open' | 'delayed' | 'needFa' | 'all';

export function ProgressClient(props: Props) {
  return (
    <ReviewViewGate mode={props.mode}>
      <ProgressInner {...props} />
    </ReviewViewGate>
  );
}

function ProgressInner({ initial, mode, notice, today }: Props) {
  const { ds, busy, canEdit, run } = useReviewDataset(initial, mode);
  const [filter, setFilter] = useState<Filter>('week');
  // 右側並排計畫排程（大螢幕）；記住使用者的選擇
  const [showPlan, setShowPlan] = useState(true);
  const [activeUid, setActiveUid] = useState<string | null>(null);
  useEffect(() => {
    try {
      const v = localStorage.getItem('ype-progress-show-plan');
      if (v !== null) setShowPlan(v === '1');
    } catch {}
  }, []);
  const togglePlan = () =>
    setShowPlan((v) => {
      try {
        localStorage.setItem('ype-progress-show-plan', v ? '0' : '1');
      } catch {}
      return !v;
    });
  const view = useMemo(() => computeProjectReview(ds, today), [ds, today]);
  const pid = ds.project.id;

  const leaves = view.rows.filter((r) => r.isLeaf && r.depth >= 1);
  /** 自身延誤天數（被前面任務推遲的不算；提前或準時＝0） */
  const ownDelayOf = (r: TaskRow) => (r.delayDays !== null ? Math.max(0, r.delayDays - r.pushedDays) : 0);
  const faDaysOf = (r: TaskRow) => ds.delayReasons.filter((x) => x.taskId === r.task.id).reduce((s, x) => s + x.days, 0);
  const isDelayed = (r: TaskRow) => ownDelayOf(r) > 0;
  /** 有延誤但 F/A 還沒寫、或天數還沒寫滿 */
  const needsFa = (r: TaskRow) => isDelayed(r) && faDaysOf(r) < ownDelayOf(r);
  const matches = (r: TaskRow) =>
    filter === 'all'
      ? true
      : filter === 'open'
        ? !r.done
        : filter === 'delayed'
          ? isDelayed(r)
          : filter === 'needFa'
            ? needsFa(r)
            : needsAttentionThisWeek(r, today);
  const shown = leaves.filter(matches);
  const phaseRow = (r: TaskRow) => view.rows.find((x) => x.task.id === r.phaseId);
  const rowByUid = new Map(view.rows.map((x) => [x.task.uid, x]));
  /** 直屬上層摘要（不是階段本身時才顯示，例如「天車改裝」拆成子項目） */
  const parentSummary = (r: TaskRow) => {
    const p = r.task.parentUid ? rowByUid.get(r.task.parentUid) : undefined;
    return p && p.task.id !== r.phaseId ? p : undefined;
  };
  const rename = (taskId: string, name: string) =>
    run(() => renameTaskAction(pid, taskId, name), (cur) => demoRenameTask(cur, taskId, name));
  const counts = {
    week: leaves.filter((r) => needsAttentionThisWeek(r, today)).length,
    open: leaves.filter((r) => !r.done).length,
    delayed: leaves.filter(isDelayed).length,
    needFa: leaves.filter(needsFa).length,
    all: leaves.length,
  };

  // 依階段分組（階段本身沒有子任務時，自己就是一張卡）
  const groups: { key: string; phase: TaskRow | undefined; editable: boolean; items: TaskRow[] }[] = [];
  for (const r of shown) {
    const ph = phaseRow(r);
    const key = ph?.task.id ?? '__none__';
    const g = groups.find((x) => x.key === key);
    if (g) g.items.push(r);
    else groups.push({ key, phase: ph, editable: !!ph && ph.task.id !== r.task.id, items: [r] });
  }

  return (
    <div className={showPlan ? 'mx-auto max-w-[1600px] lg:grid lg:grid-cols-[minmax(0,46rem)_minmax(0,1fr)] lg:gap-5' : 'mx-auto max-w-3xl'}>
      <div className="min-w-0">
      <ModeBanner mode={mode} notice={notice} />
      <BackLink href={withDemo(`/project-review/${pid}`, mode)} label="回檢討頁" />
      <h1 className="mt-2 text-xl font-extrabold text-slate-900">實際進度</h1>
      <p className="text-sm text-slate-600">
        {ds.project.name} · 負責人 {ds.project.responsiblePm || '未設定'} · 今天 {fmtDate(today)}
      </p>
      <ProjectTabs projectId={pid} active="progress" mode={mode} />
      {ds.tasks.length === 0 && (
        <p className="mt-3 rounded bg-amber-50 px-3 py-2 text-sm text-amber-900">
          這個專案還沒有排程。請到「計畫排程」建立（可直接匯入 MS Project XML）並鎖定為開案版本。
        </p>
      )}
      {!canEdit && (
        <p className="mt-2 rounded bg-slate-100 px-3 py-2 text-sm text-slate-600">
          只有本專案負責人或管理者可以填寫，目前為唯讀。
        </p>
      )}

      <div className="sticky top-0 z-20 -mx-4 mt-3 flex flex-wrap gap-1 bg-background/95 px-4 py-2 backdrop-blur">
        {(
          [
            ['week', '本週該更新'],
            ['open', '未完成'],
            ['delayed', '有延誤'],
            ['needFa', '待寫 F/A'],
            ['all', '全部'],
          ] as [Filter, string][]
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setFilter(k)}
            title={
              k === 'delayed'
                ? '自身延誤天數大於 0 的任務（被前面任務推遲的天數不算）'
                : k === 'needFa'
                  ? '有延誤，但 F/A 還沒寫或天數還沒寫滿'
                  : undefined
            }
            className={`rounded-full px-3 py-1.5 text-sm font-semibold ${
              filter === k
                ? 'bg-slate-800 text-white'
                : (k === 'delayed' || k === 'needFa') && counts[k] > 0
                  ? 'bg-red-50 text-red-700'
                  : 'bg-slate-100 text-slate-600'
            }`}
          >
            {label} <span className="opacity-70">{counts[k]}</span>
          </button>
        ))}
        <button
          type="button"
          onClick={togglePlan}
          className="ml-auto hidden rounded-full border border-slate-300 px-3 py-1.5 text-sm font-semibold text-slate-600 hover:bg-slate-100 lg:inline-block"
        >
          {showPlan ? '隱藏計畫排程' : '顯示計畫排程'}
        </button>
      </div>

      {groups.length === 0 && (
        <p className="py-10 text-center text-sm text-slate-500">
          {filter === 'week'
            ? '本週沒有需要更新的任務 👍'
            : filter === 'needFa'
              ? '延誤的任務都已寫好 F/A 👍'
              : filter === 'delayed'
                ? '目前沒有延誤的任務 👍'
                : '沒有任務'}
        </p>
      )}

      {canEdit && <p className="mt-2 text-xs text-slate-500">點任務或階段名稱可以直接改名（Enter 儲存、Esc 取消）。</p>}

      {groups.map((g) => (
        <section key={g.key} className="mt-3">
          <h2 className="mb-1.5 text-sm font-bold text-slate-500">
            {g.phase && g.editable ? (
              <EditableName name={g.phase.task.name} canEdit={canEdit} busy={busy} onSave={(n) => rename(g.phase!.task.id, n)} />
            ) : (
              g.phase?.task.name ?? '其他'
            )}
            {g.phase && g.editable && (
              <span
                className={`ml-2 text-xs font-semibold ${g.phase.progress >= 100 ? 'text-emerald-600' : 'text-slate-600'}`}
                title="子任務依工期加權彙整（同 MS Project）"
              >
                完成 {g.phase.progress}%
              </span>
            )}
          </h2>
          <div className="space-y-3">
            {g.items.map((r, idx) => (
              <div key={`wrap:${r.task.id}`} onMouseEnter={() => setActiveUid(r.task.uid)} onFocusCapture={() => setActiveUid(r.task.uid)}>
              {(() => {
                const ps = parentSummary(r);
                const prev = idx > 0 ? parentSummary(g.items[idx - 1]) : undefined;
                if (!ps || ps.task.id === prev?.task.id) return null;
                return (
                  <p className="mb-1.5 mt-1 text-xs font-semibold text-slate-600">
                    ▸ {ps.task.wbs && <span className="mr-1 text-slate-400">{ps.task.wbs}</span>}
                    {ps.task.name}
                    <span className={`ml-2 ${ps.progress >= 100 ? 'text-emerald-600' : 'text-slate-700'}`}>完成 {ps.progress}%</span>
                  </p>
                );
              })()}
              <TaskProgressCard
                key={`${r.task.id}:${r.task.actualStart}:${r.task.actualFinish}:${r.task.forecastFinish}:${r.task.percent}`}
                row={r}
                onRename={(n) => rename(r.task.id, n)}
                canEdit={canEdit}
                busy={busy}
                reasons={ds.delayReasons.filter((x) => x.taskId === r.task.id)}
                onSave={(input) =>
                  run(() => updateTaskProgressAction(pid, r.task.id, input), (cur) => demoUpdateProgress(cur, r.task.id, input))
                }
                onSaveFa={(id, input) => run(() => saveDelayReasonAction(pid, id, input), (cur) => demoSaveFa(cur, id, input))}
                onDeleteFa={(id) => run(() => deleteDelayReasonAction(pid, id), (cur) => demoDeleteFa(cur, id))}
              />
              </div>
            ))}
          </div>
        </section>
      ))}

      <div className="mt-6 text-center">
        <Link href={withDemo(`/project-review/${pid}`, mode)} className="text-sm text-blue-700 hover:underline">
          看檢討頁 →
        </Link>
      </div>
      </div>
      {showPlan && (
        <aside className="hidden lg:block">
          <div className="sticky top-2 max-h-[calc(100vh-1rem)] overflow-auto rounded-xl border border-slate-200 bg-white p-2">
            <div className="mb-1 flex items-center justify-between px-1">
              <span className="text-sm font-bold text-slate-800">計畫排程（對照前後工作）</span>
              <button type="button" className="text-xs text-slate-500 hover:text-slate-800" onClick={togglePlan}>
                隱藏 ✕
              </button>
            </div>
            <p className="mb-1 px-1 text-[11px] text-slate-500">滑過或點左邊的任務卡，這裡會標示並捲到該任務。</p>
            <ReviewGantt rows={view.rows} base="baseline" lastReview={ds.reviews[0] ?? null} today={today} highlightUid={activeUid} links={currentLinks(ds)} />
          </div>
        </aside>
      )}
    </div>
  );
}

function TaskProgressCard({
  row,
  canEdit,
  busy,
  reasons,
  onSave,
  onSaveFa,
  onDeleteFa,
  onRename,
}: {
  row: TaskRow;
  onRename: (name: string) => Promise<boolean>;
  canEdit: boolean;
  busy: boolean;
  reasons: DelayReason[];
  onSave: (input: TaskProgressInput) => Promise<boolean>;
  onSaveFa: (id: string | null, input: DelayReasonInput) => Promise<boolean>;
  onDeleteFa: (id: string) => Promise<boolean>;
}) {
  const t = row.task;
  const [actualStart, setActualStart] = useState(t.actualStart ?? '');
  const [actualFinish, setActualFinish] = useState(t.actualFinish ?? '');
  const [forecastFinish, setForecastFinish] = useState(t.forecastFinish ?? '');
  const [percent, setPercent] = useState(String(t.percent ?? 0));
  const [faEditing, setFaEditing] = useState<string | 'new' | null>(null);

  const dirty =
    actualStart !== (t.actualStart ?? '') ||
    actualFinish !== (t.actualFinish ?? '') ||
    forecastFinish !== (t.forecastFinish ?? '') ||
    Number(percent) !== t.percent;
  const faTotal = reasons.reduce((s, r) => s + r.days, 0);
  const delay = row.delayDays;
  /** 需要用 F/A 說明的自身延誤天數（被前面任務推遲的不算） */
  const ownDelay = delay !== null ? Math.max(0, delay - row.pushedDays) : 0;
  const faGap = ownDelay - faTotal;

  return (
    <div className={`rounded-xl border bg-white p-3 shadow-sm ${row.needsUpdate ? 'border-amber-300' : 'border-slate-200'}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs text-slate-400">{t.wbs}</div>
          <div className="font-bold text-slate-900">
            <EditableName name={t.name} canEdit={canEdit} busy={busy} onSave={onRename} />
          </div>
          {t.owner && <div className="text-xs text-slate-500">負責：{t.owner}</div>}
        </div>
        <div className="text-right">
          <DelayBadge days={delay} size="sm" />
          {row.done && <div className="text-[11px] font-semibold text-emerald-700">已完成</div>}
        </div>
      </div>

      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-0.5 rounded bg-slate-50 px-2 py-1.5 text-xs">
        <dt className="text-slate-500">原定（開案版本）</dt>
        <dd className="text-right text-slate-700">
          {row.baseline ? `${fmtDate(row.baseline.start)} – ${fmtDate(row.baseline.finish)}` : row.addedAfterBaseline ? '開案後新增' : '—'}
        </dd>
        <dt className="text-slate-500">
          目前排程
          {row.done && t.actualFinish
            ? '（實際完成）'
            : row.autoShifted
              ? '（依相依順延）'
              : !row.done && t.forecastFinish
                ? '（依預計完成）'
                : row.needsUpdate
                  ? '（算到今天）'
                  : ''}
        </dt>
        <dd className="text-right text-slate-700">
          {`${fmtDate(row.current.start)} – ${fmtDate(row.current.finish)}`}
        </dd>
      </dl>
      {row.autoShifted && (
        <p className="mt-1 text-xs text-slate-600">
          前面的任務晚了，系統依相依自動順延{row.pushedDays > 0 ? `（被推遲 ${row.pushedDays} 天）` : ''}；原計畫 {fmtDate(t.start)} – {fmtDate(t.finish)}
        </p>
      )}
      {row.needsUpdate && <p className="mt-1 text-xs font-semibold text-amber-700">已過預定完成日仍未完成，請填實際完成或預計完成日</p>}

      <form
        className="mt-2 grid grid-cols-2 gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          const newFinish = actualFinish || forecastFinish || null;
          const ok = await onSave({
            actualStart: actualStart || null,
            actualFinish: actualFinish || null,
            forecastFinish: forecastFinish || null,
            percent: Number(percent) || 0,
          });
          // F/A 連動：完成日（實際／預計）改了 → 最新一條 F/A 的天數跟著增減，讓 F/A 合計＝自身延誤；之後仍可手動改
          if (ok && newFinish && row.current.finish && reasons.length > 0) {
            const delta = diffDays(row.current.finish, newFinish);
            if (delta !== 0) {
              const target = [...reasons].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0];
              const others = faTotal - target.days;
              const days = Math.max(0, ownDelay + delta - others);
              if (days !== target.days) {
                await onSaveFa(target.id, { taskId: t.id, category: target.category, description: target.description, days });
              }
            }
          }
        }}
      >
        <label className="text-xs text-slate-600">
          實際開始
          <input type="date" className={inputCls} value={actualStart} onChange={(e) => setActualStart(e.target.value)} disabled={!canEdit} />
        </label>
        <label className="text-xs text-slate-600">
          實際完成
          <input
            type="date"
            className={inputCls}
            value={actualFinish}
            onChange={(e) => {
              setActualFinish(e.target.value);
              if (e.target.value) setPercent('100');
            }}
            disabled={!canEdit}
          />
        </label>
        <label className="text-xs text-slate-600">
          預計完成（未完成時）
          <input
            type="date"
            className={inputCls}
            value={forecastFinish}
            onChange={(e) => setForecastFinish(e.target.value)}
            disabled={!canEdit || !!actualFinish}
          />
        </label>
        <label className="text-xs text-slate-600">
          完成 %
          <input
            type="number"
            inputMode="numeric"
            min={0}
            max={100}
            className={inputCls}
            value={percent}
            onChange={(e) => setPercent(e.target.value)}
            disabled={!canEdit || !!actualFinish}
          />
        </label>
        {canEdit && (
          <div className="col-span-2 flex justify-end">
            <Button type="submit" size="sm" disabled={busy || !dirty}>
              儲存進度
            </Button>
          </div>
        )}
      </form>

      {/* F/A */}
      <div className="mt-2 border-t border-slate-100 pt-2">
        <div className="flex items-baseline justify-between">
          <span className="text-xs font-bold text-slate-700">
            F/A 延誤原因{reasons.length > 0 && <span className="ml-1 font-normal text-slate-500">合計 {faTotal} 天</span>}
            {reasons.length > 0 && ownDelay > 0 && faGap !== 0 && (
              <span className="ml-2 font-normal text-amber-700">
                {faGap > 0 ? `尚有 ${faGap} 天未說明` : `比延誤多 ${-faGap} 天`}（延誤 {ownDelay} 天）
                {canEdit && reasons.length === 1 && (
                  <button
                    type="button"
                    className="ml-1 font-semibold text-blue-700 hover:underline"
                    disabled={busy}
                    onClick={() =>
                      onSaveFa(reasons[0].id, {
                        taskId: t.id,
                        category: reasons[0].category,
                        description: reasons[0].description,
                        days: ownDelay,
                      })
                    }
                  >
                    更新為 {ownDelay} 天
                  </button>
                )}
              </span>
            )}
          </span>
          {canEdit && faEditing === null && (
            <button type="button" className="flex items-center gap-0.5 text-xs text-blue-700" onClick={() => setFaEditing('new')}>
              <Plus className="h-3 w-3" />
              新增 F/A
            </button>
          )}
        </div>
        <ul className="mt-1 space-y-1">
          {reasons.map((r) =>
            faEditing === r.id ? (
              <li key={r.id}>
                <FaForm
                  taskId={t.id}
                  initial={r}
                  suggestDays={ownDelay > 0 ? Math.max(0, ownDelay - (faTotal - r.days)) : undefined}
                  busy={busy}
                  onCancel={() => setFaEditing(null)}
                  onSubmit={(input) => onSaveFa(r.id, input)}
                />
              </li>
            ) : (
              <li key={r.id} className="flex items-start gap-2 text-sm">
                <span className="shrink-0 rounded bg-slate-100 px-1 text-[11px] text-slate-600">{r.category}</span>
                <span className="min-w-0 flex-1">
                  {r.description} <b className="text-red-700">（{r.days} D）</b>
                </span>
                {canEdit && (
                  <span className="flex shrink-0 gap-2">
                    <button type="button" aria-label="編輯" className="text-slate-500" onClick={() => setFaEditing(r.id)}>
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="刪除"
                      className="text-slate-400 hover:text-red-600"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(`確定刪除這筆 F/A？\n${r.description}`)) onDeleteFa(r.id);
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </span>
                )}
              </li>
            ),
          )}
        </ul>
        {faEditing === 'new' && (
          <div className="mt-1">
            <FaForm
              taskId={t.id}
              busy={busy}
              defaultDays={delay && delay - row.pushedDays > faTotal ? delay - row.pushedDays - faTotal : 0}
              hint={
                row.pushedDays > 0 ? (
                  <p className="rounded bg-white/70 px-2 py-1 text-[11px] leading-snug text-slate-600">
                    只需說明<b>自身延誤 {Math.max(0, (delay ?? 0) - row.pushedDays)} 天</b>；被前面任務推遲的 {row.pushedDays} 天不用填 F/A。
                    被推遲之後為了配合現場（例如等待停線排程）多等的時間屬於自身延誤，請照實填寫。
                  </p>
                ) : null
              }
              onCancel={() => setFaEditing(null)}
              onSubmit={(input) => onSaveFa(null, input)}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function FaForm({
  taskId,
  initial,
  defaultDays = 0,
  suggestDays,
  hint,
  busy,
  onCancel,
  onSubmit,
}: {
  taskId: string;
  initial?: DelayReason;
  defaultDays?: number;
  /** 編輯時建議的天數（依目前延誤自動計算） */
  suggestDays?: number;
  hint?: React.ReactNode;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (input: DelayReasonInput) => Promise<boolean>;
}) {
  const [category, setCategory] = useState<DelayReasonCategory>(initial?.category ?? DELAY_REASON_CATEGORIES[0]);
  const [description, setDescription] = useState(initial?.description ?? '');
  const [days, setDays] = useState(String(initial?.days ?? defaultDays));
  return (
    <form
      className="space-y-2 rounded-md border border-blue-200 bg-blue-50/40 p-2"
      onSubmit={async (e) => {
        e.preventDefault();
        const ok = await onSubmit({ taskId, category, description, days: Math.round(Number(days) || 0) });
        if (ok) onCancel();
      }}
    >
      {hint}
      <div className="grid grid-cols-[1fr_5.5rem] gap-2">
        <select className={inputCls} value={category} onChange={(e) => setCategory(e.target.value as DelayReasonCategory)} aria-label="分類">
          {DELAY_REASON_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <input
          className={inputCls}
          type="number"
          inputMode="numeric"
          min={0}
          value={days}
          onChange={(e) => setDays(e.target.value)}
          aria-label="天數"
          placeholder="天數"
        />
      </div>
      {suggestDays !== undefined && String(suggestDays) !== days && (
        <button type="button" className="text-xs font-semibold text-blue-700 hover:underline" onClick={() => setDays(String(suggestDays))}>
          帶入目前延誤：{suggestDays} 天
        </button>
      )}
      <input
        className={inputCls}
        placeholder="原因說明（例：等待客戶產線停線排程）"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        maxLength={500}
        required
      />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" size="sm" disabled={busy}>
          {initial ? '儲存' : '新增'}
        </Button>
      </div>
    </form>
  );
}

/**
 * 就地改名：點名稱進入編輯，Enter 儲存、Esc 取消（手機另有 ✓／✕ 按鈕）。
 * 去掉前後空白；空白名稱不送出。只改目前排程，開案版本與檢討紀錄保留舊名稱。
 */
function EditableName({
  name,
  canEdit,
  busy,
  onSave,
}: {
  name: string;
  canEdit: boolean;
  busy: boolean;
  onSave: (name: string) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const [error, setError] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  if (!canEdit) return <>{name}</>;
  if (!editing) {
    return (
      <button
        type="button"
        className="group inline-flex max-w-full items-center gap-1 rounded text-left hover:bg-blue-50"
        title="點一下改名稱"
        onClick={() => {
          setValue(name);
          setError('');
          setEditing(true);
        }}
      >
        <span className="min-w-0 break-words">{name}</span>
        <Pencil className="h-3 w-3 shrink-0 text-slate-300 group-hover:text-blue-600" />
      </button>
    );
  }

  const cancel = () => {
    setEditing(false);
    setError('');
  };
  const save = async () => {
    const trimmed = value.trim();
    if (!trimmed) {
      setError('名稱不可空白');
      return;
    }
    if (trimmed === name) return cancel();
    if (await onSave(trimmed)) cancel();
  };

  return (
    <span className="block">
      <span className="flex items-center gap-1">
        <input
          ref={inputRef}
          className={`${inputCls} h-8 font-normal text-slate-900`}
          value={value}
          maxLength={300}
          disabled={busy}
          aria-label="任務名稱"
          onChange={(e) => {
            setValue(e.target.value);
            if (error) setError('');
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              save();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              cancel();
            }
          }}
        />
        <button type="button" aria-label="儲存名稱" disabled={busy} onClick={save} className="rounded p-1 text-emerald-700 hover:bg-emerald-50">
          <Check className="h-4 w-4" />
        </button>
        <button type="button" aria-label="取消" onClick={cancel} className="rounded p-1 text-slate-500 hover:bg-slate-100">
          <X className="h-4 w-4" />
        </button>
      </span>
      {error && <span className="mt-0.5 block text-xs font-normal text-red-600">{error}</span>}
    </span>
  );
}
