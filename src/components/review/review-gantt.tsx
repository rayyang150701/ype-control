'use client';

import { useMemo, useState, useEffect, useLayoutEffect, useRef } from 'react';
import { ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, GitBranch, ImageDown, ListTree } from 'lucide-react';
import { compareRangeFor, type CompareBase, type TaskRow } from '@/lib/review/calc';
import { addDays, diffDays, fmtDate, maxDate, minDate } from '@/lib/review/dates';
import { exportGanttToPng } from '@/lib/review/gantt-export-png';
import { filterVisibleGanttRows, getCollapsibleUids, getCollapsibleUidsFromDepth, getDescendantCounts } from '@/lib/review/gantt-tree';
import type { DateStr, ReviewRecord } from '@/lib/review/types';

interface Props {
  rows: TaskRow[];
  base: CompareBase;
  lastReview: ReviewRecord | null;
  today: DateStr;
  /** 標示並捲到這個任務（實際進度頁旁邊的計畫排程用） */
  highlightUid?: string | null;
  /** 任務相依（uid 對 uid）；有傳才會出現「顯示相依線」切換 */
  links?: { predId: string; succId: string; type: 'FS' | 'SS' | 'FF' | 'SF' }[];
}

type Seg = { d: string; red: boolean; ax: number; ay: number; dir: 1 | -1 };
type TimeScale = 'month' | 'quarter' | 'year';
type ViewMode = 'compact' | 'detailed';
type FontSizeMode = 'normal' | 'large';

const TIME_SCALE_META: Record<TimeScale, { label: string; wrapCls: string; minWCls: string; title: string }> = {
  month: { label: '月', wrapCls: 'w-full', minWCls: 'min-w-[760px]', title: '全寬顯示、逐月刻度（適合寬螢幕細看）' },
  quarter: { label: '季', wrapCls: 'max-w-[1050px]', minWCls: 'min-w-[680px]', title: '精簡寬度＋季刻度（截圖貼簡報文字更清晰）' },
  year: { label: '年', wrapCls: 'max-w-[820px]', minWCls: 'min-w-[600px]', title: '緊湊寬度＋半年／年刻度（適合半版簡報截圖）' },
};

