'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CopyPlus,
  IndentDecrease,
  IndentIncrease,
  ListPlus,
  Lock,
  Plus,
  Save,
  Trash2,
  Undo2,
} from 'lucide-react';
import { useAdmin } from '@/components/admin-context';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { diffDays, fmtDate, isDateStr } from '@/lib/review/dates';
import { demoLockPlan, demoPublishPlan, demoSavePlanDraft } from '@/lib/review/demo-mutations';
import { canEditPlan, planEditPolicyText, type ReviewRole } from '@/lib/review/permissions';
import {
  PLAN_CONSTRAINT_LABELS,
  blankPlan,
  canIndent,
  canMoveDown,
  canMoveUp,
  canOutdent,
  copyPlan,
  deleteTask,
  duplicateBlock,
  ensureFreshKeys,
  indentTask,
  insertTask,
  isSummaryAt,
  moveTaskDown,
  moveTaskUp,
  outdentTask,
  parsePredecessors,
  planFromImportFile,
  planFromTemplate,
  predecessorText,
  samePlan,
  setPredecessors,
  subtreeEnd,
  updateTask,
  type PlanConstraint,
  type PlanCopySource,
  type PlanDoc,
} from '@/lib/review/plan';
import { lockPlanBaselineAction, publishPlanVersionAction, resetProjectScheduleAction, savePlanDraftAction } from '@/lib/review/plan-actions';
import { actualsFromTasks, calendarFromHolidays, runPlan, type CalendarHoliday, type PlanRowResult } from '@/lib/review/plan-engine';
import { CUSTOM_DEV_TEMPLATE_ID, DEFAULT_PLAN_TEMPLATE_ID, findPlanTemplate } from '@/lib/review/templates';
import type { DateStr, ProjectScheduleDataset, ReviewDataMode, ScheduleImportFile } from '@/lib/review/types';
import { PlanGantt } from './plan-gantt';
import { HolidayButton } from './holiday-button';
import { ProjectTabs } from './project-tabs';
import { BackLink, ModeBanner, ReviewPrintStyles, ReviewViewGate, inputCls, withDemo } from './shared';
import { VersionHistoryPanel } from './version-history-panel';
import { useReviewDataset } from './use-review-dataset';
import { isMspdiXml, mspdiToImportFile } from '@/lib/review/mspdi';
import { parseScheduleImport } from '@/lib/review/validate';

interface Props {
  initial: ProjectScheduleDataset;
  mode: ReviewDataMode;
  notice?: string;
  today: DateStr;
  holidays: CalendarHoliday[];
  copySources: PlanCopySource[];
  defaultStart: DateStr | null;
}

export function PlanClient(props: Props) {
  return (
    <ReviewViewGate mode={props.mode}>
      <PlanInner {...props} />
    </ReviewViewGate>
  );
}

const cellCls =
  'h-8 w-full rounded border border-transparent bg-transparent px-1.5 text-sm hover:border-slate-300 focus:border-blue-400 focus:bg-white focus:outline-none focus:ring-1 focus:ring-blue-300 disabled:hover:border-transparent';

/** 表格裡的文字格：Enter／離開時存，Esc 取消 */
function Cell({
  value,
  onCommit,
  disabled,
  className = '',
  placeholder,
  inputMode,
  ariaLabel,
}: {
  value: string;
  onCommit: (v: string) => boolean | void;
  disabled?: boolean;
  className?: string;
  placeholder?: string;
  inputMode?: 'numeric' | 'text';
  ariaLabel: string;
}) {
  const [v, setV] = useState(value);
  const cancel = useRef(false);
  useEffect(() => setV(value), [value]);
  return (
    <input
      aria-label={ariaLabel}
      value={v}
      disabled={disabled}
      placeholder={placeholder}
      inputMode={inputMode}
      className={`${cellCls} ${className}`}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
        if (e.key === 'Escape') {
          cancel.current = true;
          (e.target as HTMLInputElement).blur();
        }
      }}
      onBlur={() => {
        if (cancel.current) {
          cancel.current = false;
          setV(value);
          return;
        }
        if (v === value) return;
        const accepted = onCommit(v);
        if (accepted === false) setV(value);
      }}
    />
  );
}

function IconBtn({
  title,
  onClick,
  disabled,
  children,
  danger,
}: {
  title: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
      className={`rounded p-1 text-slate-500 hover:bg-slate-100 disabled:opacity-25 disabled:hover:bg-transparent ${
        danger ? 'hover:text-red-600' : 'hover:text-slate-900'
      }`}
    >
      {children}
    </button>
  );
}

/** 目前排程（從 JSON 匯入的）→ 匯入檔格式，給「從目前排程建立」用 */
function currentScheduleFile(ds: ProjectScheduleDataset): ScheduleImportFile {
  const uids = new Set(ds.tasks.map((t) => t.uid));
  return {
    format: 'ype-schedule',
    version: 1,
    tasks: ds.tasks.map((t) => ({
      id: t.uid,
      parentId: t.parentUid,
      wbs: t.wbs,
      name: t.name,
      outlineLevel: t.outlineLevel,
      isSummary: t.isSummary,
      durationDays: t.durationDays,
      start: t.start,
      finish: t.finish,
      actualStart: null,
      actualFinish: null,
      percent: 0,
      owner: t.owner || null,
    })),
    links: (ds.baseline?.snapshot.links ?? []).filter((l) => uids.has(l.predId) && uids.has(l.succId)),
  };
}

