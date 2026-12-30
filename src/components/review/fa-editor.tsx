'use client';

import { useMemo, useState } from 'react';
import { CalendarRange, CheckCircle2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { DELAY_REASON_CATEGORIES } from '@/lib/phase-constants';
import type { TaskRow } from '@/lib/review/calc';
import { fmtDate } from '@/lib/review/dates';
import {
  calcEndDateFromDays,
  calcRangeDays,
  calcStartDateFromDays,
  computeFaCategoryBreakdown,
  formatFaDescriptionWithRange,
  latestRangeEndDate,
  parseFaDateRange,
  suggestNextStartDate,
} from '@/lib/review/fa-breakdown';
import type { DateStr, DelayReason, DelayReasonCategory, DelayReasonInput } from '@/lib/review/types';
import { inputCls } from './shared';

const CATEGORY_BAR_COLORS: Record<string, { bar: string; dot: string }> = {
  客戶端: { bar: 'bg-amber-500', dot: 'bg-amber-500' },
  '廠商/供應商': { bar: 'bg-blue-500', dot: 'bg-blue-500' },
  內部作業: { bar: 'bg-purple-500', dot: 'bg-purple-500' },
  需求變更: { bar: 'bg-rose-500', dot: 'bg-rose-500' },
  外部環境: { bar: 'bg-teal-500', dot: 'bg-teal-500' },
  其他: { bar: 'bg-slate-400', dot: 'bg-slate-400' },
};

function colorOf(cat: string) {
  return CATEGORY_BAR_COLORS[cat] ?? { bar: 'bg-slate-400', dot: 'bg-slate-400' };
}

/** 責任歸屬占比堆疊條＋小計（任務卡／階段卡共用） */
export function FaAllocationBar({
  items,
  targetDays,
}: {
  items: { category: string; days: number }[];
  targetDays: number;
}) {
  const summary = useMemo(() => computeFaCategoryBreakdown(items, targetDays), [items, targetDays]);
  if (summary.slices.length === 0) return null;
  // 只有單一分類且沒有多筆／超額／缺口，仍顯示簡潔小計，幫助一眼辨識責任占比
  const denom = Math.max(summary.targetDays, summary.allocatedDays, 1);

  return (
    <div className="my-1.5 rounded-md border border-slate-100 bg-slate-50/80 px-2 py-1.5">
      <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-200/80">
        {summary.slices.map((s) => (
          <div
            key={s.category}
            className={`${colorOf(s.category).bar} transition-all`}
            style={{ width: `${(s.days / denom) * 100}%` }}
            title={`${s.category}：${s.days} 天（${s.pct}%）`}
          />
        ))}
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-600">
        {summary.slices.map((s) => (
          <span key={s.category} className="inline-flex items-center gap-1">
            <span className={`inline-block h-2 w-2 rounded-full ${colorOf(s.category).dot}`} />
            <span>
              {s.category} <b>{s.days}D</b>
              {summary.targetDays > 0 && <span className="text-slate-400"> ({s.pct}%)</span>}
            </span>
          </span>
        ))}
        {summary.targetDays > 0 && summary.remainingDays === 0 && summary.overDays === 0 && (
          <span className="ml-auto inline-flex items-center gap-0.5 font-semibold text-emerald-700">
            <CheckCircle2 className="h-3 w-3" />
            已配平 {summary.targetDays} 天
          </span>
        )}
        {summary.remainingDays > 0 && (
          <span className="ml-auto font-semibold text-amber-700">未分配 {summary.remainingDays} 天</span>
        )}
        {summary.overDays > 0 && (
          <span className="ml-auto font-semibold text-red-600">超出 {summary.overDays} 天</span>
        )}
      </div>
    </div>
  );
}

/** 預設任務：延誤最多且尚未完成 → 最後一個延誤的任務 → 第一個任務 */
function defaultFaTaskId(faTasks: TaskRow[]): string {
  const late = faTasks.filter((r) => (r.delayDays ?? 0) > 0);
  const openLate = late.filter((r) => !r.done).sort((a, b) => (b.delayDays ?? 0) - (a.delayDays ?? 0))[0];
  return (openLate ?? late[late.length - 1] ?? faTasks[0])?.task.id ?? '';
}

export interface FaDetailFormProps {
  /** 單一任務模式傳 taskId；階段卡多任務模式傳 faTasks */
  taskId?: string;
  faTasks?: TaskRow[];
  /** 目前任務（或階段）的既有 F/A，用來自動接續日期與提供「從既有紀錄拆出」選項 */
  existingReasons: DelayReason[];
  /** 編輯既有 F/A 時傳入 */
  initial?: DelayReason;
  /** 建議起始日參考（開案原定完成日） */
  baselineFinish?: DateStr | null;
  /** 實際開始日（退回參考） */
  actualStart?: DateStr | null;
  /** 目前延誤截止日（供一鍵填入結束日） */
  currentFinish?: DateStr | null;
  /** 自身延誤總天數（用於計算剩餘天數與超額拆帳提示） */
  ownDelayDays?: number;
  /** 新增時預設天數（未選日期前） */
  defaultDays?: number;
  hint?: React.ReactNode;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (input: DelayReasonInput) => Promise<boolean>;
  /** 選用：勾選「從既有 F/A 扣除本次天數」時呼叫，先更新既有那筆再新增本筆 */
  onDeductExisting?: (existing: DelayReason, newDays: number) => Promise<boolean>;
}

/**
 * 支援「起訖日期自動計算天數」與「多段拆帳」的 F/A 表單（實際進度頁與檢討頁共用）。
 */
export function FaDetailForm({
  taskId: fixedTaskId,
  faTasks,
  existingReasons,
  initial,
  baselineFinish,
  actualStart,
  currentFinish,
  ownDelayDays = 0,
  defaultDays = 0,
  hint,
  busy,
  onCancel,
  onSubmit,
  onDeductExisting,
}: FaDetailFormProps) {
  const [selectedTaskId, setSelectedTaskId] = useState(
    initial?.taskId ?? fixedTaskId ?? (faTasks ? defaultFaTaskId(faTasks) : ''),
  );
  const activeTaskId = fixedTaskId ?? selectedTaskId;
  const activeRow = useMemo(
    () => (faTasks ? faTasks.find((r) => r.task.id === activeTaskId) : undefined),
    [faTasks, activeTaskId],
  );

  const effBaselineFinish = baselineFinish ?? activeRow?.baseline?.finish ?? null;
  const effActualStart = actualStart ?? activeRow?.task.actualStart ?? null;
  const effCurrentFinish = currentFinish ?? activeRow?.current.finish ?? null;

  const taskReasons = useMemo(
    () => existingReasons.filter((r) => r.taskId === activeTaskId),
    [existingReasons, activeTaskId],
  );
  const otherReasons = useMemo(
    () => (initial ? taskReasons.filter((r) => r.id !== initial.id) : taskReasons),
    [taskReasons, initial],
  );
  const otherTotal = useMemo(() => otherReasons.reduce((s, r) => s + r.days, 0), [otherReasons]);
  const lastEnd = useMemo(() => latestRangeEndDate(otherReasons), [otherReasons]);

  const parsedInit = useMemo(() => parseFaDateRange(initial?.description ?? ''), [initial?.description]);
  type DateCalcMode = 'days' | 'end' | 'start';
  const [calcMode, setCalcMode] = useState<DateCalcMode>('days');
  const [category, setCategory] = useState<DelayReasonCategory>(initial?.category ?? DELAY_REASON_CATEGORIES[0]);
  const [startDate, setStartDate] = useState<string>(
    initial ? (parsedInit.start ?? '') : suggestNextStartDate(taskReasons, effBaselineFinish, effActualStart),
  );
  const [endDate, setEndDate] = useState<string>(initial ? (parsedInit.end ?? '') : '');
  const [description, setDescription] = useState<string>(initial ? parsedInit.text : '');
  const [days, setDays] = useState<string>(String(initial?.days ?? defaultDays));

  // 自動計算日期區間天數
  const rangeDays = useMemo(() => calcRangeDays(startDate, endDate), [startDate, endDate]);
  const rangeInvalid = rangeDays !== null && rangeDays < 0;

  const parseNonNegDays = (raw: string): number | null => {
    if (raw.trim() === '') return null;
    const n = Math.round(Number(raw));
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  const applyDates = (nextStart: string, nextEnd: string, mode: DateCalcMode = calcMode) => {
    setStartDate(nextStart);
    setEndDate(nextEnd);
    const dNum = parseNonNegDays(days);
    if (mode === 'days') {
      const computed = calcRangeDays(nextStart, nextEnd);
      if (computed !== null && computed >= 0) setDays(String(computed));
    } else if (mode === 'end') {
      if (dNum !== null) {
        const computedEnd = calcEndDateFromDays(nextStart, dNum);
        if (computedEnd) setEndDate(computedEnd);
      }
    } else if (mode === 'start') {
      if (dNum !== null) {
        const computedStart = calcStartDateFromDays(nextEnd, dNum);
        if (computedStart) setStartDate(computedStart);
      }
    }
  };

  const handleDaysChange = (nextDaysRaw: string) => {
    setDays(nextDaysRaw);
    const dNum = parseNonNegDays(nextDaysRaw);
    if (dNum === null) return;
    if (calcMode === 'end' && startDate) {
      const computedEnd = calcEndDateFromDays(startDate, dNum);
      if (computedEnd) setEndDate(computedEnd);
    } else if (calcMode === 'start' && endDate) {
      const computedStart = calcStartDateFromDays(endDate, dNum);
      if (computedStart) setStartDate(computedStart);
    }
  };

  const switchCalcMode = (nextMode: DateCalcMode) => {
    setCalcMode(nextMode);
    const dNum = parseNonNegDays(days);
    if (nextMode === 'days') {
      const computed = calcRangeDays(startDate, endDate);
      if (computed !== null && computed >= 0) setDays(String(computed));
    } else if (nextMode === 'end' && startDate && dNum !== null) {
      const computedEnd = calcEndDateFromDays(startDate, dNum);
      if (computedEnd) setEndDate(computedEnd);
    } else if (nextMode === 'start' && endDate && dNum !== null) {
      const computedStart = calcStartDateFromDays(endDate, dNum);
      if (computedStart) setStartDate(computedStart);
    }
  };

  const parsedDays = Math.max(0, Math.round(Number(days) || 0));
  const remainingForThis = ownDelayDays > 0 ? Math.max(0, ownDelayDays - otherTotal) : null;

  // 若為新增模式且會超出自身延誤，找出同任務中天數最大且足以扣除的既有 F/A（方便一鍵拆帳）
  const deductCandidate = useMemo(() => {
    if (initial || !onDeductExisting || parsedDays <= 0 || ownDelayDays <= 0) return null;
    if (otherTotal + parsedDays <= ownDelayDays) return null;
    const sorted = [...otherReasons].filter((r) => r.days >= parsedDays).sort((a, b) => b.days - a.days);
    return sorted[0] ?? null;
  }, [initial, onDeductExisting, parsedDays, ownDelayDays, otherTotal, otherReasons]);

  const [deductEnabled, setDeductEnabled] = useState(false);

  return (
    <form
      className="space-y-2 rounded-md border border-blue-200 bg-blue-50/40 p-2.5 print:hidden"
      onSubmit={async (e) => {
        e.preventDefault();
        if (rangeInvalid) return;
        const fullDesc = formatFaDescriptionWithRange(description, startDate, endDate);
        if (deductCandidate && deductEnabled && onDeductExisting) {
          const reduced = Math.max(0, deductCandidate.days - parsedDays);
          const deductedOk = await onDeductExisting(deductCandidate, reduced);
          if (!deductedOk) return;
        }
        const ok = await onSubmit({
          taskId: activeTaskId,
          category,
          description: fullDesc,
          days: parsedDays,
        });
        if (ok) onCancel();
      }}
    >
      {hint}

      {faTasks && faTasks.length > 1 && (
        <select
          className={inputCls}
          value={activeTaskId}
          onChange={(e) => setSelectedTaskId(e.target.value)}
          aria-label="延誤的任務"
        >
          {faTasks.map((r) => (
            <option key={r.task.id} value={r.task.id}>
              {r.task.wbs} {r.task.name}
              {(r.delayDays ?? 0) > 0 ? `（延誤 ${r.delayDays} 天）` : ''}
              {r.done ? '・已完成' : ''}
            </option>
          ))}
        </select>
      )}

      {/* 日期區間三向計算（起＋迄→算天數 / 起＋天數→算迄日 / 迄＋天數→算起日） */}
      <div className="rounded border border-blue-100 bg-white/80 p-2">
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1.5 text-[11px] font-semibold text-slate-600">
          <span className="inline-flex items-center gap-1">
            <CalendarRange className="h-3.5 w-3.5 text-blue-600" />
            <span>事件起訖日期</span>
          </span>
          <div className="inline-flex items-center rounded border border-slate-200 bg-slate-50 p-0.5 text-[11px]" role="group" aria-label="日期計算模式">
            {(
              [
                ['days', '算天數', '填起始日＋結束日 → 自動算出天數'],
                ['end', '算迄日', '填起始日＋天數 → 自動算出結束日'],
                ['start', '算起日', '填結束日＋天數 → 自動算出起始日'],
              ] as const
            ).map(([m, lbl, tip]) => (
              <button
                key={m}
                type="button"
                title={tip}
                onClick={() => switchCalcMode(m)}
                className={`rounded px-1.5 py-0.5 font-semibold transition ${
                  calcMode === m ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-white'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-1.5">
          <div>
            <input
              className={`${inputCls} ${calcMode === 'start' ? 'border-blue-300 bg-blue-50/60 text-blue-800' : ''}`}
              type="date"
              value={startDate}
              readOnly={calcMode === 'start'}
              onChange={(e) => applyDates(e.target.value, endDate)}
              aria-label="事件起始日期"
            />
            {calcMode === 'start' && <div className="mt-0.5 text-[10px] font-semibold text-blue-700">依迄日－天數自動算出</div>}
          </div>
          <span className="text-xs text-slate-400">～</span>
          <div>
            <input
              className={`${inputCls} ${calcMode === 'end' ? 'border-blue-300 bg-blue-50/60 text-blue-800' : ''}`}
              type="date"
              value={endDate}
              readOnly={calcMode === 'end'}
              onChange={(e) => applyDates(startDate, e.target.value)}
              aria-label="事件結束日期"
            />
            {calcMode === 'end' && <div className="mt-0.5 text-[10px] font-semibold text-blue-700">依起日＋天數自動算出</div>}
          </div>
        </div>
        {rangeDays !== null && rangeDays >= 0 && (
          <div className="mt-1 text-[11px] font-semibold text-blue-700">
            區間合計：{rangeDays} 天
          </div>
        )}
        {rangeInvalid && (
          <p className="mt-1 text-[11px] font-semibold text-red-600">結束日期不可早於起始日期，請重新選擇。</p>
        )}
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px]">
          {lastEnd && startDate !== lastEnd && calcMode !== 'start' && (
            <button
              type="button"
              className="font-semibold text-blue-700 hover:underline"
              onClick={() => applyDates(lastEnd, endDate)}
            >
              起日接續上段（{fmtDate(lastEnd)}）
            </button>
          )}
          {effBaselineFinish && startDate !== effBaselineFinish && calcMode !== 'start' && (
            <button
              type="button"
              className="font-semibold text-slate-600 hover:text-blue-700 hover:underline"
              onClick={() => applyDates(effBaselineFinish, endDate)}
            >
              起日＝原定完工（{fmtDate(effBaselineFinish)}）
            </button>
          )}
          {effCurrentFinish && endDate !== effCurrentFinish && calcMode !== 'end' && (
            <button
              type="button"
              className="font-semibold text-blue-700 hover:underline"
              onClick={() => applyDates(startDate, effCurrentFinish)}
            >
              迄日＝目前截止（{fmtDate(effCurrentFinish)}）
            </button>
          )}
          {(startDate || endDate) && (
            <button
              type="button"
              className="ml-auto text-slate-400 hover:text-slate-600"
              onClick={() => {
                setStartDate('');
                setEndDate('');
              }}
            >
              清除日期
            </button>
          )}
        </div>
      </div>

      {/* 責任分類 + 天數 */}
      <div className="grid grid-cols-[1fr_6rem] gap-2">
        <select
          className={inputCls}
          value={category}
          onChange={(e) => setCategory(e.target.value as DelayReasonCategory)}
          aria-label="分類"
        >
          {DELAY_REASON_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
        <div className="relative">
          <input
            className={`${inputCls} pr-6`}
            type="number"
            inputMode="numeric"
            min={0}
            value={days}
            onChange={(e) => handleDaysChange(e.target.value)}
            aria-label="天數"
            placeholder="天數"
          />
          <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-xs text-slate-400">天</span>
        </div>
      </div>

      {remainingForThis !== null && remainingForThis > 0 && String(remainingForThis) !== days && (
        <button
          type="button"
          className="text-xs font-semibold text-blue-700 hover:underline"
          onClick={() => handleDaysChange(String(remainingForThis))}
        >
          帶入剩餘未說明天數：{remainingForThis} 天
        </button>
      )}

      {/* 若新增會超額，提供一鍵從既有大筆 F/A 自動扣減拆分 */}
      {deductCandidate && (
        <label className="flex cursor-pointer items-start gap-2 rounded border border-amber-200 bg-amber-50 px-2 py-1.5 text-xs text-amber-900">
          <input
            type="checkbox"
            className="mt-0.5 h-3.5 w-3.5 rounded border-amber-400 text-blue-600"
            checked={deductEnabled}
            onChange={(e) => setDeductEnabled(e.target.checked)}
          />
          <span>
            同時從既有「<b>{deductCandidate.description.slice(0, 24)}{deductCandidate.description.length > 24 ? '…' : ''}</b>（{deductCandidate.days} D）」扣除{' '}
            <b>{parsedDays} 天</b>（改為 <b>{deductCandidate.days - parsedDays} 天</b>），維持總延誤 {ownDelayDays} 天不超額
          </span>
        </label>
      )}

      <input
        className={inputCls}
        placeholder="原因說明（例：意外撞擊停工／完成切割作業／安排廠商處理）"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        maxLength={460}
        required
        aria-label="原因說明"
      />
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
          取消
        </Button>
        <Button type="submit" size="sm" disabled={busy || !activeTaskId || rangeInvalid}>
          {initial ? '儲存' : deductCandidate && deductEnabled ? '拆分並新增' : '新增 F/A'}
        </Button>
      </div>
    </form>
  );
}