const monthStart = (d: DateStr) => `${d.slice(0, 7)}-01`;
function nextMonth(d: DateStr): DateStr {
  const y = +d.slice(0, 4);
  const m = +d.slice(5, 7);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

/**
 * 甘特圖：灰色細條＝比較基準（開案版本或上次檢討），彩色條＝目前（實際／預估），
 * 紅色＝超過比較基準完成日的延誤段，紅線＝今天。
 * 和開案版本比時，一般任務的延誤再拆成：橘色＝被前置任務推遲（虛線＝推遲造成的空檔），紅色＝自身延誤（需寫 F/A）。
 * 支援個別階段收合／展開與一鍵全部展開／全部縮起（預設全部展開，不記憶）。
 */
export function ReviewGantt({ rows, base, lastReview, today, highlightUid, links }: Props) {
  const [scale, setScale] = useState<TimeScale>('month');
  const [viewMode, setViewMode] = useState<ViewMode>('compact');
  const [fontSize, setFontSize] = useState<FontSizeMode>('normal');
  const [baselineOnly, setBaselineOnly] = useState(false);
  const [highlightCurrentPhase, setHighlightCurrentPhase] = useState(false);
  const [customNameWidth, setCustomNameWidth] = useState<number | null>(null);
  const [resizingCol, setResizingCol] = useState(false);
  const [exportingPng, setExportingPng] = useState(false);
  // 相依線：可顯示／不顯示，記住選擇（預設不顯示）
  const [showLinks, setShowLinks] = useState(false);
  useEffect(() => {
    try {
      setShowLinks(localStorage.getItem('ype-gantt-show-links') === '1');
    } catch {}
  }, []);
  const toggleLinks = () =>
    setShowLinks((v) => {
      try {
        localStorage.setItem('ype-gantt-show-links', v ? '0' : '1');
      } catch {}
      return !v;
    });
  const rowsRef = useRef<HTMLDivElement | null>(null);
  const linksKey = useMemo(() => (links ?? []).map((l) => `${l.predId}>${l.succId}:${l.type}`).join('|'), [links]);
  const visibleKey = useMemo(() => rows.map((r) => r.task.uid).join('|'), [rows]);
  const [geo, setGeo] = useState<{ label: number; width: number; rows: Map<string, { top: number; h: number }> } | null>(null);
  useEffect(() => {
    if (!highlightUid) return;
    const el = document.querySelector(`[data-gantt-uid="${CSS.escape(highlightUid)}"]`);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [highlightUid]);
  const [collapsedUids, setCollapsedUids] = useState<Set<string>>(() => new Set());

  const collapsibleUids = useMemo(() => getCollapsibleUids(rows), [rows]);
  const level2CollapseUids = useMemo(() => getCollapsibleUidsFromDepth(rows, 2), [rows]);
  const descendantCounts = useMemo(() => getDescendantCounts(rows), [rows]);

  const allItems = useMemo(
    () => rows.map((r) => ({ r, cmp: compareRangeFor(r, base, lastReview) })),
    [rows, base, lastReview],
  );

  const hasBaselineData = useMemo(
    () => allItems.some(({ cmp }) => !!(cmp?.start && cmp?.finish)),
    [allItems],
  );
  const onlyBase = baselineOnly && hasBaselineData;

  /** 自動找出「目前正在進行（或下一個未完成）的階段」與其全部子孫 uid，供開會以藍色字體醒目標示 */
  const currentPhaseInfo = useMemo(() => {
    const depth1 = rows.filter((r) => r.depth === 1);
    const depth2 = rows.filter((r) => r.depth === 2);
    const phaseRows = depth1.length === 1 && depth2.length > 0 ? depth2 : depth1;
    const active =
      phaseRows.find((r) => !r.done && r.progress > 0 && r.progress < 100) ??
      phaseRows.find((r) => !r.done && r.progress < 100) ??
      null;
    if (!active) return { phaseName: null as string | null, uids: new Set<string>() };
    const byUid = new Map(rows.map((r) => [r.task.uid, r]));
    const uids = new Set<string>([active.task.uid]);
    for (const r of rows) {
      let cur: TaskRow | undefined = r;
      let guard = 0;
      while (cur && guard++ < 20) {
        if (cur.task.uid === active.task.uid) {
          uids.add(r.task.uid);
          break;
        }
        cur = cur.task.parentUid ? byUid.get(cur.task.parentUid) : undefined;
      }
    }
    return { phaseName: `${active.task.wbs ? `${active.task.wbs} ` : ''}${active.task.name}`, uids };
  }, [rows]);
  const blueFocusUids = highlightCurrentPhase ? currentPhaseInfo.uids : undefined;

  const visibleRows = useMemo(
    () => filterVisibleGanttRows(rows, collapsedUids),
    [rows, collapsedUids],
  );

  const items = useMemo(() => {
    const visibleSet = new Set(visibleRows.map((r) => r.task.id));
    return allItems.filter(({ r, cmp }) => {
      if (!visibleSet.has(r.task.id)) return false;
      if (onlyBase && (!cmp?.start || !cmp?.finish)) return false;
      return true;
    });
  }, [allItems, visibleRows, onlyBase]);

  const range = useMemo(() => {
    const ds = onlyBase
      ? allItems.flatMap(({ cmp }) => [cmp?.start, cmp?.finish])
      : allItems.flatMap(({ r, cmp }) => [r.current.start, r.current.finish, cmp?.start, cmp?.finish]);
    const lo = onlyBase ? minDate(...ds) : minDate(...ds, today);
    const hi = onlyBase ? maxDate(...ds) : maxDate(...ds, today);
    if (!lo || !hi) return null;
    const start = monthStart(lo);
    const end = addDays(nextMonth(hi), -1);
    const total = diffDays(start, end) + 1;
    const months: DateStr[] = [];
    for (let m = start; m <= end; m = nextMonth(m)) months.push(m);
    return { start, end, total, months };
  }, [allItems, today, onlyBase]);

  // 量測每一列的位置與時間軸寬度（畫相依線用）
  useLayoutEffect(() => {
    if (!showLinks || !links?.length) return;
    const el = rowsRef.current;
    if (!el) return;
    const measure = () => {
      const first = el.querySelector('[data-gantt-uid]') as HTMLElement | null;
      const label = (first?.firstElementChild as HTMLElement | null)?.offsetWidth ?? 0;
      const rowsMap = new Map<string, { top: number; h: number }>();
      el.querySelectorAll<HTMLElement>('[data-gantt-uid]').forEach((n) => {
        rowsMap.set(n.dataset.ganttUid!, { top: n.offsetTop, h: n.offsetHeight });
      });
      setGeo((prev) => {
        const sameRows =
          prev &&
          prev.label === label &&
          prev.width === el.offsetWidth - label &&
          prev.rows.size === rowsMap.size &&
          [...rowsMap].every(([k, v]) => {
            const o = prev.rows.get(k);
            return o && o.top === v.top && o.h === v.h;
          });
        return sameRows ? prev : { label, width: el.offsetWidth - label, rows: rowsMap };
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showLinks, linksKey, visibleKey, collapsedUids, scale, onlyBase, viewMode, fontSize, customNameWidth]);

  if (!range) return <div className="py-8 text-center text-sm text-slate-500">沒有日期資料可畫甘特圖</div>;

  const hasCollapsible = collapsibleUids.length > 0;
  const hasLevel2Collapse = level2CollapseUids.length > 0;
  const allExpanded = collapsibleUids.every((uid) => !collapsedUids.has(uid));
  const atLevel2Only =
    hasLevel2Collapse &&
    collapsedUids.size === level2CollapseUids.length &&
    level2CollapseUids.every((uid) => collapsedUids.has(uid));
  const allCollapsed = hasCollapsible && collapsibleUids.every((uid) => collapsedUids.has(uid));

  const toggleRow = (uid: string) => {
    setCollapsedUids((prev) => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  };
  const expandAll = () => setCollapsedUids(new Set());
  const collapseToLevel2 = () => setCollapsedUids(new Set(level2CollapseUids));
  const collapseAll = () => setCollapsedUids(new Set(collapsibleUids));
  const handleDownloadPng = async () => {
    if (exportingPng || !range) return;
    setExportingPng(true);
    try {
      await exportGanttToPng({
        items,
        range,
        base,
        today,
        onlyBase,
        viewMode,
        fontSize,
        scale,
        showLinks,
        links,
        collapsedUids,
        descendantCounts,
        highlightedUids: blueFocusUids,
        customNameWidthPx: customNameWidth,
      });
    } catch (err) {
      console.error('匯出高畫質甘特圖失敗:', err);
    } finally {
      setExportingPng(false);
    }
  };

  const pos = (d: DateStr) => (diffDays(range.start, d) / range.total) * 100;
  const span = (s: DateStr, f: DateStr) => ({ left: `${pos(s)}%`, width: `${Math.max(pos(addDays(f, 1)) - pos(s), 0.4)}%` });
  const scaleMeta = TIME_SCALE_META[scale];
  const isDetailed = viewMode === 'detailed';
  const isLarge = fontSize === 'large';
  const containerWrapCls = isDetailed
    ? scale === 'year'
      ? 'max-w-[1280px]'
      : scale === 'quarter'
        ? 'max-w-[1520px]'
        : 'w-full'
    : scaleMeta.wrapCls;
  const containerMinWCls = isDetailed
    ? isLarge
      ? 'min-w-[1360px]'
      : 'min-w-[1180px]'
    : scaleMeta.minWCls;
  const rowHCls = isLarge ? 'h-11 print:h-[22px]' : 'h-9 print:h-[18px]';
  const headerHCls = isLarge ? 'h-9 print:h-6' : 'h-7 print:h-5';
  const headerLeadCls = isLarge ? 'leading-9 print:leading-6' : 'leading-7 print:leading-5';
  const nameTextCls = isLarge ? 'text-base print:text-xs' : 'text-sm print:text-[10px]';
  const cellTextCls = isLarge ? 'text-sm font-semibold print:text-[11px]' : 'text-xs font-medium print:text-[10px]';
  const colW = isLarge
    ? { name: 'w-64', dur: 'w-[86px]', date: 'w-[104px]', owner: 'w-[82px]', pct: 'w-[78px]' }
    : { name: 'w-56', dur: 'w-[74px]', date: 'w-[88px]', owner: 'w-[68px]', pct: 'w-[68px]' };
  const defaultNamePx = isDetailed ? (isLarge ? 256 : 224) : isLarge ? 320 : 288;
  const nameColPx = customNameWidth ?? defaultNamePx;

  /** 左右拖曳調整「任務／名稱」欄寬 */
  const startResizeNameCol = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = nameColPx;
    setResizingCol(true);
    const onMove = (ev: PointerEvent) => {
      const next = Math.min(680, Math.max(180, Math.round(startW + (ev.clientX - startX))));
      setCustomNameWidth(next);
    };
    const onUp = () => {
      setResizingCol(false);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  /** 雙擊分隔線：自動調整至剛好完整顯示目前最長的項目名稱 */
  const autoFitNameCol = () => {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const fontPx = isLarge ? 16 : 14;
    if (ctx) ctx.font = `700 ${fontPx}px "Microsoft JhengHei", "PingFang TC", sans-serif`;
    let maxW = defaultNamePx;
    for (const { r } of items) {
      const label = `${r.task.wbs ? `${r.task.wbs} ` : ''}${r.task.name}`;
      const textW = ctx ? ctx.measureText(label).width : label.length * fontPx;
      const indentPx = 10 + (r.depth - 1) * 13;
      const extraPx = (!r.isLeaf ? 24 : 0) + (!isDetailed && !onlyBase ? 92 : 24);
      maxW = Math.max(maxW, Math.ceil(indentPx + textW + extraPx));
    }
    setCustomNameWidth(Math.min(680, Math.max(200, maxW)));
  };
  const monthLabel = (m: DateStr, i: number): string | null => {
    const mm = +m.slice(5, 7);
    const yy = m.slice(2, 4);
    if (scale === 'year') {
      if (mm === 1) return m.slice(0, 4);
      if (mm === 7) return `${yy}/07`;
      return i === 0 ? `${yy}/${m.slice(5, 7)}` : null;
    }
    if (scale === 'quarter') {
      if (mm === 1 || mm === 4 || mm === 7 || mm === 10) return `${yy} Q${Math.floor((mm - 1) / 3) + 1}`;
      return i === 0 ? `${yy}/${m.slice(5, 7)}` : null;
    }
    const every = range.months.length > 30 ? 3 : range.months.length > 18 ? 2 : 1;
    return i % every === 0 ? m.slice(2, 7).replace('-', '/') : null;
  };
  const showTodayLine = !onlyBase || (today >= range.start && today <= range.end);
  const todayLeft = `${pos(today)}%`;
  const baseLabel = base === 'baseline' ? '開案版本' : '上次檢討';

  const isNotYetStarted = (r: TaskRow, cmp: { start: DateStr | null; finish: DateStr | null } | null) => {
    const cur = r.current;
    const delay = cmp?.finish && cur.finish ? diffDays(cmp.finish, cur.finish) : null;
    return (
      r.depth > 1 &&
      !r.done &&
      r.progress === 0 &&
      !r.task.actualStart &&
      !!cur.start &&
      cur.start > today &&
      (delay === null || delay <= 0) &&
      r.pushedDays === 0
    );
  };

  const linkSegs: Seg[] = [];
  if (showLinks && links?.length && geo && geo.width > 0) {
    const byUid = new Map(items.map((item) => [item.r.task.uid, item]));
    const px = (d: DateStr) => (pos(d) / 100) * geo.width;
    const pxEnd = (d: DateStr) => (pos(addDays(d, 1)) / 100) * geo.width;
    const yOf = (item: { r: TaskRow; cmp: { start: DateStr | null; finish: DateStr | null } | null }) => {
      const g = geo.rows.get(item.r.task.uid);
      if (!g) return null;
      if (onlyBase) return g.top + g.h * 0.5;
      if (isNotYetStarted(item.r, item.cmp) && item.cmp?.start && item.cmp?.finish) {
        return g.top + g.h * 0.18 + 2;
      }
      return g.top + g.h * (item.r.depth === 1 ? 0.48 : 0.44) + (item.r.depth === 1 ? 4 : 6);
    };
    for (const l of links) {
      const pi = byUid.get(l.predId);
      const qi = byUid.get(l.succId);
      if (!pi || !qi) continue;
      const pSpan = onlyBase ? pi.cmp : pi.r.current;
      const qSpan = onlyBase ? qi.cmp : qi.r.current;
      if (!pSpan?.start || !pSpan?.finish || !qSpan?.start || !qSpan?.finish) continue;
      const y1 = yOf(pi);
      const y2 = yOf(qi);
      if (y1 === null || y2 === null) continue;
      const fromEnd = l.type === 'FS' || l.type === 'FF';
      const toEnd = l.type === 'FF' || l.type === 'SF';
      const x1 = fromEnd ? pxEnd(pSpan.finish) : px(pSpan.start);
      const x2 = toEnd ? pxEnd(qSpan.finish) : px(qSpan.start);
      const out = fromEnd ? 6 : -6; // 先往外走一小段
      const into = toEnd ? 6 : -6; // 從外側接近
      const xa = x1 + out;
      const xb = x2 + into;
      const midY = y2 > y1 ? y2 - geo.rows.get(qi.r.task.uid)!.h * 0.45 : y2 + geo.rows.get(qi.r.task.uid)!.h * 0.45;
      const d =
        (fromEnd && !toEnd && xb >= xa) || (!fromEnd && !toEnd && xb <= xa) || (toEnd && fromEnd && xb >= xa)
          ? `M${x1},${y1} H${xa} V${y2} H${x2}`
          : `M${x1},${y1} H${xa} V${midY} H${xb} V${y2} H${x2}`;
      linkSegs.push({ d, red: !onlyBase && (qi.r.pushedDays > 0 || qi.r.autoShifted), ax: x2, ay: y2, dir: toEnd ? -1 : 1 });
    }
  }

  return (
    <div className="review-print-color">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm font-semibold text-slate-800 print:mb-1 print:gap-x-3 print:text-[10px]">
        <span className="flex items-center gap-1.5">
          <span className={`inline-block w-6 rounded ${onlyBase ? 'h-2.5 bg-slate-500' : 'h-1 bg-slate-400'}`} />
          {baseLabel}
        </span>
        {!onlyBase && (
          <>
            <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-6 rounded-sm bg-blue-500" />目前（進行中／預估）</span>
            <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-6 rounded-sm bg-emerald-500" />已完成</span>
            <span className="flex items-center gap-1.5"><span className="inline-block h-2.5 w-6 rounded-sm bg-red-500" />{base === 'baseline' ? '自身延誤（需寫 F/A）' : '延誤段'}</span>
            {base === 'baseline' && (
              <span className="flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-6 rounded-sm bg-orange-400" />
                <span className="inline-block w-5 border-t-2 border-dashed border-orange-400" />
                被前置任務推遲
              </span>
            )}
          </>
        )}
        {showTodayLine && <span className="flex items-center gap-1.5"><span className="inline-block h-3 w-0.5 bg-red-600" />今天 {fmtDate(today)}</span>}
        {links && links.length > 0 && (
          <button
            type="button"
            onClick={toggleLinks}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs font-medium transition print:hidden ${
              showLinks ? 'border-blue-400 bg-blue-50 text-blue-700' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
            }`}
            title="畫出任務之間的相依（前置 → 後續）；紅線＝被前面任務推遲"
          >
            <GitBranch className="h-3.5 w-3.5" />
            {showLinks ? '相依線：隱藏' : '相依線：顯示'}
          </button>
        )}
        <div
          className="inline-flex items-center rounded-md border border-slate-300 bg-white p-0.5 text-xs font-semibold print:hidden"
          role="group"
          aria-label="版面模式"
          title="精簡：任務＋完成度＋延遲天數；詳細：顯示工期、開始／完成日期、負責人、完成%與實際完成日"
        >
          <span className="px-1.5 text-[11px] font-medium text-slate-500">版面</span>
          {(
            [
              ['compact', '精簡'],
              ['detailed', '詳細'],
            ] as const
          ).map(([m, lbl]) => (
            <button
              key={m}
              type="button"
              onClick={() => setViewMode(m)}
              className={`rounded px-2 py-0.5 transition ${
                viewMode === m ? 'bg-slate-800 text-white' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
        <div
          className="inline-flex items-center rounded-md border border-slate-300 bg-white p-0.5 text-xs font-semibold print:hidden"
          role="group"
          aria-label="字體大小"
          title="切換甘特圖文字大小（選「大」方便截圖貼簡報更清晰）"
        >
          <span className="px-1.5 text-[11px] font-medium text-slate-500">字體</span>
          {(
            [
              ['normal', '一般'],
              ['large', '大'],
            ] as const
          ).map(([sz, lbl]) => (
            <button
              key={sz}
              type="button"
              onClick={() => setFontSize(sz)}
              className={`rounded px-2 py-0.5 transition ${
                fontSize === sz ? 'bg-slate-800 text-white' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
        <div
          className="inline-flex items-center rounded-md border border-slate-300 bg-white p-0.5 text-xs font-semibold print:hidden"
          role="group"
          aria-label="時間比例"
          title="切換甘特圖寬度與刻度比例（選「季」或「年」收緊寬度，截圖貼簡報時左邊文字更大）"
        >
          <span className="px-1.5 text-[11px] font-medium text-slate-500">比例</span>
          {(['month', 'quarter', 'year'] as TimeScale[]).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => setScale(s)}
              title={TIME_SCALE_META[s].title}
              className={`rounded px-2 py-0.5 transition ${
                scale === s ? 'bg-slate-800 text-white' : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              {TIME_SCALE_META[s].label}
            </button>
          ))}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-1.5 print:hidden">
          <button
            type="button"
            onClick={handleDownloadPng}
            disabled={exportingPng}
            title="下載 Canva 16:9 簡報客製高畫質圖片（3x 解析度、大字高對比、比例剛好填滿簡報上半部）"
            className="inline-flex items-center gap-1 rounded-md border border-blue-300 bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700 transition hover:bg-blue-100 disabled:cursor-wait disabled:opacity-60"
          >
            <ImageDown className="h-3.5 w-3.5" />
            {exportingPng ? '產生中…' : '下載簡報圖 (Canva 3x)'}
          </button>
          {currentPhaseInfo.phaseName && (
            <button
              type="button"
              onClick={() => setHighlightCurrentPhase((v) => !v)}
              aria-pressed={highlightCurrentPhase}
              title={`開會聚焦：將目前階段「${currentPhaseInfo.phaseName}」與子項目整段改以藍色字體標示（下載簡報圖亦會同步呈現）`}
              className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-0.5 text-xs font-semibold transition ${
                highlightCurrentPhase
                  ? 'border-blue-600 bg-blue-600 text-white'
                  : 'border-slate-300 bg-white text-blue-700 hover:bg-blue-50'
              }`}
            >
              {highlightCurrentPhase ? `✓ 標示目前階段` : `標示目前階段`}
            </button>
          )}
          {hasBaselineData && (
              <button
                type="button"
                onClick={() => setBaselineOnly((v) => !v)}
                aria-pressed={onlyBase}
                title={`切換只顯示${baseLabel}（時間軸自動縮回${baseLabel}期程，方便截圖對照）`}
                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-0.5 text-xs font-semibold transition ${
                  onlyBase
                    ? 'border-slate-800 bg-slate-800 text-white'
                    : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
                }`}
              >
                {onlyBase ? `✓ 僅顯示${baseLabel}` : `僅顯示${baseLabel}`}
              </button>
            )}
            {hasCollapsible && (
              <>
                <button
                  type="button"
                  onClick={expandAll}
                  disabled={allExpanded}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronsUpDown className="h-3.5 w-3.5" />
                  階段全部展開
                </button>
                {hasLevel2Collapse && (
                  <button
                    type="button"
                    onClick={collapseToLevel2}
                    disabled={atLevel2Only}
                    title="保留第 1、2 階（1.1、1.2、1.3…），收合更深子任務"
                    className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ListTree className="h-3.5 w-3.5" />
                    縮至第二階
                  </button>
                )}
                <button
                  type="button"
                  onClick={collapseAll}
                  disabled={allCollapsed}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2 py-0.5 text-xs font-medium text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronsDownUp className="h-3.5 w-3.5" />
                  階段全部縮起
                </button>
              </>
            )}
          </div>
      </div>

      <div className={`overflow-x-auto rounded-lg border border-slate-200 transition-all print:max-w-none print:overflow-visible print:rounded ${containerWrapCls}`}>
        <div className={`${containerMinWCls} print:min-w-0`}>
          {/* 時間刻度（月／季／年） */}
          <div className={`flex border-b border-slate-300 bg-slate-100 font-bold text-slate-800 ${isLarge ? 'text-sm print:text-xs' : 'text-xs print:text-[10px]'}`}>
            {isDetailed ? (
              <div className="sticky left-0 z-10 flex shrink-0 items-center border-r border-slate-300 bg-slate-100 print:static">
                <div
                  className="relative flex shrink-0 items-center justify-between border-r border-slate-200 px-2.5 py-1.5 print:w-52 print:py-0.5"
                  style={{ width: `${nameColPx}px` }}
                >
                  <span>名稱</span>
                  <span className="text-[10px] font-normal text-slate-400 print:hidden">↔ 可拉寬</span>
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="拖曳調整名稱欄寬，雙擊自動符合最長名稱"
                    title="左右拖曳調整欄寬；雙擊自動符合最長名稱"
                    onPointerDown={startResizeNameCol}
                    onDoubleClick={autoFitNameCol}
                    className={`absolute right-0 top-0 z-20 h-full w-2 cursor-col-resize select-none transition print:hidden ${
                      resizingCol ? 'bg-blue-500/70' : 'hover:bg-blue-400/60'
                    }`}
                  />
                </div>
                <div className={`${colW.dur} shrink-0 border-r border-slate-200 px-1.5 py-1.5 text-center print:py-0.5`}>工期</div>
                <div className={`${colW.date} shrink-0 border-r border-slate-200 px-1.5 py-1.5 text-center print:py-0.5`}>開始日期</div>
                <div className={`${colW.date} shrink-0 border-r border-slate-200 px-1.5 py-1.5 text-center print:py-0.5`}>完成日期</div>
                <div className={`${colW.owner} shrink-0 border-r border-slate-200 px-1.5 py-1.5 text-center print:py-0.5`}>負責</div>
                <div className={`${colW.pct} shrink-0 border-r border-slate-200 px-1.5 py-1.5 text-center print:py-0.5`}>%</div>
                <div className={`${colW.date} shrink-0 px-1.5 py-1.5 text-center print:py-0.5`}>實際完成日</div>
              </div>
            ) : (
              <div
                className="sticky left-0 z-10 relative flex shrink-0 items-center justify-between border-r border-slate-300 bg-slate-100 px-2.5 py-1.5 print:static print:w-52 print:py-0.5"
                style={{ width: `${nameColPx}px` }}
              >
                <span>任務</span>
                <span className="text-[10px] font-normal text-slate-400 print:hidden">↔ 可拉寬</span>
                <div
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="拖曳調整任務欄寬，雙擊自動符合最長名稱"
                  title="左右拖曳調整欄寬；雙擊自動符合最長名稱"
                  onPointerDown={startResizeNameCol}
                  onDoubleClick={autoFitNameCol}
                  className={`absolute right-0 top-0 z-20 h-full w-2 cursor-col-resize select-none transition print:hidden ${
                    resizingCol ? 'bg-blue-500/70' : 'hover:bg-blue-400/60'
                  }`}
                />
              </div>
            )}
            <div className={`relative flex-1 ${headerHCls}`}>
              {range.months.map((m, i) => {
                const lbl = monthLabel(m, i);
                return (
                  <div
                    key={m}
                    className={`absolute top-0 h-full border-l ${lbl ? 'border-slate-300' : 'border-slate-200/60'}`}
                    style={{ left: `${pos(m)}%` }}
                  >
                    {lbl && <span className={`ml-1.5 whitespace-nowrap ${headerLeadCls}`}>{lbl}</span>}
                  </div>
                );
              })}
            </div>
          </div>

          <div ref={rowsRef} className="relative">
          {items.map(({ r, cmp }) => {
            const cur = r.current;
            const isPhase = r.depth === 1;
            const canCollapse = !r.isLeaf;
            const isCollapsed = canCollapse && collapsedUids.has(r.task.uid);
            const hiddenCount = isCollapsed ? (descendantCounts.get(r.task.uid) ?? 0) : 0;
            const barColor = isPhase ? 'bg-slate-700' : r.done ? 'bg-emerald-500' : 'bg-blue-500';
            const late = cmp?.finish && cur.finish && cur.finish > cmp.finish && cur.start;
            const lateStart = late ? maxDate(addDays(cmp!.finish!, 1), cur.start)! : null;
            const delay = cmp?.finish && cur.finish ? diffDays(cmp.finish, cur.finish) : null;
            // 一般任務、和開案版本比：延誤拆成「被前置推遲」與「自身延誤」
            const split = base === 'baseline' && !canCollapse && late && lateStart && delay !== null && delay > 0;
            const pushed = split ? Math.min(r.pushedDays, delay!) : 0;
            const own = split ? delay! - pushed : 0;
            const redStart = split && own > 0 ? maxDate(lateStart!, addDays(cur.finish!, -own + 1))! : null;
            const orangeEnd = split && pushed > 0 ? (redStart ? addDays(redStart, -1) : cur.finish!) : null;
            const gapStart = split && pushed > 0 ? addDays(cmp!.finish!, 1) : null;
            const gapEnd = gapStart && cur.start && cur.start > gapStart ? addDays(cur.start, -1) : null;
            const dispStart = onlyBase ? cmp?.start : cur.start;
            const dispFinish = onlyBase ? cmp?.finish : cur.finish;
            const actualFinishText = r.task.actualFinish
              ? fmtDate(r.task.actualFinish)
              : canCollapse && r.done && cur.finish
                ? fmtDate(cur.finish)
                : 'NA';
            const durationText =
              r.task.durationDays > 0 || r.isLeaf ? `${r.task.durationDays} 工作日` : '—';
            const isBlueFocus = !!blueFocusUids?.has(r.task.uid);
            const nameNode = canCollapse ? (
              <button
                type="button"
                onClick={() => toggleRow(r.task.uid)}
                aria-expanded={!isCollapsed}
                aria-label={`${isCollapsed ? '展開' : '縮起'} ${r.task.name}`}
                className="flex min-w-0 flex-1 items-center gap-1 text-left hover:text-blue-700"
                title={`${r.task.wbs} ${r.task.name}（點擊${isCollapsed ? '展開' : '縮起'}）`}
              >
                {isCollapsed ? (
                  <ChevronRight className={`h-4 w-4 shrink-0 print:hidden ${isBlueFocus ? 'text-blue-700' : 'text-slate-600'}`} />
                ) : (
                  <ChevronDown className={`h-4 w-4 shrink-0 print:hidden ${isBlueFocus ? 'text-blue-700' : 'text-slate-600'}`} />
                )}
                <span className={`min-w-0 flex-1 truncate ${isBlueFocus ? 'font-extrabold text-blue-700' : isPhase ? 'font-extrabold text-slate-900' : 'font-bold text-slate-900'}`}>
                  {r.task.wbs && <span className={`mr-1 font-bold ${isBlueFocus ? 'text-blue-700' : 'text-slate-600'}`}>{r.task.wbs}</span>}
                  {r.task.name}
                </span>
                {isCollapsed && hiddenCount > 0 && (
                  <span className={`shrink-0 rounded px-1.5 text-xs font-bold print:hidden ${isBlueFocus ? 'bg-blue-100 text-blue-700' : 'bg-slate-200 text-slate-700'}`}>
                    +{hiddenCount}
                  </span>
                )}
              </button>
            ) : (
              <span
                className={`min-w-0 flex-1 truncate ${isBlueFocus ? 'font-bold text-blue-700' : isPhase ? 'font-extrabold text-slate-900' : 'font-semibold text-slate-800'}`}
                title={`${r.task.wbs} ${r.task.name}`}
              >
                {r.task.wbs && <span className={`mr-1 font-bold ${isBlueFocus ? 'text-blue-700' : 'text-slate-600'}`}>{r.task.wbs}</span>}
                {r.task.name}
              </span>
            );
            return (
              <div
                key={r.task.id}
                data-gantt-uid={r.task.uid}
                className={`flex border-b border-slate-100 last:border-b-0 print:break-inside-avoid ${
                  highlightUid === r.task.uid
                    ? 'bg-amber-50 ring-2 ring-inset ring-amber-300'
                    : isBlueFocus
                      ? 'bg-blue-50/50'
                      : isPhase
                        ? 'bg-slate-50/70'
                        : ''
                }`}
              >
                {isDetailed ? (
                  <div
                    className="sticky left-0 z-10 flex shrink-0 items-center border-r border-slate-200 print:static"
                    style={{ backgroundColor: isBlueFocus ? '#eff6ff' : isPhase ? '#f8fafc' : '#fff' }}
                  >
                    <div
                      className={`flex shrink-0 items-center gap-1 border-r border-slate-100 px-2.5 py-1 print:w-52 print:py-0 ${nameTextCls}`}
                      style={{ width: `${nameColPx}px`, paddingLeft: `${0.5 + (r.depth - 1) * 0.75}rem` }}
                    >
                      {nameNode}
                    </div>
                    <div className={`${colW.dur} shrink-0 border-r border-slate-100 px-1.5 text-center tabular-nums ${isBlueFocus ? 'font-bold text-blue-700' : 'text-slate-700'} ${cellTextCls}`}>
                      {durationText}
                    </div>
                    <div className={`${colW.date} shrink-0 border-r border-slate-100 px-1.5 text-center tabular-nums ${isBlueFocus ? 'font-bold text-blue-700' : 'text-slate-800'} ${cellTextCls}`}>
                      {fmtDate(dispStart)}
                    </div>
                    <div className={`${colW.date} shrink-0 border-r border-slate-100 px-1.5 text-center tabular-nums ${isBlueFocus ? 'font-bold text-blue-700' : 'text-slate-800'} ${cellTextCls}`}>
                      {fmtDate(dispFinish)}
                    </div>
                    <div className={`${colW.owner} shrink-0 truncate border-r border-slate-100 px-1.5 text-center ${isBlueFocus ? 'font-bold text-blue-700' : 'text-slate-700'} ${cellTextCls}`} title={r.task.owner || ''}>
                      {r.task.owner || ''}
                    </div>
                    <div className={`${colW.pct} shrink-0 border-r border-slate-100 px-1 text-center tabular-nums ${cellTextCls}`}>
                      {onlyBase ? (
                        <span className={isBlueFocus ? 'font-bold text-blue-700' : 'text-slate-400'}>—</span>
                      ) : (
                        <span className={isBlueFocus ? 'font-bold text-blue-700' : r.progress >= 100 ? 'font-bold text-emerald-700' : 'font-bold text-slate-800'}>
                          {r.progress}%
                          {delay !== null && delay > 0 && (
                            <span className={`ml-0.5 text-[10px] font-extrabold ${isBlueFocus ? 'text-blue-700' : 'text-red-600'}`}>+{delay}</span>
                          )}
                        </span>
                      )}
                    </div>
                    <div className={`${colW.date} shrink-0 px-1.5 text-center tabular-nums ${isBlueFocus ? 'font-bold text-blue-700' : actualFinishText === 'NA' ? 'text-slate-400' : 'text-slate-800'} ${cellTextCls}`}>
                      {onlyBase ? '—' : actualFinishText}
                    </div>
                  </div>
                ) : (
                  <div
                    className={`sticky left-0 z-10 flex shrink-0 items-center gap-1.5 border-r border-slate-200 px-2.5 py-1.5 print:static print:w-52 print:py-0 print:leading-tight ${nameTextCls}`}
                    style={{ width: `${nameColPx}px`, paddingLeft: `${0.6 + (r.depth - 1) * 0.8}rem`, backgroundColor: isBlueFocus ? '#eff6ff' : isPhase ? '#f8fafc' : '#fff' }}
                  >
                    {nameNode}
                    {!onlyBase && (
                      <>
                        <span
                          className={`shrink-0 font-bold tabular-nums ${isLarge ? 'text-sm print:text-[10px]' : 'text-xs print:text-[9px]'} ${
                            isBlueFocus ? 'text-blue-700' : r.progress >= 100 ? 'text-emerald-700' : canCollapse ? 'text-slate-800' : 'text-slate-700'
                          }`}
                          title={canCollapse ? `完成 ${r.progress}%（子任務依工期加權彙整）` : `完成 ${r.progress}%`}
                        >
                          {r.progress}%
                        </span>
                        {delay !== null && delay !== 0 && (
                          <span
                            className={`shrink-0 font-extrabold ${isLarge ? 'text-sm print:text-[10px]' : 'text-xs print:text-[9px]'} ${isBlueFocus ? 'text-blue-700' : delay > 0 ? 'text-red-600' : 'text-emerald-700'}`}
                            title={split && pushed > 0 ? `延誤 ${delay} 天＝被前置推遲 ${pushed} 天＋自身延誤 ${own} 天` : undefined}
                          >
                            {delay > 0 ? `+${delay}` : delay}
                            {split && pushed > 0 && <span className={`ml-0.5 font-bold ${isBlueFocus ? 'text-blue-700' : 'text-orange-600'}`}>(推{pushed})</span>}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                )}
                <div className={`relative flex-1 ${rowHCls}`}>
                  {onlyBase ? (
                    cmp?.start && cmp.finish && (
                      <div
                        className={`absolute top-1/2 -translate-y-1/2 rounded-sm ${isPhase ? 'h-2.5 bg-slate-700 print:h-1.5' : 'h-3 bg-slate-500 print:h-2'}`}
                        style={span(cmp.start, cmp.finish)}
                        title={`${baseLabel}：${fmtDate(cmp.start)} – ${fmtDate(cmp.finish)}`}
                      />
                    )
                  ) : (
                    <>
                      {cmp?.start && cmp.finish && (
                        <div className="absolute h-1 rounded bg-slate-400 print:h-[3px]" style={{ ...span(cmp.start, cmp.finish), top: '18%' }} title={`${baseLabel}：${fmtDate(cmp.start)} – ${fmtDate(cmp.finish)}`} />
                      )}
                      {cur.start && cur.finish && !isNotYetStarted(r, cmp) && (
                        <div
                          className={`absolute rounded-sm ${barColor} ${isPhase ? 'h-2 print:h-1.5' : 'h-3 print:h-2'}`}
                          style={{ ...span(cur.start, cur.finish), top: isPhase ? '48%' : '44%' }}
                          title={`目前：${fmtDate(cur.start)} – ${fmtDate(cur.finish)}`}
                        />
                      )}
                      {split && gapStart && gapEnd && (
                        <div
                          className="absolute border-t-2 border-dashed border-orange-400"
                          style={{ ...span(gapStart, gapEnd), top: 'calc(44% + 5px)', height: 0 }}
                          title={`被前置任務推遲：${fmtDate(gapStart)} – ${fmtDate(gapEnd)}`}
                        />
                      )}
                      {/* 有推遲空檔時，Bar 本身就是工作時間（維持原色）；與原定時段重疊時，超出原定的推遲段才塗橘色 */}
                      {split && orangeEnd && !gapEnd && lateStart! <= orangeEnd && (
                        <div
                          className="absolute h-3 rounded-sm bg-orange-400 print:h-2"
                          style={{ ...span(lateStart!, orangeEnd), top: '44%' }}
                          title={`被前置任務推遲（${pushed} 天）`}
                        />
                      )}
                      {split && redStart && redStart <= cur.finish! && (
                        <div
                          className="absolute h-3 rounded-sm bg-red-500 print:h-2"
                          style={{ ...span(redStart, cur.finish!), top: '44%' }}
                          title={`自身延誤 ${own} 天（需寫 F/A）：${fmtDate(redStart)} – ${fmtDate(cur.finish)}`}
                        />
                      )}
                      {!split && late && lateStart && lateStart <= cur.finish! && (
                        <div
                          className={`absolute rounded-sm bg-red-500 ${isPhase ? 'h-2 print:h-1.5' : 'h-3 print:h-2'}`}
                          style={{ ...span(lateStart, cur.finish!), top: isPhase ? '48%' : '44%' }}
                          title={`延誤段：${fmtDate(lateStart)} – ${fmtDate(cur.finish)}`}
                        />
                      )}
                    </>
                  )}
                  {showTodayLine && <div className="absolute top-0 h-full w-0.5 bg-red-600/80" style={{ left: todayLeft }} />}
                </div>
              </div>
            );
          })}
          {showLinks && geo && linkSegs.length > 0 && (
            <svg
              className="pointer-events-none absolute top-0 z-[5]"
              style={{ left: geo.label, width: geo.width, height: '100%' }}
              aria-hidden="true"
            >
              {linkSegs.map((g, i) => (
                <g key={i} className={g.red ? 'text-red-500' : 'text-blue-600'}>
                  <path d={g.d} fill="none" stroke="currentColor" strokeWidth={1.2} opacity={0.85} />
                  <path
                    d={`M${g.ax},${g.ay} l${-5 * g.dir},-3.5 l0,7 z`}
                    fill="currentColor"
                  />
                </g>
              ))}
            </svg>
          )}
          </div>
        </div>
      </div>
    </div>
  );
}