function earliestStart(ds: ProjectScheduleDataset): DateStr | null {
  return ds.tasks.map((t) => t.start).filter((d): d is string => !!d).sort()[0] ?? null;
}

type CreateKind = 'template' | 'copy' | 'blank' | 'current' | 'xml';

function CreatePanel({
  ds,
  today,
  defaultStart,
  copySources,
  canEdit,
  onCreate,
}: {
  ds: ProjectScheduleDataset;
  today: DateStr;
  defaultStart: DateStr | null;
  copySources: PlanCopySource[];
  canEdit: boolean;
  onCreate: (doc: PlanDoc) => void;
}) {
  const hasCurrent = ds.tasks.length > 0;
  const [kind, setKind] = useState<CreateKind>(hasCurrent ? 'current' : 'template');
  const [start, setStart] = useState<string>(defaultStart ?? today);
  const [customDev, setCustomDev] = useState(false);
  const [tplOptions, setTplOptions] = useState<string[]>([]);
  const [lines, setLines] = useState(1);
  const [lineLabel, setLineLabel] = useState('產線');
  const tpl = findPlanTemplate(customDev ? CUSTOM_DEV_TEMPLATE_ID : DEFAULT_PLAN_TEMPLATE_ID);
  const [srcId, setSrcId] = useState(copySources[0]?.projectId ?? '');
  const [error, setError] = useState<string | null>(null);
  // 匯入 MS Project XML（或系統格式 JSON）
  const [importFile, setImportFile] = useState<ScheduleImportFile | null>(null);
  const [importName, setImportName] = useState('');
  const [importMsgs, setImportMsgs] = useState<{ errors: string[]; warnings: string[] }>({ errors: [], warnings: [] });

  const onPickImport = async (f: File) => {
    setImportName(f.name);
    setImportFile(null);
    const raw = await f.text();
    let errors: string[] = [];
    let warnings: string[] = [];
    let file: ScheduleImportFile | null = null;
    if (/\.xml$/i.test(f.name) || isMspdiXml(raw)) {
      const r = mspdiToImportFile(raw);
      warnings = r.warnings;
      if (r.ok && r.file) file = r.file;
      else errors = r.errors;
    } else {
      const c = parseScheduleImport(raw);
      if (c.ok) file = c.value;
      else errors = c.errors;
    }
    if (file) {
      const c = parseScheduleImport(JSON.stringify(file));
      if (c.ok) file = c.value;
      else {
        errors = c.errors;
        file = null;
      }
    }
    setImportMsgs({ errors, warnings });
    setImportFile(file);
    if (file) {
      const first = file.tasks.map((t) => t.start).filter((d): d is string => !!d && isDateStr(d)).sort()[0];
      if (first) setStart(first);
    }
  };

  useEffect(() => {
    if (kind === 'current') setStart(earliestStart(ds) ?? defaultStart ?? today);
  }, [kind, ds, defaultStart, today]);

  if (!canEdit) {
    return (
      <div className="mt-4 rounded-xl border border-dashed border-slate-300 p-8 text-center text-slate-600">
        <p className="font-semibold">這個專案還沒有計畫排程</p>
        <p className="mt-1 text-sm">計畫排程{planEditPolicyText()}。</p>
      </div>
    );
  }

  const create = () => {
    if (!isDateStr(start)) return setError('請填專案開始日');
    try {
      let doc: PlanDoc;
      if (kind === 'template') {
        if (!tpl) return setError('找不到範本');
        if (!Number.isInteger(lines) || lines < 1 || lines > 50) return setError('產線／廠區數請填 1～50');
        doc = planFromTemplate(tpl, start, { options: tplOptions, lines, lineLabel });
      } else if (kind === 'copy') {
        const src = copySources.find((s) => s.projectId === srcId);
        if (!src) return setError('請選要複製的專案');
        doc = copyPlan(src.plan, start, `複製：${src.label}`);
      } else if (kind === 'current') {
        doc = planFromImportFile(currentScheduleFile(ds), start, '目前排程');
      } else if (kind === 'xml') {
        if (!importFile) return setError('請先選擇 MS Project XML 檔');
        doc = planFromImportFile(importFile, start, `匯入：${importName}`, { withActuals: true });
      } else {
        doc = blankPlan(start);
      }
      // 專案已經有匯入的任務：新任務的代號不能和它們撞到（「從目前排程建立」沿用原代號，實際日期才對得上）
      if (kind !== 'current' && hasCurrent) doc = ensureFreshKeys(doc, ds.tasks.map((t) => t.uid));
      setError(null);
      onCreate(doc);
    } catch (e: any) {
      setError(e?.message || String(e));
    }
  };

  const opt = (k: CreateKind, title: string, desc: string, extra?: React.ReactNode, disabled?: boolean) => (
    <label
      className={`block rounded-lg border p-3 text-sm transition ${
        kind === k ? 'border-blue-400 bg-blue-50/60 ring-1 ring-blue-300' : 'border-slate-200 bg-white hover:border-slate-300'
      } ${disabled ? 'opacity-50' : 'cursor-pointer'}`}
    >
      <div className="flex items-start gap-2">
        <input type="radio" name="create-kind" className="mt-1" checked={kind === k} disabled={disabled} onChange={() => setKind(k)} />
        <div className="min-w-0 flex-1">
          <div className="font-bold text-slate-900">{title}</div>
          <div className="text-xs text-slate-600">{desc}</div>
          {kind === k && extra && <div className="mt-2">{extra}</div>}
        </div>
      </div>
    </label>
  );

  return (
    <div className="mt-4 rounded-xl border border-slate-200 bg-white p-4">
      <h2 className="text-base font-bold text-slate-900">建立計畫排程</h2>
      <p className="mt-0.5 text-sm text-slate-600">建立後可以改工期、前置任務、層級，日期會即時重算。確認後再「鎖定為開案版本」。</p>
      <div className="mt-3 grid gap-2 md:grid-cols-2">
        {hasCurrent &&
          opt('current', '從目前排程建立', '沿用這個專案已匯入的排程（任務、工期、相依），之後就在這裡維護。')}
        {opt(
          'template',
          '從公司標準範本建立',
          '預設 A 設備導入型；含客製開發／AI 改用 B 開發整合型。',
        )}
        {opt(
          'copy',
          '複製既有專案排程',
          copySources.length ? '複製別的專案的任務與相依，日期依新的開始日重算。' : '目前沒有其他專案的排程可以複製。',
          <select className={inputCls} value={srcId} onChange={(e) => setSrcId(e.target.value)} aria-label="要複製的專案">
            {copySources.map((s) => (
              <option key={s.projectId} value={s.projectId}>
                {s.label}（{s.plan.tasks.length} 個任務）
              </option>
            ))}
          </select>,
          !copySources.length,
        )}
        {opt('blank', '空白開始', '只有一列「專案開案」，自己一列一列加。')}
        {opt(
          'xml',
          '匯入 MS Project XML',
          '在 MS Project（或 ProjectLibre）選「另存新檔 → XML 格式」，匯入任務、工期與相依；已記錄的實際日期會在鎖定時帶入實際進度。',
          <div className="space-y-1.5">
            <input
              type="file"
              accept=".xml,.json,application/xml,text/xml,application/json"
              className={inputCls + ' py-1'}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void onPickImport(f);
              }}
              aria-label="選擇 MS Project XML 檔"
            />
            {importMsgs.errors.length > 0 && (
              <ul className="list-disc rounded bg-red-50 py-1.5 pl-5 pr-2 text-xs text-red-700">
                {importMsgs.errors.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            )}
            {importMsgs.warnings.length > 0 && (
              <ul className="list-disc rounded bg-amber-50 py-1.5 pl-5 pr-2 text-xs text-amber-800">
                {importMsgs.warnings.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            )}
            {importFile && (
              <p className="rounded bg-emerald-50 px-2 py-1 text-xs text-emerald-800">
                {importName}：{importFile.tasks.length} 個任務、{importFile.links.length} 條相依
                {(() => {
                  const n = importFile.tasks.filter((t) => !t.isSummary && (t.actualStart || t.actualFinish || t.percent > 0)).length;
                  return n > 0 ? `，${n} 個任務已有實際進度（鎖定時帶入）` : '';
                })()}
                。專案開始日已帶入檔案的最早日期，可再調整。
              </p>
            )}
          </div>,
        )}
      </div>
      {kind === 'template' && tpl && (
        <div className="mt-3 space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-sm">
          <div className="flex flex-wrap gap-x-5 gap-y-2">
            <label className="flex items-center gap-1.5">
              <input type="checkbox" checked={customDev} onChange={(e) => setCustomDev(e.target.checked)} />
              <span>含客製開發／AI（改用 B 開發整合型）</span>
            </label>
            {(tpl.options ?? []).map((o) => (
              <label key={o.id} className="flex items-center gap-1.5" title={o.description}>
                <input
                  type="checkbox"
                  checked={tplOptions.includes(o.id)}
                  onChange={(e) => setTplOptions((cur) => (e.target.checked ? [...cur, o.id] : cur.filter((x) => x !== o.id)))}
                />
                <span>{o.label}</span>
              </label>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span>每條</span>
            <select className={inputCls + ' w-24'} value={lineLabel} onChange={(e) => setLineLabel(e.target.value)} aria-label="產線或廠區">
              <option value="產線">產線</option>
              <option value="廠區">廠區</option>
            </select>
            <span>各自一段「安裝 → 測試 → 驗證 → 驗收」，共</span>
            <input
              type="number"
              min={1}
              max={50}
              className={inputCls + ' w-20'}
              value={lines}
              onChange={(e) => setLines(Number(e.target.value))}
              aria-label="產線或廠區數"
            />
            <span>{lineLabel}（之後也可以在表格按「複製此區塊」再加）</span>
          </div>
          <p className="text-xs text-slate-600">
            <b>{tpl.name}</b>：{tpl.description}
            {tpl.typicalDays && `（不含 POC、一條${lineLabel}時約 ${tpl.typicalDays} 個工作天）`}。工期是過去專案的中位數，備註欄有參考範圍。
          </p>
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <label className="text-sm">
          <span className="mb-1 block text-xs font-semibold text-slate-600">專案開始日</span>
          <input type="date" className={inputCls + ' w-44'} value={start} onChange={(e) => setStart(e.target.value)} />
        </label>
        <Button onClick={create}>
          <Plus className="mr-1 h-4 w-4" />
          建立
        </Button>
        {error && <span className="text-sm text-red-600">{error}</span>}
      </div>
    </div>
  );
}

function PlanInner({ initial, mode, notice, today, holidays, copySources, defaultStart }: Props) {
  const { ds, busy, run } = useReviewDataset(initial, mode);
  const { role, currentUser, isLoaded } = useAdmin();
  const pid = ds.project.id;
  const tableMissing = mode === 'live' && ds.plan === undefined;
  const canEdit =
    !tableMissing &&
    (mode === 'demo' ||
      (isLoaded &&
        canEditPlan(role as ReviewRole, ds.project.responsiblePm, {
          displayName: currentUser?.displayName,
          email: currentUser?.email,
          username: currentUser?.username,
        })));
  // 假日在「假日管理」改完後，當場換成新的假日重算（不重新整理整頁，避免沒存的修改不見）
  const [calHolidays, setCalHolidays] = useState<CalendarHoliday[]>(holidays);
  const calendar = useMemo(() => calendarFromHolidays(calHolidays), [calHolidays]);
  const locked = !!ds.baseline;
  const actuals = useMemo(() => (locked ? actualsFromTasks(ds.tasks) : undefined), [locked, ds.tasks]);
  const saved = ds.plan?.draft ?? null;
  const published = ds.plan?.published ?? null;

  const [doc, setDoc] = useState<PlanDoc | null>(saved);
  const [flash, setFlash] = useState<string | null>(null);
  useEffect(() => {
    // 存檔成功（或展示模式讀回先前的修改）→ 以存好的內容為準，清掉舊的錯誤訊息
    setDoc(ds.plan?.draft ?? null);
    setFlash(null);
  }, [ds.plan]);
  const [selected, setSelected] = useState<number | null>(null);
  const [lockOpen, setLockOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [reason, setReason] = useState('');

  const dirty = !!doc && !samePlan(doc, saved);
  const unpublished = locked && !!doc && !samePlan(doc, published);
  const result = useMemo(() => (doc ? runPlan(doc, calendar, actuals) : null), [doc, calendar, actuals]);
  const okRun = result && result.ok ? result : null;
  const badRows = result && !result.ok ? result.badRows : [];

  // 有沒存的修改 → 離開頁面前提醒
  useEffect(() => {
    if (!dirty) return;
    const h = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', h);
    return () => window.removeEventListener('beforeunload', h);
  }, [dirty]);

  /** 套用修改；會造成循環相依的修改直接擋下 */
  const apply = (next: PlanDoc): boolean => {
    const r = runPlan(next, calendar, actuals);
    if (!r.ok && r.cycle) {
      setFlash(`這個修改沒有套用：${r.message}`);
      return false;
    }
    setFlash(null);
    setDoc(next);
    return true;
  };

  const header = (
    <>
      <ReviewPrintStyles />
      <ModeBanner mode={mode} notice={notice} />
      <BackLink href={withDemo('/project-review', mode)} label="多專案總表" />
      <h1 className="mt-2 text-xl font-extrabold text-slate-900 sm:text-2xl">
        {ds.project.caseNumber && <span className="mr-2 text-slate-400">{ds.project.caseNumber}</span>}
        {ds.project.name}
      </h1>
      <ProjectTabs projectId={pid} active="plan" mode={mode} />
      <div className="mt-2 flex items-center justify-end gap-2 print:hidden">
        <span className="text-xs text-slate-500">工作日曆：週一～五，扣公司假日、加補班日</span>
        <HolidayButton
          mode={mode}
          onChanged={(list) => setCalHolidays(list.map((h) => ({ date: h.date, name: h.name, category: h.category })))}
        />
        {mode === 'live' && role === 'admin' && (ds.tasks.length > 0 || !!ds.baseline || !!ds.plan?.draft) && (
          <ResetScheduleButton
            busy={busy}
            projectLabel={`${ds.project.caseNumber ? ds.project.caseNumber + ' ' : ''}${ds.project.name}`}
            onConfirm={(text) =>
              run(
                () => resetProjectScheduleAction(pid, text),
                () => ({ success: false, message: '展示模式不支援清除' }),
              )
            }
          />
        )}
      </div>
    </>
  );

  if (tableMissing) {
    return (
      <div className="mx-auto max-w-[1800px]">
        {header}
        <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          計畫排程的資料表尚未建立，請先在 Supabase 執行 <code>supabase/migrations/create_sched_plan_tables.sql</code>。
          （可以先用展示模式試用：網址加上 <code>?demo=1</code>）
        </p>
      </div>
    );
  }

  const policyNote =
    mode === 'demo'
      ? `展示模式任何人都可以試用；正式資料的計畫排程${planEditPolicyText()}。`
      : canEdit
        ? null
        : `計畫排程${planEditPolicyText()}，你目前只能檢視。`;

  if (!doc) {
    return (
      <div className="mx-auto max-w-[1800px]">
        {header}
        {policyNote && <p className="mt-3 text-xs text-slate-500">{policyNote}</p>}
        <CreatePanel
          ds={ds}
          today={today}
          defaultStart={defaultStart}
          copySources={copySources}
          canEdit={canEdit}
          onCreate={(d) => {
            setFlash(null);
            setDoc(d);
          }}
        />
      </div>
    );
  }

  const tasks = doc.tasks;
  const ro = !canEdit || busy;
  const rowsByIdx: (PlanRowResult | null)[] = tasks.map((_, i) => okRun?.rows[i] ?? null);
  const criticalCount = okRun ? okRun.rows.filter((r) => r.critical && !r.summary).length : 0;

  const savePlan = () =>
    run(
      () => savePlanDraftAction(pid, doc),
      (cur) => demoSavePlanDraft(cur, doc, calendar),
    );
  const lock = async () => {
    const okDone = await run(
      () => lockPlanBaselineAction(pid, doc),
      (cur) => demoLockPlan(cur, doc, calendar),
    );
    if (okDone) setLockOpen(false);
  };
  const publish = async () => {
    const okDone = await run(
      () => publishPlanVersionAction(pid, doc, reason),
      (cur) => demoPublishPlan(cur, doc, reason, calendar),
    );
    if (okDone) {
      setPublishOpen(false);
      setReason('');
    }
  };

  let status: React.ReactNode;
  if (!ds.plan) status = <span className="rounded bg-amber-100 px-2 py-0.5 text-amber-900">新計畫，尚未儲存</span>;
  else if (!locked)
    status = (
      <span className="rounded bg-slate-100 px-2 py-0.5 text-slate-700">
        草稿（尚未鎖定）{ds.plan.updatedAt && ` · 最後儲存 ${fmtDate(ds.plan.updatedAt.slice(0, 10))}${ds.plan.updatedBy ? ` ${ds.plan.updatedBy}` : ''}`}
      </span>
    );
  else
    status = (
      <span className="rounded bg-emerald-100 px-2 py-0.5 text-emerald-900">
        已鎖定開案版本{ds.plan.publishedAt && ` · 目前版本 ${fmtDate(ds.plan.publishedAt.slice(0, 10))}`}
      </span>
    );

  return (
    <div className="mx-auto max-w-[1800px]">
      {header}
      <VersionHistoryPanel versions={ds.versions ?? (ds.baseline ? [ds.baseline] : [])} />

      {/* 狀態＋動作 */}
      <div className="mt-3 flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {status}
          {dirty && <span className="rounded bg-amber-100 px-2 py-0.5 text-amber-900">有未儲存的修改</span>}
          {unpublished && !dirty && (
            <span className="rounded bg-amber-100 px-2 py-0.5 text-amber-900">草稿和目前版本不同，尚未另存成新版本（實際進度、檢討頁仍用目前版本）</span>
          )}
          {doc.source && <span className="text-slate-500">來源：{doc.source.label}</span>}
        </div>
        {canEdit && (
          <div className="flex flex-wrap items-center gap-2 print:hidden">
            {dirty && (
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                onClick={() => {
                  if (window.confirm(saved ? '放棄還沒儲存的修改？' : '取消建立這份計畫？')) {
                    setFlash(null);
                    setDoc(saved);
                  }
                }}
              >
                <Undo2 className="mr-1 h-4 w-4" />
                {saved ? '放棄修改' : '取消'}
              </Button>
            )}
            <Button variant="outline" size="sm" disabled={busy || !dirty || !okRun} onClick={savePlan}>
              <Save className="mr-1 h-4 w-4" />
              儲存草稿
            </Button>
            {!locked ? (
              <Button size="sm" disabled={busy || !okRun} onClick={() => setLockOpen(true)}>
                <Lock className="mr-1 h-4 w-4" />
                鎖定為開案版本
              </Button>
            ) : (
              <Button size="sm" disabled={busy || !okRun || !unpublished} onClick={() => setPublishOpen(true)}>
                <Save className="mr-1 h-4 w-4" />
                另存新版本
              </Button>
            )}
          </div>
        )}
      </div>
      {policyNote && <p className="mt-1 text-xs text-slate-500">{policyNote}</p>}

      {/* 摘要 */}
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-5">
        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
          <div className="text-[11px] font-semibold text-slate-500">專案開始日</div>
          <input
            type="date"
            aria-label="專案開始日"
            className="mt-0.5 h-8 w-full rounded border border-slate-300 px-1.5 text-sm font-bold disabled:border-transparent disabled:bg-transparent"
            value={doc.projectStart}
            disabled={ro}
            onChange={(e) => {
              if (isDateStr(e.target.value)) apply({ ...doc, projectStart: e.target.value });
            }}
          />
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
          <div className="text-[11px] font-semibold text-slate-500">預計完工</div>
          <div className="text-lg font-bold text-slate-900">{okRun ? fmtDate(okRun.projectFinish) : '—'}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
          <div className="text-[11px] font-semibold text-slate-500">總天數（日曆天）</div>
          <div className="text-lg font-bold text-slate-900">{okRun ? diffDays(okRun.projectStart, okRun.projectFinish) + 1 : '—'}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
          <div className="text-[11px] font-semibold text-slate-500">任務數</div>
          <div className="text-lg font-bold text-slate-900">{tasks.length}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-white px-3 py-2">
          <div className="text-[11px] font-semibold text-slate-500">要徑任務</div>
          <div className="text-lg font-bold text-red-600">{okRun ? criticalCount : '—'}</div>
        </div>
      </div>

      {(flash || (result && !result.ok)) && (
        <div className="mt-3 flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            {flash && <div>{flash}</div>}
            {result && !result.ok && <div>無法排程：{result.message}</div>}
          </div>
        </div>
      )}
      {okRun && okRun.warnings.length > 0 && (
        <ul className="mt-2 list-inside list-disc text-xs text-amber-800">
          {okRun.warnings.slice(0, 5).map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}

      {/* 表格 */}
      <section className="mt-3 rounded-xl border border-slate-200 bg-white">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1100px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-left text-[11px] font-semibold text-slate-500">
                <th className="w-9 px-1.5 py-2 text-right">#</th>
                <th className="w-12 px-1.5">WBS</th>
                <th className="min-w-[220px] px-1.5">任務名稱</th>
                <th className="w-16 px-1.5" title="工作日；0＝里程碑">工期</th>
                <th className="w-24 px-1.5">開始</th>
                <th className="w-24 px-1.5">完成</th>
                <th className="w-28 px-1.5" title="例：3、3FS+2、5SS、4FF-1">前置任務</th>
                <th className="w-40 px-1.5">限制</th>
                <th className="w-24 px-1.5">負責人</th>
                <th className="min-w-[120px] px-1.5">備註</th>
                {canEdit && <th className="w-44 px-1.5 print:hidden">操作</th>}
              </tr>
            </thead>
            <tbody>
              {tasks.map((t, i) => {
                const r = rowsByIdx[i];
                const summary = isSummaryAt(tasks, i);
                const bad = badRows.includes(i + 1);
                const done = !!r?.actualFinish;
                const sel = selected === t.uid;
                return (
                  <tr
                    key={t.uid}
                    onClick={() => setSelected(t.uid)}
                    className={`border-b border-slate-100 align-middle ${bad ? 'bg-red-50' : sel ? 'bg-blue-50/50' : 'hover:bg-slate-50/70'}`}
                  >
                    <td className="px-1.5 text-right text-xs text-slate-400">{i + 1}</td>
                    <td className="px-1.5 text-xs text-slate-500">{r?.wbs ?? ''}</td>
                    <td className="px-1.5">
                      <div className="flex items-center" style={{ paddingLeft: `${(t.level - 1) * 1.1}rem` }}>
                        <Cell
                          ariaLabel={`第 ${i + 1} 列任務名稱`}
                          value={t.name}
                          disabled={ro}
                          className={summary ? 'font-bold text-slate-900' : 'text-slate-800'}
                          onCommit={(v) => {
                            const name = v.trim().replace(/\s+/g, ' ');
                            if (!name) {
                              setFlash(`第 ${i + 1} 列：任務名稱不可空白`);
                              return false;
                            }
                            return apply(updateTask(doc, t.uid, { name: name.slice(0, 300) }));
                          }}
                        />
                        {done && <span className="ml-1 shrink-0 rounded bg-emerald-100 px-1 text-[10px] text-emerald-800">已完成</span>}
                      </div>
                    </td>
                    <td className="px-1.5">
                      {summary ? (
                        <span className="px-1.5 text-slate-500" title="摘要任務的工期由子任務推得">
                          {r ? r.duration : '—'}
                        </span>
                      ) : (
                        <Cell
                          ariaLabel={`第 ${i + 1} 列工期`}
                          value={String(t.duration)}
                          inputMode="numeric"
                          disabled={ro}
                          className="text-right"
                          onCommit={(v) => {
                            const n = Number(v.trim());
                            if (!/^\d+$/.test(v.trim()) || n > 3650) {
                              setFlash(`第 ${i + 1} 列：工期請填 0 以上的整數工作日（0＝里程碑）`);
                              return false;
                            }
                            return apply(updateTask(doc, t.uid, { duration: n }));
                          }}
                        />
                      )}
                    </td>
                    <td className={`px-1.5 text-xs tabular-nums ${r?.critical && !summary ? 'font-semibold text-red-600' : 'text-slate-700'}`}>
                      {r ? fmtDate(r.start) : '—'}
                    </td>
                    <td className={`px-1.5 text-xs tabular-nums ${r?.critical && !summary ? 'font-semibold text-red-600' : 'text-slate-700'}`}>
                      {r ? fmtDate(r.finish) : '—'}
                      {r?.milestone && <span className="ml-1 text-slate-400">◆</span>}
                    </td>
                    <td className="px-1.5">
                      <Cell
                        ariaLabel={`第 ${i + 1} 列前置任務`}
                        value={predecessorText(doc, t.uid)}
                        disabled={ro}
                        placeholder={ro ? '' : '例 3FS+2'}
                        onCommit={(v) => {
                          const p = parsePredecessors(v, tasks.length, i + 1);
                          if (!p.ok) {
                            setFlash(`第 ${i + 1} 列前置任務：${p.errors.join('；')}`);
                            return false;
                          }
                          return apply(setPredecessors(doc, t.uid, p.items));
                        }}
                      />
                    </td>
                    <td className="px-1.5">
                      {summary && t.keepFrame ? (
                        <span className="flex items-center gap-1 px-1.5 text-xs text-indigo-700" title="母項目保留原本的時程，子任務排在這個範圍內；子任務超出時才順延">
                          保留原時段 {t.duration} 天
                          {t.constraintType !== 'ASAP' && `（${PLAN_CONSTRAINT_LABELS[t.constraintType].replace('…', fmtDate(t.constraintDate))}）`}
                          {!ro && (
                            <button type="button" className="ml-1 text-slate-400 hover:text-red-600" onClick={() => apply(updateTask(doc, t.uid, { keepFrame: false }))}>
                              取消
                            </button>
                          )}
                        </span>
                      ) : summary ? (
                        <span className="px-1.5 text-xs text-slate-400">—</span>
                      ) : ro ? (
                        <span className="px-1.5 text-xs text-slate-700">
                          {t.constraintType === 'ASAP' ? '越早越好' : `${PLAN_CONSTRAINT_LABELS[t.constraintType].replace('…', fmtDate(t.constraintDate))}`}
                        </span>
                      ) : (
                        <div className="flex gap-1">
                          <select
                            aria-label={`第 ${i + 1} 列限制`}
                            className="h-8 rounded border border-slate-200 bg-white px-1 text-xs"
                            value={t.constraintType}
                            onChange={(e) => {
                              const c = e.target.value as PlanConstraint;
                              apply(
                                updateTask(doc, t.uid, {
                                  constraintType: c,
                                  constraintDate: c === 'ASAP' ? null : t.constraintDate ?? r?.start ?? doc.projectStart,
                                }),
                              );
                            }}
                          >
                            {(Object.keys(PLAN_CONSTRAINT_LABELS) as PlanConstraint[]).map((c) => (
                              <option key={c} value={c}>
                                {PLAN_CONSTRAINT_LABELS[c]}
                              </option>
                            ))}
                          </select>
                          {t.constraintType !== 'ASAP' && (
                            <input
                              type="date"
                              aria-label={`第 ${i + 1} 列限制日期`}
                              className="h-8 w-[7.5rem] rounded border border-slate-200 px-1 text-xs"
                              value={t.constraintDate ?? ''}
                              onChange={(e) => isDateStr(e.target.value) && apply(updateTask(doc, t.uid, { constraintDate: e.target.value }))}
                            />
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-1.5">
                      <Cell
                        ariaLabel={`第 ${i + 1} 列負責人`}
                        value={t.owner}
                        disabled={ro}
                        onCommit={(v) => apply(updateTask(doc, t.uid, { owner: v.trim().slice(0, 100) }))}
                      />
                    </td>
                    <td className="px-1.5">
                      <Cell
                        ariaLabel={`第 ${i + 1} 列備註`}
                        value={t.note}
                        disabled={ro}
                        className="text-xs"
                        onCommit={(v) => apply(updateTask(doc, t.uid, { note: v.trim().slice(0, 1000) }))}
                      />
                    </td>
                    {canEdit && (
                      <td className="whitespace-nowrap px-1 print:hidden">
                        <IconBtn title="在這列上方插入任務" disabled={busy} onClick={() => apply(insertTask(doc, i))}>
                          <ListPlus className="h-4 w-4" />
                        </IconBtn>
                        <IconBtn title="升級（往左）" disabled={busy || !canOutdent(tasks, i)} onClick={() => apply(outdentTask(doc, i))}>
                          <IndentDecrease className="h-4 w-4" />
                        </IconBtn>
                        <IconBtn title="降級（變成上一列的子任務）" disabled={busy || !canIndent(tasks, i)} onClick={() => apply(indentTask(doc, i))}>
                          <IndentIncrease className="h-4 w-4" />
                        </IconBtn>
                        <IconBtn
                          title="複製此區塊（例如再加一條產線，前置與後續任務會一起接上）"
                          disabled={busy}
                          onClick={() => apply(duplicateBlock(doc, i))}
                        >
                          <CopyPlus className="h-4 w-4" />
                        </IconBtn>
                        <IconBtn title="上移" disabled={busy || !canMoveUp(tasks, i)} onClick={() => apply(moveTaskUp(doc, i))}>
                          <ArrowUp className="h-4 w-4" />
                        </IconBtn>
                        <IconBtn title="下移" disabled={busy || !canMoveDown(tasks, i)} onClick={() => apply(moveTaskDown(doc, i))}>
                          <ArrowDown className="h-4 w-4" />
                        </IconBtn>
                        <IconBtn
                          title="刪除"
                          danger
                          disabled={busy || tasks.length <= 1 || subtreeEnd(tasks, i) - i >= tasks.length}
                          onClick={() => {
                            const n = subtreeEnd(tasks, i) - i;
                            const msg =
                              `刪除第 ${i + 1} 列「${t.name}」` +
                              (n > 1 ? `和底下 ${n - 1} 個子任務` : '') +
                              '？' +
                              (locked ? '\n（鎖定後刪除的任務，另存新版本時會封存，已填的 F/A 保留）' : '');
                            if (window.confirm(msg)) apply(deleteTask(doc, i));
                          }}
                        >
                          <Trash2 className="h-4 w-4" />
                        </IconBtn>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {canEdit && (
          <div className="flex flex-wrap items-center gap-3 border-t border-slate-100 px-3 py-2 text-xs text-slate-500 print:hidden">
            <Button variant="outline" size="sm" disabled={busy} onClick={() => apply(insertTask(doc, tasks.length))}>
              <Plus className="mr-1 h-4 w-4" />
              新增任務
            </Button>
            <span>工期＝工作日（週一～五，扣公司假日、加補班日）；前置任務寫列號：3、3FS+2、5SS、4FF-1。改完按 Enter 或點別處就會重算。</span>
          </div>
        )}
      </section>

      {/* 甘特圖 */}
      {okRun && (
        <section className="mt-4 rounded-xl border border-slate-200 bg-white p-3">
          <h2 className="mb-2 text-sm font-bold text-slate-800">甘特圖</h2>
          <PlanGantt rows={okRun.rows.map((r, i) => ({ ...r, name: tasks[i].name, level: tasks[i].level }))} today={today} badRows={badRows} />
        </section>
      )}

      {/* 鎖定確認 */}
      <Dialog open={lockOpen} onOpenChange={setLockOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>鎖定為開案版本？</DialogTitle>
            <DialogDescription>
              鎖定後，這份排程就是延誤天數的比較基準，開案版本之後<b>不可修改</b>。之後要改計畫，請用「另存新版本」並填原因。
            </DialogDescription>
          </DialogHeader>
          {okRun && (
            <p className="text-sm text-slate-700">
              {tasks.length} 個任務，{fmtDate(okRun.projectStart)}～{fmtDate(okRun.projectFinish)}。鎖定後「實際進度」頁就可以開始填實際日期。
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setLockOpen(false)} disabled={busy}>
              取消
            </Button>
            <Button onClick={lock} disabled={busy || !okRun}>
              <Lock className="mr-1 h-4 w-4" />
              確定鎖定
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 另存新版本 */}
      <Dialog open={publishOpen} onOpenChange={setPublishOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>另存新版本</DialogTitle>
            <DialogDescription>
              開案版本不會變（延誤天數仍以開案版本為準）。實際進度、檢討頁會改用這個新版本的計畫日期；已填的實際日期保留。
            </DialogDescription>
          </DialogHeader>
          <label className="block text-sm">
            <span className="mb-1 block text-xs font-semibold text-slate-600">原因（必填）</span>
            <textarea
              className={inputCls + ' h-20 py-1.5'}
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
              placeholder="例：客戶變更需求，增加第二階段安裝"
            />
          </label>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPublishOpen(false)} disabled={busy}>
              取消
            </Button>
            <Button onClick={publish} disabled={busy || !reason.trim() || !okRun}>
              另存新版本
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** 管理者用：清除這個專案的排程資料，之後可用新流程重建 */
function ResetScheduleButton({
  busy,
  projectLabel,
  onConfirm,
}: {
  busy: boolean;
  projectLabel: string;
  onConfirm: (confirmText: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  return (
    <>
      <Button variant="outline" size="sm" className="border-red-200 text-red-700 hover:bg-red-50" onClick={() => setOpen(true)}>
        清除排程資料
      </Button>
      <Dialog
        open={open}
        onOpenChange={(v) => {
          setOpen(v);
          if (!v) setText('');
        }}
      >
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>清除這個專案的排程資料？</DialogTitle>
            <DialogDescription>
              {projectLabel}：會永久刪除計畫排程、開案版本、任務與相依、實際進度、F/A、C/A 與歷次檢討紀錄，
              <b className="text-red-700">無法復原</b>。專案本身與專案待辦不受影響。清除後可在「計畫排程」重新匯入 MS Project XML 建立。
            </DialogDescription>
          </DialogHeader>
          <label className="block text-sm">
            請輸入「刪除」確認
            <input className={inputCls + ' mt-1'} value={text} onChange={(e) => setText(e.target.value)} aria-label="輸入刪除確認" />
          </label>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button
              className="bg-red-600 text-white hover:bg-red-700"
              disabled={busy || text.trim() !== '刪除'}
              onClick={async () => {
                if (await onConfirm(text.trim())) {
                  setOpen(false);
                  setText('');
                }
              }}
            >
              永久清除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
