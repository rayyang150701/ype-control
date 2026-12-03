'use client';

import { useState } from 'react';
import { AlertTriangle, ListTodo, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DELAY_REASON_CATEGORIES } from '@/lib/phase-constants';
import type { CompareBase, PhaseView, TaskRow } from '@/lib/review/calc';
import { FA_COVERS, signed } from '@/lib/review/calc';
import { fmtDate } from '@/lib/review/dates';
import {
  CA_STATUS_LABELS,
  type CorrectiveAction,
  type CorrectiveActionInput,
  type CorrectiveActionStatus,
  type DelayReason,
  type DelayReasonCategory,
  type DelayReasonInput,
} from '@/lib/review/types';
import { DelayBadge, inputCls } from './shared';

interface Props {
  phase: PhaseView;
  base: CompareBase;
  canEdit: boolean;
  busy: boolean;
  onSaveCa: (caId: string | null, input: CorrectiveActionInput) => Promise<boolean>;
  onDeleteCa: (ca: CorrectiveAction) => Promise<boolean>;
  onConvertCa: (ca: CorrectiveAction) => Promise<boolean>;
  /** 這個階段底下可以掛 F/A 的任務（最底層任務；階段沒有子任務時就是階段本身） */
  faTasks: TaskRow[];
  onSaveFa: (reasonId: string | null, input: DelayReasonInput) => Promise<boolean>;
  onDeleteFa: (reason: DelayReason) => Promise<boolean>;
}

const STATUS_CLS: Record<CorrectiveActionStatus, string> = {
  open: 'bg-slate-100 text-slate-700 border-slate-200',
  in_progress: 'bg-blue-50 text-blue-700 border-blue-200',
  done: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  cancelled: 'bg-slate-50 text-slate-400 border-slate-200 line-through',
};

