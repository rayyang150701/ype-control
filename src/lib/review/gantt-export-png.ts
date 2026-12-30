/**
 * 檢討頁甘特圖高畫質 PNG（3x 解析度）純 Canvas 2D 匯出器。
 *
 * 直接依甘特圖資料模型繪製（不依賴截圖套件），確保：
 * - 3x Retina 等級銳利文字，貼進 Canva／簡報不模糊
 * - 完整輸出全部欄位與列（不受捲軸或螢幕寬度裁切）
 * - 與畫面當下的版面（精簡／詳細）、字體（一般／大）、比例（月／季／年）、
 *   「僅顯示開案版本」、階段收合與相依線設定完全一致
 */
import type { CompareBase, DateRange, TaskRow } from './calc';
import { addDays, diffDays, fmtDate, maxDate } from './dates';
import type { DateStr } from './types';

export interface GanttExportItem {
  r: TaskRow;
  cmp: DateRange | null;
}

export interface GanttPngExportOptions {
  items: GanttExportItem[];
  range: { start: DateStr; end: DateStr; total: number; months: DateStr[] };
  base: CompareBase;
  today: DateStr;
  onlyBase: boolean;
  viewMode: 'compact' | 'detailed';
  fontSize: 'normal' | 'large';
  scale: 'month' | 'quarter' | 'year';
  showLinks: boolean;
  links?: { predId: string; succId: string; type: 'FS' | 'SS' | 'FF' | 'SF' }[];
  collapsedUids: Set<string>;
  descendantCounts: Map<string, number>;
}

const FONT_FAMILY = '"Microsoft JhengHei", "PingFang TC", "Noto Sans TC", "Segoe UI", sans-serif';

function monthLabel(m: DateStr, i: number, scale: 'month' | 'quarter' | 'year', totalMonths: number): string | null {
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
  const every = totalMonths > 30 ? 3 : totalMonths > 18 ? 2 : 1;
  return i % every === 0 ? m.slice(2, 7).replace('-', '/') : null;
}

function drawRoundedRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
  ctx.fill();
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 8) return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ell = '…';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + ell).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo) + ell;
}

