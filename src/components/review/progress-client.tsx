'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DELAY_REASON_CATEGORIES } from '@/lib/phase-constants';
import { deleteDelayReasonAction, saveDelayReasonAction, updateTaskProgressAction } from '@/lib/review/actions';
import { computeProjectReview, needsAttentionThisWeek, type TaskRow } from '@/lib/review/calc';
import { fmtDate } from '@/lib/review/dates';
import { demoDeleteFa, demoSaveFa, demoUpdateProgress } from '@/lib/review/demo-mutations';
import type {
  DateStr,
  DelayReason,
  DelayReasonCategory,
  DelayReasonInput,
  ProjectScheduleDataset,
  ReviewDataMode,
  TaskProgressInput,
} from '@/lib/review/types';
import { BackLink, DelayBadge, ModeBanner, ReviewViewGate, inputCls, withDemo } from './shared';
import { useReviewDataset } from './use-review-dataset';

interface Props {
  initial: ProjectScheduleDataset;
  mode: ReviewDataMode;
  notice?: string;
  today: DateStr;
}

type Filter = 'week' | 'open' | 'all';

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
  const view = useMemo(() => computeProjectReview(ds, today), [ds, today]);
  const pid = ds.project.id;

  const leaves = view.rows.filter((r) => r.isLeaf && r.depth >= 1);
  const shown = leaves.filter((r) => (filter === 'all' ? true : filter === 'open' ? !r.done : needsAttentionThisWeek(r, today)));
  const phaseName = (r: TaskRow) => view.rows.find((x) => x.task.id === r.phaseId)?.task.name ?? '';
  const counts = {
    week: leaves.filter((r) => needsAttentionThisWeek(r, today)).length,
    open: leaves.filter((r) => !r.done).length,
    all: leaves.length,
  };

  // 依階段分組
  const groups: { phase: string; items: TaskRow[] }[] = [];
  for (const r of shown) {
    const p = phaseName(r) || '其他';
    const g = groups.find((x) => x.phase === p);
    if (g) g.items.push(r);
    else groups.push({ phase: p, items: [r] });
  }

  return (
    <div className="mx-auto max-w-3xl">
      <ModeBanner mode={mode} notice={notice} />
      <BackLink href={withDemo(`/project-review/${pid}`, mode)} label="回檢討頁" />
      <h1 className="mt-2 text-xl font-extrabold text-slate-900">實際進度</h1>
      <p className="text-sm text-slate-600">
        {ds.project.name} · 負責人 {ds.project.responsiblePm || '未設定'} · 今天 {fmtDate(today)}
      </p>
      {!canEdit && (
        <p className="mt-2 rounded bg-slate-100 px-3 py-2 text-sm text-slate-600">
          只有本專案負責人或管理者可以填寫，目前為唯讀。
        </p>
      )}

      <div className="sticky top-0 z-20 -mx-4 mt-3 flex gap-1 bg-background/95 px-4 py-2 backdrop-blur">
        {(
          [
            ['week', '本週該更新'],
            ['open', '未完成'],
            ['all', '全部'],
          ] as [Filter, string][]
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setFilter(k)}
            className={`rounded-full px-3 py-1.5 text-sm font-semibold ${filter === k ? 'bg-slate-800 text-white' : 'bg-slate-100 text-slate-600'}`}
          >
            {label} <span className="opacity-70">{counts[k]}</span>
          </button>
        ))}
      </div>

      {groups.length === 0 && (
        <p className="py-10 text-center text-sm text-slate-500">
          {filter === 'week' ? '本週沒有需要更新的任務 👍' : '沒有任務'}
        </p>
      )}

      {groups.map((g) => (
        <section key={g.phase} className="mt-3">
          <h2 className="mb-1.5 text-sm font-bold text-slate-500">{g.phase}</h2>
          <div className="space-y-3">
            {g.items.map((r) => (
              <TaskProgressCard
                key={`${r.task.id}:${r.task.updatedAt ?? ''}`}
                row={r}
                canEdit={canEdit}
                busy={busy}
                reasons={ds.delayReasons.filter((x) => x.taskId === r.task.id)}
                onSave={(input) =>
                  run((a) => updateTaskProgressAction(a, pid, r.task.id, input), (cur) => demoUpdateProgress(cur, r.task.id, input))
                }
                onSaveFa={(id, input) => run((a) => saveDelayReasonAction(a, pid, id, input), (cur) => demoSaveFa(cur, id, input))}
                onDeleteFa={(id) => run((a) => deleteDelayReasonAction(a, pid, id), (cur) => demoDeleteFa(cur, id))}
              />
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
}: {
  row: TaskRow;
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

  return (
    <div className={`rounded-xl border bg-white p-3 shadow-sm ${row.needsUpdate ? 'border-amber-300' : 'border-slate-200'}`}>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs text-slate-400">{t.wbs}</div>
          <div className="font-bold text-slate-900">{t.name}</div>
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
        <dt className="text-slate-500">目前排程</dt>
        <dd className="text-right text-slate-700">
          {fmtDate(t.start)} – {fmtDate(t.finish)}
        </dd>
      </dl>
      {row.needsUpdate && <p className="mt-1 text-xs font-semibold text-amber-700">已過預定完成日仍未完成，請填實際完成或預計完成日</p>}

      <form
        className="mt-2 grid grid-cols-2 gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          await onSave({
            actualStart: actualStart || null,
            actualFinish: actualFinish || null,
            forecastFinish: forecastFinish || null,
            percent: Number(percent) || 0,
          });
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
                <FaForm taskId={t.id} initial={r} busy={busy} onCancel={() => setFaEditing(null)} onSubmit={(input) => onSaveFa(r.id, input)} />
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
              defaultDays={delay && delay > faTotal ? delay - faTotal : 0}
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
  busy,
  onCancel,
  onSubmit,
}: {
  taskId: string;
  initial?: DelayReason;
  defaultDays?: number;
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