function ChangeChips({ phase, base }: { phase: PhaseView; base: CompareBase }) {
  const c = phase.change;
  if (!c) return <span className="text-[11px] text-slate-400">尚無上次檢討</span>;
  const chips: { text: string; cls: string }[] = [];
  if (base === 'baseline' && c.delta !== null) {
    chips.push(
      c.delta === 0
        ? { text: `與上次相同（${c.prevDelayDays} 天）`, cls: 'bg-slate-100 text-slate-600' }
        : { text: `延遲 ${signed(c.delta)} 天（上次 ${c.prevDelayDays}）`, cls: c.delta > 0 ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-700' },
    );
  }
  if (c.prevDelayDays === null && phase.row.delayDays !== null) chips.push({ text: '上次無此階段資料', cls: 'bg-slate-100 text-slate-600' });
  if (c.newFa.length) chips.push({ text: `新增 F/A ${c.newFa.length} 條`, cls: 'bg-amber-50 text-amber-800' });
  if (c.removedFa.length) chips.push({ text: `移除 F/A ${c.removedFa.length} 條`, cls: 'bg-slate-100 text-slate-600' });
  if (c.newCa.length) chips.push({ text: `新增 C/A ${c.newCa.length} 條`, cls: 'bg-blue-50 text-blue-700' });
  if (c.completedCa.length) chips.push({ text: `C/A 已完成 ${c.completedCa.length} 條`, cls: 'bg-emerald-50 text-emerald-700' });
  return (
    <div className="flex flex-wrap justify-end gap-1">
      {chips.map((x) => (
        <span key={x.text} className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${x.cls}`}>
          {x.text}
        </span>
      ))}
    </div>
  );
}

function CaForm({
  initial,
  phaseTaskId,
  busy,
  onCancel,
  onSubmit,
}: {
  initial?: CorrectiveAction;
  phaseTaskId: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (input: CorrectiveActionInput) => Promise<boolean>;
}) {
  const [description, setDescription] = useState(initial?.description ?? '');
  const [owner, setOwner] = useState(initial?.owner ?? '');
  const [dueDate, setDueDate] = useState(initial?.dueDate ?? '');
  const [status, setStatus] = useState<CorrectiveActionStatus>(initial?.status ?? 'open');
  const linked = !!initial?.actionItemId;
  return (
    <form
      className="space-y-2 rounded-md border border-blue-200 bg-blue-50/40 p-2 print:hidden"
      onSubmit={async (e) => {
        e.preventDefault();
        const ok = await onSubmit({ phaseTaskId, description, owner, dueDate: dueDate || null, status });
        if (ok) onCancel();
      }}
    >
      <textarea
        className={`${inputCls} h-16 py-1`}
        placeholder="對策內容（例：安裝前先確認現場環境）"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        maxLength={500}
        required
      />
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        <input className={inputCls} placeholder="負責人（例：PMO）" value={owner} onChange={(e) => setOwner(e.target.value)} maxLength={100} />
        <input className={inputCls} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} aria-label="期限" />
        <select
          className={inputCls}
          value={status}
          onChange={(e) => setStatus(e.target.value as CorrectiveActionStatus)}
          disabled={linked}
          aria-label="狀態"
          title={linked ? '已轉成待辦，狀態跟著待辦' : undefined}
        >
          {(Object.keys(CA_STATUS_LABELS) as CorrectiveActionStatus[]).map((s) => (
            <option key={s} value={s}>
              {CA_STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" size="sm" disabled={busy}>
          {initial ? '儲存' : '新增 C/A'}
        </Button>
      </div>
    </form>
  );
}

function FaRowButtons({ busy, label, onEdit, onDelete }: { busy: boolean; label: string; onEdit: () => void; onDelete: () => void }) {
  return (
    <span className="flex shrink-0 items-center gap-2 pt-0.5 print:hidden">
      <button type="button" disabled={busy} className="text-slate-500 hover:text-slate-800" onClick={onEdit} aria-label="編輯 F/A">
        <Pencil className="h-3 w-3" />
      </button>
      <button
        type="button"
        disabled={busy}
        className="text-slate-400 hover:text-red-600"
        aria-label="刪除 F/A"
        onClick={() => {
          if (window.confirm(`確定刪除這筆 F/A？\n${label}`)) onDelete();
        }}
      >
        <Trash2 className="h-3 w-3" />
      </button>
    </span>
  );
}

/** 預設任務：延誤最多且尚未完成 → 最後一個延誤的任務 → 第一個任務（階段沒有子任務時就是階段本身） */
function defaultFaTaskId(faTasks: TaskRow[]): string {
  const late = faTasks.filter((r) => (r.delayDays ?? 0) > 0);
  const openLate = late.filter((r) => !r.done).sort((a, b) => (b.delayDays ?? 0) - (a.delayDays ?? 0))[0];
  return (openLate ?? late[late.length - 1] ?? faTasks[0])?.task.id ?? '';
}

/** 階段卡上的 F/A 表單：和實際進度頁存的是同一筆資料（同一個 server action、同一套檢查） */

/** F/A 表單上方的提示：被推遲的天數不用填，只說明自身延誤 */
function OwnDelayHint({ pushedDays, pushedBy, ownDays }: { pushedDays: number; pushedBy: string | null; ownDays: number }) {
  if (pushedDays <= 0) return null;
  return (
    <p className="rounded bg-white/70 px-2 py-1 text-[11px] leading-snug text-slate-600">
      只需說明<b>自身延誤 {ownDays} 天</b>；被{pushedBy ? `「${pushedBy}」` : '前面任務'}推遲的 {pushedDays} 天不用填 F/A。
      被推遲之後為了配合現場（例如等待停線排程）多等的時間屬於自身延誤，請照實填寫。
    </p>
  );
}

function PhaseFaForm({
  initial,
  faTasks,
  defaultDays = 0,
  hint,
  busy,
  onCancel,
  onSubmit,
}: {
  initial?: DelayReason;
  faTasks: TaskRow[];
  defaultDays?: number;
  hint?: React.ReactNode;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (input: DelayReasonInput) => Promise<boolean>;
}) {
  const [taskId, setTaskId] = useState(initial?.taskId ?? defaultFaTaskId(faTasks));
  const [category, setCategory] = useState<DelayReasonCategory>(initial?.category ?? DELAY_REASON_CATEGORIES[0]);
  const [description, setDescription] = useState(initial?.description ?? '');
  const [days, setDays] = useState(String(initial?.days ?? defaultDays));
  return (
    <form
      className="space-y-2 rounded-md border border-blue-200 bg-blue-50/40 p-2 print:hidden"
      onSubmit={async (e) => {
        e.preventDefault();
        const ok = await onSubmit({ taskId, category, description, days: Math.round(Number(days) || 0) });
        if (ok) onCancel();
      }}
    >
      {hint}
      {faTasks.length > 1 && (
        <select className={inputCls} value={taskId} onChange={(e) => setTaskId(e.target.value)} aria-label="延誤的任務">
          {faTasks.map((r) => (
            <option key={r.task.id} value={r.task.id}>
              {r.task.wbs} {r.task.name}
              {(r.delayDays ?? 0) > 0 ? `（延誤 ${r.delayDays} 天）` : ''}
              {r.done ? '・已完成' : ''}
            </option>
          ))}
        </select>
      )}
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
        aria-label="原因說明"
      />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" size="sm" disabled={busy || !taskId}>
          {initial ? '儲存' : '新增 F/A'}
        </Button>
      </div>
    </form>
  );
}

export function PhaseCard({ phase, base, canEdit, busy, onSaveCa, onDeleteCa, onConvertCa, faTasks, onSaveFa, onDeleteFa }: Props) {
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [faAdding, setFaAdding] = useState(false);
  const [faEditingId, setFaEditingId] = useState<string | null>(null);
  const taskName = (id: string) => faTasks.find((r) => r.task.id === id)?.task.name ?? '';
  const { row, fa, faTotal, unexplainedDays, ca, change, pushedDays, pushedBy, ownDelayDays } = phase;

  const headline =
    base === 'lastReview' ? (
      change?.delta != null ? (
        <span className={`text-2xl font-extrabold ${change.delta > 0 ? 'text-red-600' : change.delta < 0 ? 'text-emerald-600' : 'text-slate-700'}`}>
          比上次 {signed(change.delta)} 天
        </span>
      ) : (
        <span className="text-lg font-bold text-slate-400">無上次檢討可比</span>
      )
    ) : (
      <DelayBadge days={row.delayDays} size="lg" />
    );

  return (
    <div className="flex flex-col rounded-xl border border-slate-200 bg-white p-3 shadow-sm break-inside-avoid print:shadow-none">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs text-slate-500">{row.task.wbs}</div>
          <h3 className="truncate text-base font-bold text-slate-900">{row.task.name}</h3>
        </div>
        <div className="max-w-[60%]">
          <ChangeChips phase={phase} base={base} />
        </div>
      </div>

      <div className="mt-1">{headline}</div>
      {pushedDays > 0 && (
        <div className="text-xs font-semibold text-slate-600" title="被前面階段推遲的天數不用 F/A 說明，只說明自身延誤">
          延誤 +{(ownDelayDays ?? 0) + pushedDays} 天＝被{pushedBy ? <>「{pushedBy}」</> : '前面任務'}推遲 <b>{pushedDays}</b> 天＋自身 <b>{ownDelayDays ?? 0}</b> 天
        </div>
      )}
      {row.addedAfterBaseline && <div className="text-xs font-semibold text-slate-500">開案版本之後新增的階段，不計延誤</div>}
      <div className="text-xs text-slate-500">
        {base === 'lastReview' && row.delayDays !== null && <span className="mr-2">累計 vs 開案版本：<DelayBadge days={row.delayDays} size="sm" /></span>}
        原定完成 {fmtDate(row.baseline?.finish)} → {row.done ? '實際' : '預估'} {fmtDate(row.current.finish)}
      </div>

      {/* F/A */}
      <div className="mt-3">
        <div className="flex items-baseline justify-between gap-2">
          <h4 className="text-sm font-bold text-slate-800">F/A 延誤原因</h4>
          <span className="flex items-baseline gap-2">
            {fa.length > 0 && <span className="text-xs text-slate-500">合計 {faTotal} 天</span>}
            {canEdit && !faAdding && faTasks.length > 0 && (
              <button
                type="button"
                className="flex items-center gap-0.5 text-xs text-blue-700 hover:underline print:hidden"
                onClick={() => {
                  setFaAdding(true);
                  setFaEditingId(null);
                }}
              >
                <Plus className="h-3 w-3" /> 新增
              </button>
            )}
          </span>
        </div>
        {fa.length === 0 && !faAdding ? (
          <p className="text-xs text-slate-400">（無）</p>
        ) : (
          <ul className="mt-1 space-y-1">
            {fa.map((g) => {
              const isNew = change?.newFa.some((n) => n.key === g.key);
              // 同一原因掛在多個任務時合併成一行顯示；編輯／刪除則逐筆列在下面
              const single = g.reasons.length === 1 ? g.reasons[0] : null;
              if (single && faEditingId === single.id) {
                return (
                  <li key={g.key}>
                    <PhaseFaForm
                      hint={<OwnDelayHint pushedDays={pushedDays} pushedBy={pushedBy} ownDays={ownDelayDays ?? 0} />}
                      initial={single}
                      faTasks={faTasks}
                      busy={busy}
                      onCancel={() => setFaEditingId(null)}
                      onSubmit={(input) => onSaveFa(single.id, input)}
                    />
                  </li>
                );
              }
              return (
                <li key={g.key} className="text-sm leading-snug">
                  <div className="flex items-start gap-1">
                    <span className="min-w-0 flex-1">
                      <span className="mr-1 rounded bg-slate-100 px-1 text-[11px] text-slate-600">{g.category}</span>
                      {g.description}
                      <span className={`ml-1 font-semibold ${g.parallel ? 'text-slate-400 line-through' : 'text-red-700'}`}>（{g.days} D）</span>
                      {g.parallel && (
                        <span
                          className="ml-1 rounded bg-slate-100 px-1 text-[10px] font-semibold text-slate-500"
                          title="這條原因寫在並行的任務上，該任務沒有決定階段完成日，不計入「尚有 N 天未說明」"
                        >
                          並行，未影響完工
                        </span>
                      )}
                      {isNew && <span className="ml-1 rounded bg-amber-100 px-1 text-[10px] font-bold text-amber-800">新</span>}
                      {g.taskNames.length > 0 && <span className="ml-1 text-[11px] text-slate-400">— {g.taskNames.join('、')}</span>}
                    </span>
                    {canEdit && single && (
                      <FaRowButtons
                        busy={busy}
                        label={single.description}
                        onEdit={() => {
                          setFaEditingId(single.id);
                          setFaAdding(false);
                        }}
                        onDelete={() => onDeleteFa(single)}
                      />
                    )}
                  </div>
                  {canEdit && !single && (
                    <ul className="ml-3 mt-0.5 space-y-0.5 border-l border-slate-200 pl-2 print:hidden">
                      {g.reasons.map((r) =>
                        faEditingId === r.id ? (
                          <li key={r.id}>
                            <PhaseFaForm
                              hint={<OwnDelayHint pushedDays={pushedDays} pushedBy={pushedBy} ownDays={ownDelayDays ?? 0} />}
                              initial={r}
                              faTasks={faTasks}
                              busy={busy}
                              onCancel={() => setFaEditingId(null)}
                              onSubmit={(input) => onSaveFa(r.id, input)}
                            />
                          </li>
                        ) : (
                          <li key={r.id} className="flex items-center gap-1 text-[11px] text-slate-500">
                            <span className="min-w-0 flex-1">
                              {taskName(r.taskId) || '（任務）'}：{r.days} 天
                            </span>
                            <FaRowButtons
                              busy={busy}
                              label={`${r.description}（${taskName(r.taskId)}）`}
                              onEdit={() => {
                                setFaEditingId(r.id);
                                setFaAdding(false);
                              }}
                              onDelete={() => onDeleteFa(r)}
                            />
                          </li>
                        ),
                      )}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {faAdding && (
          <div className="mt-2">
            <PhaseFaForm
              hint={<OwnDelayHint pushedDays={pushedDays} pushedBy={pushedBy} ownDays={ownDelayDays ?? 0} />}
              faTasks={faTasks}
              busy={busy}
              defaultDays={unexplainedDays !== null && unexplainedDays > 0 ? unexplainedDays : 0}
              onCancel={() => setFaAdding(false)}
              onSubmit={(input) => onSaveFa(null, input)}
            />
          </div>
        )}
        {unexplainedDays !== null && unexplainedDays !== 0 && (
          <div
            className={`mt-1.5 flex items-start gap-1 rounded px-2 py-1 text-xs ${
              unexplainedDays > 0 ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-600'
            }`}
          >
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
            {unexplainedDays > 0 ? (
              <span>
                尚有 <b>{unexplainedDays}</b> 天未說明原因
                {pushedDays > 0 && FA_COVERS === 'own' ? `（只算自身延誤；被推遲的 ${pushedDays} 天不用說明）` : ''}
              </span>
            ) : (
              <span>
                F/A 合計比{pushedDays > 0 && FA_COVERS === 'own' ? '自身延誤' : '延遲天數'}多 <b>{-unexplainedDays}</b> 天，請確認天數
              </span>
            )}
          </div>
        )}
      </div>

      {/* C/A */}
      <div className="mt-3 flex-1">
        <div className="flex items-baseline justify-between">
          <h4 className="text-sm font-bold text-slate-800">C/A 對策</h4>
          {canEdit && !adding && (
            <button type="button" className="flex items-center gap-0.5 text-xs text-blue-700 hover:underline print:hidden" onClick={() => setAdding(true)}>
              <Plus className="h-3 w-3" /> 新增
            </button>
          )}
        </div>
        {ca.length === 0 && !adding && <p className="text-xs text-slate-400">（無）</p>}
        <ul className="mt-1 space-y-1.5">
          {ca.map((c) =>
            editingId === c.id ? (
              <li key={c.id}>
                <CaForm initial={c} phaseTaskId={row.task.id} busy={busy} onCancel={() => setEditingId(null)} onSubmit={(input) => onSaveCa(c.id, input)} />
              </li>
            ) : (
              <li key={c.id} className="text-sm leading-snug">
                <div>
                  {c.description}
                  {c.owner && <span className="font-semibold text-slate-700">，{c.owner}</span>}
                  {change?.newCa.some((n) => n.id === c.id) && (
                    <span className="ml-1 rounded bg-blue-100 px-1 text-[10px] font-bold text-blue-800">新</span>
                  )}
                </div>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                  <span className={`rounded border px-1 ${STATUS_CLS[c.status]}`}>{CA_STATUS_LABELS[c.status]}</span>
                  <span>期限 {fmtDate(c.dueDate)}</span>
                  {c.actionItemId && <span className="text-emerald-700">✓ 已轉待辦</span>}
                  {canEdit && (
                    <span className="ml-auto flex items-center gap-2 print:hidden">
                      {!c.actionItemId && (
                        <button type="button" disabled={busy} className="flex items-center gap-0.5 text-blue-700 hover:underline" onClick={() => onConvertCa(c)}>
                          <ListTodo className="h-3 w-3" />轉成待辦
                        </button>
                      )}
                      <button type="button" disabled={busy} className="text-slate-500 hover:text-slate-800" onClick={() => setEditingId(c.id)} aria-label="編輯">
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        className="text-slate-400 hover:text-red-600"
                        aria-label="刪除"
                        onClick={() => {
                          if (window.confirm(`確定刪除這筆 C/A？\n${c.description}`)) onDeleteCa(c);
                        }}
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </span>
                  )}
                </div>
              </li>
            ),
          )}
        </ul>
        {adding && (
          <div className="mt-2">
            <CaForm phaseTaskId={row.task.id} busy={busy} onCancel={() => setAdding(false)} onSubmit={(input) => onSaveCa(null, input)} />
          </div>
        )}
      </div>
    </div>
  );
}
