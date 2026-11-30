'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle, Check, ChevronLeft, ChevronRight, FlaskConical, Lock, Plus, RotateCcw, Shuffle, X } from 'lucide-react';
import { useAdmin } from '@/components/admin-context';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { LinkType } from '@/lib/schedule-engine';
import { checkCase } from '@/lib/schedule-engine/__fixtures__/check';
import { KNOWN_DIFFERENCES, isKnown } from '@/lib/schedule-engine/__fixtures__/known-differences';
import {
  EMPTY_EDITS,
  applyEdits,
  calDiff,
  hasEdits,
  linkKey,
  linkLabel,
  run,
  signed,
  wbsNumbers,
  type CaseIndexItem,
  type FixtureCase,
  type LabEdits,
} from './lab-model';
import { LabGantt, type GanttRow } from './lab-gantt';

type Field = 'start' | 'finish' | 'critical' | 'percent' | 'totalFloat';

async function loadCase(num: string): Promise<FixtureCase> {
  // 每份案例各自一個小檔，選了才下載
  const m = await import(`@/lib/schedule-engine/__fixtures__/case-${num}.json`);
  return (m.default ?? m) as FixtureCase;
}

export function ScheduleLabClient({ cases }: { cases: CaseIndexItem[] }) {
  const router = useRouter();
  const { permissions, isLoaded, setIsLoginDialogOpen } = useAdmin();
  const [file, setFile] = useState(cases[0]?.file ?? '');
  const [data, setData] = useState<FixtureCase | null>(null);
  const [loading, setLoading] = useState(false);
  const [edits, setEdits] = useState<LabEdits>(EMPTY_EDITS);

  const item = cases.find((c) => c.file === file);

  useEffect(() => {
    if (!item) return;
    let alive = true;
    setLoading(true);
    setEdits(EMPTY_EDITS);
    loadCase(item.num)
      .then((c) => alive && setData(c))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [item]);

  const groups = useMemo(() => {
    const g = new Map<string, CaseIndexItem[]>();
    for (const c of cases) {
      if (!g.has(c.project)) g.set(c.project, []);
      g.get(c.project)!.push(c);
    }
    return [...g.entries()].sort((a, b) => a[0].localeCompare(b[0], 'zh-Hant', { numeric: true }));
  }, [cases]);
  // 上一份／下一份跟下拉選單的順序（依專案分組）一致
  const ordered = useMemo(() => groups.flatMap(([, list]) => list), [groups]);
  const idx = ordered.findIndex((c) => c.file === file);

  if (!isLoaded) {
    return <div className="py-12 text-center text-sm text-muted-foreground">載入中…</div>;
  }
  if (!permissions.gapAnalysis.canView) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center p-4">
        <div className="flex w-full max-w-md flex-col items-center rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-md">
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100 text-slate-500">
            <Lock className="h-7 w-7" />
          </div>
          <h2 className="mb-1.5 text-lg font-bold text-slate-900">無權限檢視此頁面</h2>
          <p className="mb-5 text-xs leading-relaxed text-slate-500">
            「排程引擎試算」和「專案-Gap Analysis」使用相同權限，請先登入具備存取權限的帳號。
          </p>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => setIsLoginDialogOpen(true)}>
              登入系統
            </Button>
            <Button size="sm" variant="outline" onClick={() => router.push('/dashboard')}>
              返回總表
            </Button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-[1600px] space-y-4">
      <Intro />

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
        <label htmlFor="lab-case" className="text-sm font-medium text-slate-700">
          測試案例
        </label>
        <Button
          size="icon"
          variant="outline"
          className="h-8 w-8"
          disabled={idx <= 0}
          onClick={() => setFile(ordered[idx - 1].file)}
          aria-label="上一份"
        >
          <ChevronLeft />
        </Button>
        <select
          id="lab-case"
          className="h-8 min-w-[16rem] rounded-md border border-slate-300 bg-white px-2 text-sm"
          value={file}
          onChange={(e) => setFile(e.target.value)}
        >
          {groups.map(([project, list]) => (
            <optgroup key={project} label={`${project}（${list.length} 個版本）`}>
              {list.map((c) => (
                <option key={c.file} value={c.file}>
                  {c.name}　· case-{c.num} · {c.tasks} 個任務
                  {KNOWN_DIFFERENCES.some((k) => k.file === c.file) ? ' · 有已知差異' : ''}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        <Button
          size="icon"
          variant="outline"
          className="h-8 w-8"
          disabled={idx < 0 || idx >= ordered.length - 1}
          onClick={() => setFile(ordered[idx + 1].file)}
          aria-label="下一份"
        >
          <ChevronRight />
        </Button>
        <span className="text-xs text-slate-500">共 {cases.length} 份（{groups.length} 個專案）</span>
      </div>

      {loading || !data || !item ? (
        <div className="py-12 text-center text-sm text-muted-foreground">載入案例中…</div>
      ) : (
        <CaseView key={file} file={file} data={data} edits={edits} setEdits={setEdits} />
      )}
    </div>
  );
}

function Intro() {
  return (
    <div className="rounded-xl border border-indigo-100 bg-indigo-50/60 p-4">
      <h1 className="flex items-center gap-2 text-lg font-bold text-slate-900">
        <FlaskConical className="h-5 w-5 text-indigo-600" />
        排程引擎試算
      </h1>
      <p className="mt-1.5 text-sm leading-relaxed text-slate-700">
        這頁用來<strong>親手驗證新的排程引擎</strong>。每份測試案例都是從公司現有的 MS Project 檔（.mpp）轉來的，
        名稱已經換成「任務 01／人員 A／專案 A」，只保留日期與結構。系統只拿 .mpp 裡的「題目」（工期、前置任務、限制、實際日期、假日）自己算一遍，
        再和 MS Project 算好的「標準答案」逐任務對照：一致打 ✓，不一致標紅。
      </p>
      <p className="mt-1 text-sm leading-relaxed text-slate-700">
        也可以直接改工期、實際完成日、延後天數，或加一條相依，看後面的任務和完工日怎麼被推動。
        <strong>所有計算都在你的瀏覽器裡，不會存檔、不會改到任何資料。</strong>
      </p>
    </div>
  );
}

function CaseView({
  file,
  data,
  edits,
  setEdits,
}: {
  file: string;
  data: FixtureCase;
  edits: LabEdits;
  setEdits: (e: LabEdits | ((p: LabEdits) => LabEdits)) => void;
}) {
  const wbs = useMemo(() => wbsNumbers(data), [data]);
  const baseline = useMemo(() => run(applyEdits(data, EMPTY_EDITS)), [data]);
  const stats = useMemo(() => checkCase(file, data), [file, data]);
  const edited = hasEdits(edits);
  const current = useMemo(() => (edited ? run(applyEdits(data, edits)) : baseline), [data, edits, edited, baseline]);
  const known = KNOWN_DIFFERENCES.filter((k) => k.file === file);
  const expected = useMemo(() => Object.fromEntries(data.expected.map((e) => [e.id, e])), [data]);
  const mism = useMemo(() => {
    const m = new Map<number, Set<Field>>();
    for (const x of stats.mismatches) {
      if (!m.has(x.id)) m.set(x.id, new Set());
      m.get(x.id)!.add(x.field);
    }
    return m;
  }, [stats]);
  const summaryIds = useMemo(() => new Set(data.tasks.filter((t) => data.tasks.some((c) => c.parentId === t.id)).map((t) => t.id)), [data]);
  const cycleIds = new Set(!current.ok && current.cycle ? current.cycle : []);

  if (!baseline.ok) {
    return <div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">這份案例無法計算：{baseline.message}</div>;
  }
  const base = baseline.result;
  const cur = current.ok ? current.result : null;

  const editedIds = new Set<number>([
    ...Object.keys(edits.duration).map(Number),
    ...Object.keys(edits.actualFinish).map(Number),
    ...Object.keys(edits.lag).map((k) => Number(k.split('-')[1])),
    ...edits.extraLinks.map((l) => l.succ),
  ]);
  const stateOf = (id: number): 'edited' | 'pushed' | null => {
    if (!edited || !cur) return null;
    if (editedIds.has(id)) return 'edited';
    const a = base.byId[id];
    const b = cur.byId[id];
    return a.start !== b.start || a.finish !== b.finish ? 'pushed' : null;
  };

  const linksBySucc = new Map<number, typeof data.links>();
  for (const l of data.links) {
    if (!linksBySucc.has(l.succ)) linksBySucc.set(l.succ, []);
    linksBySucc.get(l.succ)!.push(l);
  }

  const setDuration = (id: number, orig: number, v: string) =>
    setEdits((p) => {
      const n = Math.max(0, Math.round(Number(v)));
      const duration = { ...p.duration };
      if (v === '' || Number.isNaN(n) || n === orig) delete duration[id];
      else duration[id] = n;
      return { ...p, duration };
    });
  const setActualFinish = (id: number, orig: string | null | undefined, v: string) =>
    setEdits((p) => {
      const actualFinish = { ...p.actualFinish };
      const o = orig ? orig.slice(0, 10) : '';
      if (v === o) delete actualFinish[id];
      else actualFinish[id] = v || null;
      return { ...p, actualFinish };
    });
  const setLag = (key: string, orig: number, v: string) =>
    setEdits((p) => {
      const n = Math.round(Number(v));
      const lag = { ...p.lag };
      if (v === '' || Number.isNaN(n) || n === orig) delete lag[key];
      else lag[key] = n;
      return { ...p, lag };
    });

  const finishShift = cur ? calDiff(base.projectFinish, cur.projectFinish) : null;

  // 甘特圖
  const ganttRows: GanttRow[] = data.tasks.map((t) => {
    const r = (cur ?? base).byId[t.id];
    const b = base.byId[t.id];
    const st = stateOf(t.id);
    return {
      id: t.id,
      wbs: wbs[t.id],
      name: t.name,
      level: t.outlineLevel,
      start: r.start,
      finish: r.finish,
      critical: r.critical,
      summary: r.summary,
      milestone: !r.summary && r.duration === 0,
      before: st ? { start: b.start, finish: b.finish } : null,
      state: st,
    };
  });

  return (
    <div className="space-y-4">
      {/* 一致率 */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="開始＋完成日期" ok={stats.dates.ok} total={stats.dates.total} />
        <Stat label="要徑旗標" ok={stats.critical.ok} total={stats.critical.total} />
        <Stat label="摘要完成%" ok={stats.percent.ok} total={stats.percent.total} />
        <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
          <div className="text-xs text-slate-500">專案完工日（MS Project／引擎）</div>
          <div
            className={cn(
              'mt-1 text-lg font-bold',
              stats.projectFinish.expected === stats.projectFinish.actual ? 'text-emerald-700' : 'text-red-600',
            )}
          >
            {stats.projectFinish.expected} ／ {stats.projectFinish.actual}
          </div>
        </div>
      </div>

      {known.map((k) => (
        <div key={k.reason} className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <strong>已知差異</strong>（{k.ids === '*' ? '整份案例' : `任務 ${k.ids.join('、')}`}；
            {k.fields.map(fieldName).join('、')}）：{k.reason}
          </div>
        </div>
      ))}

      {/* 修改結果 */}
      {edited && (
        <div
          className={cn(
            'flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm',
            cur ? 'border-sky-200 bg-sky-50 text-sky-900' : 'border-red-300 bg-red-50 text-red-800',
          )}
        >
          {cur ? (
            <span>
              專案完工日由 <strong>{base.projectFinish}</strong> 變成 <strong>{cur.projectFinish}</strong>
              {finishShift === 0 && '（沒有改變）'}
              {finishShift !== null && finishShift !== 0 && (
                <>
                  （<strong className={finishShift > 0 ? 'text-red-600' : 'text-emerald-700'}>{signed(finishShift)}</strong> 日曆天）
                </>
              )}
              ；被推動的任務 {data.tasks.filter((t) => stateOf(t.id) === 'pushed').length} 個。
            </span>
          ) : current.ok === false && current.cycle ? (
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4" />
              <strong>偵測到循環相依，無法排程：</strong>
              {current.cycle.map((id) => `任務 ${String(id).padStart(2, '0')}`).join(' → ')}
              。請移除剛加的相依。
            </span>
          ) : (
            <span className="flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4" />
              無法排程：{current.ok === false ? current.message : ''}
            </span>
          )}
          <Button size="sm" variant="outline" className="ml-auto h-7" onClick={() => setEdits(EMPTY_EDITS)}>
            <RotateCcw />
            全部還原
          </Button>
        </div>
      )}

      {/* 任務表 */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full min-w-[1200px] text-xs">
          <thead className="bg-slate-50 text-slate-600">
            <tr className="border-b border-slate-200">
              <th className="px-2 py-2 text-left" rowSpan={2}>WBS</th>
              <th className="px-2 py-2 text-left" rowSpan={2}>名稱</th>
              <th className="px-2 py-2 text-right" rowSpan={2}>工期（工作日）</th>
              <th className="px-2 py-2 text-left" rowSpan={2}>前置任務（延後天數可改）</th>
              <th className="px-2 py-2 text-left" rowSpan={2}>實際完成</th>
              <th className="border-l border-slate-200 px-2 py-1 text-center" colSpan={2}>
                引擎算的{edited ? (cur ? '（修改後）' : '（無法排程，顯示修改前）') : ''}
              </th>
              <th className="border-l border-slate-200 px-2 py-1 text-center" colSpan={2}>MS Project（標準答案）</th>
              <th className="border-l border-slate-200 px-2 py-1 text-center" colSpan={2}>要徑</th>
              <th className="border-l border-slate-200 px-2 py-1 text-center" colSpan={2}>完成%</th>
              <th className="border-l border-slate-200 px-2 py-2 text-center" rowSpan={2}>對答案</th>
            </tr>
            <tr className="border-b border-slate-200 text-[11px]">
              <th className="border-l border-slate-200 px-2 py-1">開始</th>
              <th className="px-2 py-1">完成</th>
              <th className="border-l border-slate-200 px-2 py-1">開始</th>
              <th className="px-2 py-1">完成</th>
              <th className="border-l border-slate-200 px-2 py-1">引擎</th>
              <th className="px-2 py-1">MSP</th>
              <th className="border-l border-slate-200 px-2 py-1">引擎</th>
              <th className="px-2 py-1">MSP</th>
            </tr>
          </thead>
          <tbody>
            {data.tasks.map((t) => {
              const e = expected[t.id];
              const b = base.byId[t.id];
              const r = (cur ?? base).byId[t.id];
              const isSum = summaryIds.has(t.id);
              const st = stateOf(t.id);
              const bad = mism.get(t.id) ?? new Set<Field>();
              const knownFields = (['start', 'finish', 'critical', 'percent'] as const).filter((f) => isKnown(file, t.id, f));
              const realBad = [...bad].filter((f) => f !== 'totalFloat' && !isKnown(file, t.id, f));
              const badCls = (f: Field) => (bad.has(f) ? (isKnown(file, t.id, f) ? 'bg-amber-100 text-amber-900' : 'bg-red-100 text-red-700 font-semibold') : '');
              const dStart = st ? calDiff(b.start, r.start) : null;
              const dFinish = st ? calDiff(b.finish, r.finish) : null;
              const durVal = edits.duration[t.id] ?? t.duration;
              const afOrig = t.actualFinish ?? null;
              const afVal = t.id in edits.actualFinish ? (edits.actualFinish[t.id] ?? '') : (afOrig ?? '').slice(0, 10);
              return (
                <tr
                  key={t.id}
                  className={cn(
                    'border-b border-slate-100 align-top',
                    st === 'pushed' && 'bg-amber-50',
                    st === 'edited' && 'bg-sky-50',
                    cycleIds.has(t.id) && 'bg-red-100',
                  )}
                >
                  <td className="whitespace-nowrap px-2 py-1.5 text-slate-500">{wbs[t.id]}</td>
                  <td className={cn('whitespace-nowrap px-2 py-1.5', isSum && 'font-semibold')} style={{ paddingLeft: `${8 + (t.outlineLevel - 1) * 14}px` }}>
                    {t.name}
                    {t.mode === 'manual' && <span className="ml-1 rounded bg-slate-200 px-1 text-[10px] text-slate-600">手動</span>}
                    {t.constraintType && t.constraintType !== 'ASAP' && (
                      <span className="ml-1 rounded bg-violet-100 px-1 text-[10px] text-violet-700" title={`限制日期 ${t.constraintDate ?? ''}`}>
                        {t.constraintType} {t.constraintDate?.slice(5, 10)}
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-1 text-right">
                    {isSum ? (
                      <span className="text-slate-500">{r.duration}</span>
                    ) : (
                      <input
                        type="number"
                        min={0}
                        aria-label={`${t.name} 工期`}
                        className={cn(
                          'h-6 w-16 rounded border px-1 text-right',
                          edits.duration[t.id] !== undefined ? 'border-sky-500 bg-white font-semibold text-sky-700' : 'border-slate-200 bg-transparent',
                        )}
                        value={durVal}
                        onChange={(ev) => setDuration(t.id, t.duration, ev.target.value)}
                      />
                    )}
                  </td>
                  <td className="px-2 py-1">
                    <div className="flex flex-wrap gap-1">
                      {(linksBySucc.get(t.id) ?? []).map((l) => {
                        const k = linkKey(l);
                        const lag = edits.lag[k] ?? l.lag;
                        return (
                          <span
                            key={k}
                            className={cn(
                              'inline-flex items-center gap-0.5 rounded border px-1',
                              edits.lag[k] !== undefined ? 'border-sky-500 bg-white text-sky-700' : 'border-slate-200 bg-slate-50',
                            )}
                            title={`${linkLabel({ ...l, lag })}：延後天數（工作日，可負）`}
                          >
                            {l.pred}
                            {l.type}
                            <input
                              type="number"
                              aria-label={`任務 ${l.pred} → ${t.id} 延後天數`}
                              className="h-5 w-10 bg-transparent text-right"
                              value={lag}
                              onChange={(ev) => setLag(k, l.lag, ev.target.value)}
                            />
                          </span>
                        );
                      })}
                      {edits.extraLinks
                        .filter((l) => l.succ === t.id)
                        .map((l) => (
                          <span key={`x${linkKey(l)}`} className="rounded border border-sky-500 bg-white px-1 text-sky-700" title="你新增的相依">
                            {linkLabel(l)}＊
                          </span>
                        ))}
                    </div>
                  </td>
                  <td className="px-2 py-1">
                    {isSum ? null : (
                      <input
                        type="date"
                        aria-label={`${t.name} 實際完成`}
                        className={cn(
                          'h-6 rounded border px-1',
                          t.id in edits.actualFinish ? 'border-sky-500 bg-white font-semibold text-sky-700' : 'border-slate-200 bg-transparent',
                        )}
                        value={afVal}
                        onChange={(ev) => setActualFinish(t.id, afOrig, ev.target.value)}
                      />
                    )}
                  </td>
                  <td className={cn('whitespace-nowrap border-l border-slate-100 px-2 py-1.5', !edited && badCls('start'))}>
                    {r.start}
                    {dStart ? <Delta n={dStart} /> : null}
                  </td>
                  <td className={cn('whitespace-nowrap px-2 py-1.5', !edited && badCls('finish'))}>
                    {r.finish}
                    {dFinish ? <Delta n={dFinish} /> : null}
                  </td>
                  <td className={cn('whitespace-nowrap border-l border-slate-100 px-2 py-1.5 text-slate-600', badCls('start'))}>{e?.start}</td>
                  <td className={cn('whitespace-nowrap px-2 py-1.5 text-slate-600', badCls('finish'))}>{e?.finish}</td>
                  <td className={cn('border-l border-slate-100 px-2 py-1.5 text-center', !edited && badCls('critical'))}>
                    {r.critical ? <span className="font-bold text-red-600">●</span> : <span className="text-slate-300">—</span>}
                  </td>
                  <td className={cn('px-2 py-1.5 text-center', badCls('critical'))}>
                    {e?.critical ? <span className="font-bold text-red-600">●</span> : <span className="text-slate-300">—</span>}
                  </td>
                  <td className={cn('border-l border-slate-100 px-2 py-1.5 text-right', !edited && isSum && badCls('percent'))}>{r.percent}%</td>
                  <td className={cn('px-2 py-1.5 text-right text-slate-600', isSum && badCls('percent'))}>{e?.percent}%</td>
                  <td className="whitespace-nowrap border-l border-slate-100 px-2 py-1.5 text-center">
                    {realBad.length > 0 ? (
                      <span className="inline-flex items-center gap-0.5 font-semibold text-red-600" title={realBad.map(fieldName).join('、')}>
                        <X className="h-3.5 w-3.5" />
                        不一致
                      </span>
                    ) : knownFields.length > 0 && [...bad].some((f) => f !== 'totalFloat') ? (
                      <span className="rounded bg-amber-100 px-1 text-amber-800" title={knownFields.map(fieldName).join('、')}>
                        已知差異
                      </span>
                    ) : (
                      <Check className="mx-auto h-4 w-4 text-emerald-600" aria-label="一致" />
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="border-t border-slate-100 px-3 py-2 text-[11px] text-slate-500">
          「對答案」永遠用原始輸入（沒修改前）和 MS Project 比對。
          {edited && '目前有修改：引擎欄顯示修改後的結果，括號是和修改前差幾個日曆天；黃底＝被推動、藍底＝自己改過。'}
          里程碑在 MS Project 可能是早上或下午，所以「接在後面的任務」可能同一天或隔天開始。
        </p>
      </div>

      <LinkEditor data={data} edits={edits} setEdits={setEdits} />

      <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
        <h2 className="mb-2 text-sm font-semibold text-slate-800">甘特圖{cur ? '' : '（無法排程，顯示修改前結果）'}</h2>
        <LabGantt rows={ganttRows} />
      </div>
    </div>
  );
}

function LinkEditor({
  data,
  edits,
  setEdits,
}: {
  data: FixtureCase;
  edits: LabEdits;
  setEdits: (e: LabEdits | ((p: LabEdits) => LabEdits)) => void;
}) {
  const [pred, setPred] = useState<number>(data.tasks[0]?.id ?? 0);
  const [succ, setSucc] = useState<number>(data.tasks[1]?.id ?? 0);
  const [type, setType] = useState<LinkType>('FS');
  const [lag, setLag] = useState(0);
  const label = (id: number) => data.tasks.find((t) => t.id === id)?.name ?? `任務 ${id}`;
  const exists = (p: number, s: number) =>
    data.links.some((l) => l.pred === p && l.succ === s) || edits.extraLinks.some((l) => l.pred === p && l.succ === s);

  const add = (l: { pred: number; succ: number; type: LinkType; lag: number }) => {
    if (l.pred === l.succ || exists(l.pred, l.succ)) return;
    setEdits((p) => ({ ...p, extraLinks: [...p.extraLinks, l] }));
  };
  // 示範：找一條既有相依，反方向再加一條 → 一定形成循環
  const demoCycle = () => {
    const l = data.links.find((x) => !exists(x.succ, x.pred));
    if (l) add({ pred: l.succ, succ: l.pred, type: 'FS', lag: 0 });
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <h2 className="text-sm font-semibold text-slate-800">新增相依（測試循環相依偵測）</h2>
      <p className="mb-2 text-xs text-slate-500">加一條「前置 → 後續」關係。如果形成循環（A 等 B、B 又等 A），引擎會拒絕排程並指出是哪幾個任務。</p>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <select aria-label="前置任務" className="h-8 rounded-md border border-slate-300 px-2" value={pred} onChange={(e) => setPred(Number(e.target.value))}>
          {data.tasks.map((t) => (
            <option key={t.id} value={t.id}>
              前置：{t.name}
            </option>
          ))}
        </select>
        <span>→</span>
        <select aria-label="後續任務" className="h-8 rounded-md border border-slate-300 px-2" value={succ} onChange={(e) => setSucc(Number(e.target.value))}>
          {data.tasks.map((t) => (
            <option key={t.id} value={t.id}>
              後續：{t.name}
            </option>
          ))}
        </select>
        <select aria-label="相依類型" className="h-8 rounded-md border border-slate-300 px-2" value={type} onChange={(e) => setType(e.target.value as LinkType)}>
          <option value="FS">FS 完成→開始</option>
          <option value="SS">SS 開始→開始</option>
          <option value="FF">FF 完成→完成</option>
          <option value="SF">SF 開始→完成</option>
        </select>
        <label className="flex items-center gap-1">
          延後
          <input type="number" aria-label="延後天數" className="h-8 w-16 rounded-md border border-slate-300 px-2 text-right" value={lag} onChange={(e) => setLag(Math.round(Number(e.target.value) || 0))} />
          天
        </label>
        <Button size="sm" className="h-8" onClick={() => add({ pred, succ, type, lag })} disabled={pred === succ || exists(pred, succ)}>
          <Plus />
          加入
        </Button>
        <Button size="sm" variant="outline" className="h-8" onClick={demoCycle}>
          <Shuffle />
          示範：加一條會循環的相依
        </Button>
      </div>
      {edits.extraLinks.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-2 text-xs">
          {edits.extraLinks.map((l) => (
            <li key={linkKey(l)} className="inline-flex items-center gap-1 rounded border border-sky-300 bg-sky-50 px-2 py-0.5 text-sky-800">
              {label(l.pred)} → {label(l.succ)}（{linkLabel(l).replace(/^\d+/, '')}）
              <button
                type="button"
                aria-label="移除這條相依"
                className="rounded p-0.5 hover:bg-sky-100"
                onClick={() => setEdits((p) => ({ ...p, extraLinks: p.extraLinks.filter((x) => linkKey(x) !== linkKey(l)) }))}
              >
                <X className="h-3 w-3" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Stat({ label, ok, total }: { label: string; ok: number; total: number }) {
  const all = total > 0 && ok === total;
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
      <div className="text-xs text-slate-500">{label}一致</div>
      <div className={cn('mt-1 text-lg font-bold', total === 0 ? 'text-slate-400' : all ? 'text-emerald-700' : 'text-red-600')}>
        {total === 0 ? '—' : `${ok}/${total}`}
        {total > 0 && <span className="ml-1.5 text-sm font-medium">（{((100 * ok) / total).toFixed(1)}%）</span>}
      </div>
    </div>
  );
}

function Delta({ n }: { n: number }) {
  return <span className={cn('ml-1 text-[10px] font-semibold', n > 0 ? 'text-red-600' : 'text-emerald-700')}>({signed(n)})</span>;
}

function fieldName(f: Field): string {
  return { start: '開始', finish: '完成', critical: '要徑', percent: '完成%', totalFloat: '總浮時' }[f];
}