export async function exportGanttToPng(opts: GanttPngExportOptions): Promise<string> {
  const { items, range, base, today, onlyBase, viewMode, fontSize, scale, showLinks, links, collapsedUids, descendantCounts } = opts;
  const isDetailed = viewMode === 'detailed';
  const isLarge = fontSize === 'large';

  // 尺寸配置（邏輯像素）
  const pad = 20;
  const legendH = 34;
  const headerH = isLarge ? 38 : 30;
  const rowH = isLarge ? 44 : 36;
  const nameFontPx = isLarge ? 16 : 14;
  const cellFontPx = isLarge ? 14 : 12;
  const tickFontPx = isLarge ? 13 : 11;

  const colW = isLarge
    ? { name: 270, dur: 88, start: 108, finish: 108, owner: 84, pct: 84, actual: 108 }
    : { name: 230, dur: 76, start: 92, finish: 92, owner: 70, pct: 74, actual: 92 };
  const compactLabelW = isLarge ? 340 : 300;
  const leftW = isDetailed
    ? colW.name + colW.dur + colW.start + colW.finish + colW.owner + colW.pct + colW.actual
    : compactLabelW;

  const chartW =
    scale === 'year'
      ? isLarge ? 560 : 500
      : scale === 'quarter'
        ? isLarge ? 760 : 700
        : Math.max(820, Math.min(1100, range.months.length * 56));

  const tableW = leftW + chartW;
  const tableH = headerH + items.length * rowH;
  const logicalW = pad * 2 + tableW;
  const logicalH = pad * 2 + legendH + tableH;

  // 3x 高解析度（若超過瀏覽器單邊上限 16000px 自動降倍率）
  const dpr = Math.min(3, Math.floor(16000 / Math.max(logicalW, logicalH)) || 1);

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(logicalW * dpr);
  canvas.height = Math.round(logicalH * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('無法建立 Canvas 繪圖環境');

  ctx.scale(dpr, dpr);
  ctx.textBaseline = 'middle';

  // 白底
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, logicalW, logicalH);

  const baseLabel = base === 'baseline' ? '開案版本' : '上次檢討';
  const showTodayLine = !onlyBase || (today >= range.start && today <= range.end);

  // ── 1. 頂部圖例列 ──
  let lx = pad;
  const ly = pad + legendH / 2 - 2;
  ctx.font = `700 ${cellFontPx}px ${FONT_FAMILY}`;

  const drawLegendItem = (color: string, label: string, h: number, dashed = false) => {
    if (dashed) {
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(lx, ly);
      ctx.lineTo(lx + 22, ly);
      ctx.stroke();
      ctx.restore();
    } else {
      ctx.fillStyle = color;
      drawRoundedRect(ctx, lx, ly - h / 2, 22, h, 2);
    }
    lx += 28;
    ctx.fillStyle = '#1e293b';
    ctx.fillText(label, lx, ly);
    lx += ctx.measureText(label).width + 18;
  };

  drawLegendItem(onlyBase ? '#64748b' : '#94a3b8', baseLabel, onlyBase ? 10 : 4);
  if (!onlyBase) {
    drawLegendItem('#3b82f6', '目前（進行中／預估）', 10);
    drawLegendItem('#10b981', '已完成', 10);
    drawLegendItem('#ef4444', base === 'baseline' ? '自身延誤（需寫 F/A）' : '延誤段', 10);
    if (base === 'baseline') {
      drawLegendItem('#fb923c', '被前置任務推遲', 10);
    }
  }
  if (showTodayLine) {
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(lx, ly - 7, 2, 14);
    lx += 8;
    ctx.fillStyle = '#1e293b';
    ctx.fillText(`今天 ${fmtDate(today)}`, lx, ly);
  }

  // ── 2. 表格外框與表頭 ──
  const tableX = pad;
  const tableY = pad + legendH;

  ctx.fillStyle = '#f1f5f9';
  ctx.fillRect(tableX, tableY, tableW, headerH);

  ctx.font = `700 ${cellFontPx}px ${FONT_FAMILY}`;
  ctx.fillStyle = '#1e293b';
  const headMidY = tableY + headerH / 2;

  if (isDetailed) {
    const cols: { label: string; w: number; align: 'left' | 'center' }[] = [
      { label: '名稱', w: colW.name, align: 'left' },
      { label: '工期', w: colW.dur, align: 'center' },
      { label: '開始日期', w: colW.start, align: 'center' },
      { label: '完成日期', w: colW.finish, align: 'center' },
      { label: '負責', w: colW.owner, align: 'center' },
      { label: '%', w: colW.pct, align: 'center' },
      { label: '實際完成日', w: colW.actual, align: 'center' },
    ];
    let cx = tableX;
    for (const c of cols) {
      if (c.align === 'center') {
        ctx.textAlign = 'center';
        ctx.fillText(c.label, cx + c.w / 2, headMidY);
      } else {
        ctx.textAlign = 'left';
        ctx.fillText(c.label, cx + 10, headMidY);
      }
      cx += c.w;
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, tableY);
      ctx.lineTo(cx, tableY + headerH);
      ctx.stroke();
    }
    ctx.textAlign = 'left';
  } else {
    ctx.fillText('任務', tableX + 10, headMidY);
  }

  // 時間軸刻度
  const chartX = tableX + leftW;
  const xOfDate = (d: DateStr) => chartX + (diffDays(range.start, d) / range.total) * chartW;
  const xOfDateEnd = (d: DateStr) => chartX + (diffDays(range.start, addDays(d, 1)) / range.total) * chartW;

  ctx.font = `700 ${tickFontPx}px ${FONT_FAMILY}`;
  range.months.forEach((m, i) => {
    const mx = xOfDate(m);
    const lbl = monthLabel(m, i, scale, range.months.length);
    ctx.strokeStyle = lbl ? '#cbd5e1' : '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(mx, tableY);
    ctx.lineTo(mx, tableY + headerH);
    ctx.stroke();
    if (lbl) {
      ctx.fillStyle = '#1e293b';
      ctx.fillText(lbl, mx + 5, headMidY);
    }
  });

  // 表頭底線
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(tableX, tableY + headerH);
  ctx.lineTo(tableX + tableW, tableY + headerH);
  ctx.stroke();

  // ── 3. 逐列繪製任務與甘特條 ──
  const rowCenterY = new Map<string, number>();

  items.forEach(({ r, cmp }, idx) => {
    const ry = tableY + headerH + idx * rowH;
    const midY = ry + rowH / 2;
    const cur = r.current;
    const isPhase = r.depth === 1;
    const canCollapse = !r.isLeaf;
    const isCollapsed = canCollapse && collapsedUids.has(r.task.uid);
    const hiddenCount = isCollapsed ? (descendantCounts.get(r.task.uid) ?? 0) : 0;

    // 列背景
    if (isPhase) {
      ctx.fillStyle = '#f8fafc';
      ctx.fillRect(tableX, ry, tableW, rowH);
    }

    // 列底線
    ctx.strokeStyle = '#f1f5f9';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(tableX, ry + rowH);
    ctx.lineTo(tableX + tableW, ry + rowH);
    ctx.stroke();

    // 月份直格線（極淡）
    range.months.forEach((m, i) => {
      const lbl = monthLabel(m, i, scale, range.months.length);
      if (!lbl) return;
      const mx = xOfDate(m);
      ctx.strokeStyle = '#f1f5f9';
      ctx.beginPath();
      ctx.moveTo(mx, ry);
      ctx.lineTo(mx, ry + rowH);
      ctx.stroke();
    });

    const delay = cmp?.finish && cur.finish ? diffDays(cmp.finish, cur.finish) : null;
    const late = cmp?.finish && cur.finish && cur.finish > cmp.finish && cur.start;
    const lateStart = late ? maxDate(addDays(cmp!.finish!, 1), cur.start)! : null;
    const split = base === 'baseline' && !canCollapse && late && lateStart && delay !== null && delay > 0;
    const pushed = split ? Math.min(r.pushedDays, delay!) : 0;
    const own = split ? delay! - pushed : 0;
    const redStart = split && own > 0 ? maxDate(lateStart!, addDays(cur.finish!, -own + 1))! : null;
    const orangeEnd = split && pushed > 0 ? (redStart ? addDays(redStart, -1) : cur.finish!) : null;
    const gapStart = split && pushed > 0 ? addDays(cmp!.finish!, 1) : null;
    const gapEnd = gapStart && cur.start && cur.start > gapStart ? addDays(cur.start, -1) : null;

    // 左側欄文字
    const indent = 10 + (r.depth - 1) * 12;
    const prefix = canCollapse ? (isCollapsed ? '▸ ' : '▾ ') : '';
    const wbsPrefix = r.task.wbs ? `${r.task.wbs} ` : '';
    const collapseSuffix = isCollapsed && hiddenCount > 0 ? ` (+${hiddenCount})` : '';
    const fullName = `${prefix}${wbsPrefix}${r.task.name}${collapseSuffix}`;

    ctx.font = `${isPhase || canCollapse ? '700' : '600'} ${nameFontPx}px ${FONT_FAMILY}`;
    ctx.fillStyle = isPhase ? '#0f172a' : '#1e293b';

    if (isDetailed) {
      const dispStart = onlyBase ? cmp?.start : cur.start;
      const dispFinish = onlyBase ? cmp?.finish : cur.finish;
      const actualFinishText = r.task.actualFinish
        ? fmtDate(r.task.actualFinish)
        : canCollapse && r.done && cur.finish
          ? fmtDate(cur.finish)
          : 'NA';
      const durationText = r.task.durationDays > 0 || r.isLeaf ? `${r.task.durationDays} 工作日` : '—';

      ctx.textAlign = 'left';
      ctx.fillText(truncateText(ctx, fullName, colW.name - indent - 8), tableX + indent, midY);

      ctx.font = `${isLarge ? '600' : '500'} ${cellFontPx}px ${FONT_FAMILY}`;
      ctx.textAlign = 'center';

      let cx = tableX + colW.name;
      const drawColDivider = (x: number) => {
        ctx.strokeStyle = '#f1f5f9';
        ctx.beginPath();
        ctx.moveTo(x, ry);
        ctx.lineTo(x, ry + rowH);
        ctx.stroke();
      };

      drawColDivider(cx);
      ctx.fillStyle = '#334155';
      ctx.fillText(durationText, cx + colW.dur / 2, midY);
      cx += colW.dur;

      drawColDivider(cx);
      ctx.fillStyle = '#1e293b';
      ctx.fillText(fmtDate(dispStart), cx + colW.start / 2, midY);
      cx += colW.start;

      drawColDivider(cx);
      ctx.fillText(fmtDate(dispFinish), cx + colW.finish / 2, midY);
      cx += colW.finish;

      drawColDivider(cx);
      ctx.fillStyle = '#334155';
      ctx.fillText(truncateText(ctx, r.task.owner || '', colW.owner - 8), cx + colW.owner / 2, midY);
      cx += colW.owner;

      drawColDivider(cx);
      if (onlyBase) {
        ctx.fillStyle = '#94a3b8';
        ctx.fillText('—', cx + colW.pct / 2, midY);
      } else {
        const pctStr = delay !== null && delay > 0 ? `${r.progress}% +${delay}` : `${r.progress}%`;
        ctx.font = `700 ${cellFontPx}px ${FONT_FAMILY}`;
        ctx.fillStyle = delay !== null && delay > 0 ? '#dc2626' : r.progress >= 100 ? '#047857' : '#1e293b';
        ctx.fillText(pctStr, cx + colW.pct / 2, midY);
      }
      cx += colW.pct;

      drawColDivider(cx);
      ctx.font = `${isLarge ? '600' : '500'} ${cellFontPx}px ${FONT_FAMILY}`;
      ctx.fillStyle = onlyBase || actualFinishText === 'NA' ? '#94a3b8' : '#1e293b';
      ctx.fillText(onlyBase ? '—' : actualFinishText, cx + colW.actual / 2, midY);
      ctx.textAlign = 'left';
    } else {
      // 精簡模式：右側放完成 % 與延遲天數
      let rightReserve = 10;
      if (!onlyBase) {
        ctx.font = `700 ${cellFontPx}px ${FONT_FAMILY}`;
        if (delay !== null && delay !== 0) {
          const dStr = delay > 0 ? `+${delay}` : `${delay}`;
          const dw = ctx.measureText(dStr).width;
          ctx.fillStyle = delay > 0 ? '#dc2626' : '#047857';
          ctx.textAlign = 'right';
          ctx.fillText(dStr, tableX + leftW - 10, midY);
          rightReserve += dw + 8;
        }
        const pStr = `${r.progress}%`;
        const pw = ctx.measureText(pStr).width;
        ctx.fillStyle = r.progress >= 100 ? '#047857' : '#334155';
        ctx.textAlign = 'right';
        ctx.fillText(pStr, tableX + leftW - rightReserve, midY);
        rightReserve += pw + 10;
        ctx.textAlign = 'left';
      }
      ctx.font = `${isPhase || canCollapse ? '700' : '600'} ${nameFontPx}px ${FONT_FAMILY}`;
      ctx.fillStyle = isPhase ? '#0f172a' : '#1e293b';
      ctx.fillText(truncateText(ctx, fullName, leftW - indent - rightReserve), tableX + indent, midY);
    }

    // 左側區分隔線
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(chartX, ry);
    ctx.lineTo(chartX, ry + rowH);
    ctx.stroke();

    // ── 甘特條 ──
    const barH = isPhase ? (isLarge ? 10 : 8) : (isLarge ? 14 : 12);
    const barY = onlyBase ? midY - barH / 2 : ry + rowH * (isPhase ? 0.48 : 0.44);
    rowCenterY.set(r.task.uid, barY + barH / 2);

    const drawBar = (s: DateStr, f: DateStr, y: number, h: number, color: string) => {
      const x1 = xOfDate(s);
      const x2 = xOfDateEnd(f);
      const w = Math.max(x2 - x1, 3);
      ctx.fillStyle = color;
      drawRoundedRect(ctx, x1, y, w, h, 2.5);
    };

    if (onlyBase) {
      if (cmp?.start && cmp.finish) {
        drawBar(cmp.start, cmp.finish, barY, barH, isPhase ? '#334155' : '#64748b');
      }
    } else {
      // 上方：開案版本細灰條
      if (cmp?.start && cmp.finish) {
        drawBar(cmp.start, cmp.finish, ry + rowH * 0.18, 4, '#94a3b8');
      }
      // 下方：目前進度條
      if (cur.start && cur.finish) {
        const barColor = isPhase ? '#334155' : r.done ? '#10b981' : '#3b82f6';
        drawBar(cur.start, cur.finish, barY, barH, barColor);
      }
      if (split && gapStart && gapEnd) {
        ctx.save();
        ctx.strokeStyle = '#fb923c';
        ctx.lineWidth = 2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(xOfDate(gapStart), barY + barH / 2);
        ctx.lineTo(xOfDateEnd(gapEnd), barY + barH / 2);
        ctx.stroke();
        ctx.restore();
      }
      if (split && orangeEnd && !gapEnd && lateStart! <= orangeEnd) {
        drawBar(lateStart!, orangeEnd, barY, barH, '#fb923c');
      }
      if (split && redStart && redStart <= cur.finish!) {
        drawBar(redStart, cur.finish!, barY, barH, '#ef4444');
      }
      if (!split && late && lateStart && lateStart <= cur.finish!) {
        drawBar(lateStart, cur.finish!, barY, barH, '#ef4444');
      }
    }
  });

  // ── 4. 相依線 ──
  if (showLinks && links?.length) {
    const byUid = new Map(items.map((it) => [it.r.task.uid, it]));
    for (const l of links) {
      const pi = byUid.get(l.predId);
      const qi = byUid.get(l.succId);
      if (!pi || !qi) continue;
      const pSpan = onlyBase ? pi.cmp : pi.r.current;
      const qSpan = onlyBase ? qi.cmp : qi.r.current;
      if (!pSpan?.start || !pSpan?.finish || !qSpan?.start || !qSpan?.finish) continue;
      const y1 = rowCenterY.get(pi.r.task.uid);
      const y2 = rowCenterY.get(qi.r.task.uid);
      if (y1 === undefined || y2 === undefined) continue;
      const fromEnd = l.type === 'FS' || l.type === 'FF';
      const toEnd = l.type === 'FF' || l.type === 'SF';
      const x1 = fromEnd ? xOfDateEnd(pSpan.finish) : xOfDate(pSpan.start);
      const x2 = toEnd ? xOfDateEnd(qSpan.finish) : xOfDate(qSpan.start);
      const xa = x1 + (fromEnd ? 6 : -6);
      const xb = x2 + (toEnd ? 6 : -6);
      const midY = y2 > y1 ? y2 - rowH * 0.45 : y2 + rowH * 0.45;
      const isRed = !onlyBase && (qi.r.pushedDays > 0 || qi.r.autoShifted);

      ctx.strokeStyle = isRed ? '#ef4444' : '#2563eb';
      ctx.fillStyle = isRed ? '#ef4444' : '#2563eb';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(xa, y1);
      if ((fromEnd && !toEnd && xb >= xa) || (!fromEnd && !toEnd && xb <= xa) || (toEnd && fromEnd && xb >= xa)) {
        ctx.lineTo(xa, y2);
        ctx.lineTo(x2, y2);
      } else {
        ctx.lineTo(xa, midY);
        ctx.lineTo(xb, midY);
        ctx.lineTo(xb, y2);
        ctx.lineTo(x2, y2);
      }
      ctx.stroke();

      // 箭頭
      const dir = toEnd ? -1 : 1;
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - 5 * dir, y2 - 3.5);
      ctx.lineTo(x2 - 5 * dir, y2 + 3.5);
      ctx.closePath();
      ctx.fill();
    }
  }

  // ── 5. 今天紅線 ──
  if (showTodayLine) {
    const tx = xOfDate(today);
    ctx.fillStyle = 'rgba(220, 38, 38, 0.85)';
    ctx.fillRect(tx - 0.75, tableY + headerH, 1.5, items.length * rowH);
  }

  // 外框線
  ctx.strokeStyle = '#cbd5e1';
  ctx.lineWidth = 1;
  ctx.strokeRect(tableX, tableY, tableW, tableH);

  // ── 6. 觸發下載 ──
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG 轉換失敗'))), 'image/png');
  });
  const compactDate = today.replace(/-/g, '');
  const modeTag = onlyBase ? '開案版本' : isDetailed ? '詳細' : '精簡';
  const fileName = `甘特圖_${modeTag}_${compactDate}.png`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return fileName;
}
