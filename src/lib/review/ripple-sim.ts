/**
 * 延誤槓桿衝擊模擬引擎（Project Ripple × DelayImpact，純函式、純前端沙盒）。
 *
 * - 直接重用 src/lib/schedule-engine 的 CPM 演算法與公司假日曆（含補班日）。
 * - 槓桿輸入單位＝工作日；對完工日與各階段影響一律以日曆天呈現（同步附工作日參考），
 *   與既有專案檢討頁的延誤口徑完全一致。
 * - 零資料庫寫入、零外部 AI API 依賴，純內網 NAS 100% 可運行。
 */
import { WorkCalendar, fromDay, schedule, toDay, type CalendarInput, type LinkInput, type TaskInput } from '@/lib/schedule-engine';
import { DEFAULT_TAIWAN_HOLIDAYS } from '@/lib/calendar-helper';
import { computeProjectReview, currentLinks, type TaskRow } from './calc';
import { diffDays, isDateStr, maxDate, minDate } from './dates';
import { calendarFromHolidays } from './plan-engine';
import type { DateStr, ProjectScheduleDataset, ScheduleImportLink, SchedTask, SchedVersion } from './types';

export type ImpactStatus = 'source' | 'critical_pushed' | 'float_absorbed' | 'unaffected';

export interface MitigationOp {
  id: string;
  type: 'crash' | 'fast_track';
  title: string;
  detail: string;
  /** 趕工：目標任務 uid；快速跟進：後續任務 uid */
  targetUid: string;
  /** 快速跟進：前置任務 uid */
  predUid?: string;
  /** 趕工：縮短的工作日數 */
  reduceDays?: number;
  /** 快速跟進：改為負 lag（提前進場的工作日數） */
  newLag?: number;
  /** 試算可追回的日曆天數 */
  recoverableDays: number;
}

export interface RippleRow {
  row: TaskRow;
  uid: string;
  wbs: string;
  name: string;
  depth: number;
  isLeaf: boolean;
  done: boolean;
  owner: string | null;
  baseDuration: number;
  /** 使用者拉動的模擬延誤（工作日） */
  simDelayWorkdays: number;
  /** 模擬前（目前排程）日期 */
  baseStart: DateStr | null;
  baseFinish: DateStr | null;
  /** 模擬後日期 */
  simStart: DateStr | null;
  simFinish: DateStr | null;
  /** 完工日位移（日曆天，≥ 0） */
  shiftCalendarDays: number;
  /** 模擬前／後總浮時（工作日） */
  baseFloat: number;
  simFloat: number;
  baseCritical: boolean;
  simCritical: boolean;
  /** 前置任務 WBS 標籤（顯示用） */
  predLabels: { uid: string; wbs: string; name: string; type: ScheduleImportLink['type']; lagDays: number }[];
  impactStatus: ImpactStatus;
}

export interface DominoNode {
  uid: string;
  wbs: string;
  name: string;
  owner: string | null;
  baseFinish: DateStr | null;
  simFinish: DateStr | null;
  shiftCalendarDays: number;
  simDelayWorkdays: number;
  simCritical: boolean;
  causedBy: { uid: string; wbs: string; name: string }[];
}

export interface DominoWave {
  wave: number; // 0 = 波源，1..N = 第 N 波連鎖
  nodes: DominoNode[];
}

export interface StakeholderMilestone {
  uid: string;
  wbs: string;
  name: string;
  baseFinish: DateStr | null;
  simFinish: DateStr | null;
  shiftCalendarDays: number;
  leafCount: number;
  affectedLeafCount: number;
  status: 'on_track' | 'at_risk' | 'delayed';
}

export interface RippleSimResult {
  hasSchedule: boolean;
  hasLinks: boolean;
  engineError?: string;
  hasActiveSimulation: boolean;
  totalSimulatedWorkdays: number;
  baseProjectFinish: DateStr | null;
  simProjectFinish: DateStr | null;
  /** 專案總完工日延後（日曆天） */
  projectShiftCalendarDays: number;
  /** 專案總完工日延後（約略工作日，僅供參考） */
  projectShiftWorkdays: number;
  affectedLeafCount: number;
  downstreamAffectedCount: number;
  totalLeafCount: number;
  bottleneck: { uid: string; wbs: string; name: string; duration: number; totalFloat: number } | null;
  rows: RippleRow[];
  links: ScheduleImportLink[];
  waves: DominoWave[];
  suggestions: MitigationOp[];
  milestones: StakeholderMilestone[];
}

const DEFAULT_CALENDAR: CalendarInput = calendarFromHolidays(DEFAULT_TAIWAN_HOLIDAYS);
const d10 = (d: string) => d.slice(0, 10);

function shiftByWorkdays(date: DateStr, delta: number, calendar: CalendarInput): DateStr {
  if (delta === 0) return d10(date);
  const cal = new WorkCalendar(calendar);
  return fromDay(cal.addWorkingDays(toDay(d10(date)), delta));
}

function isDone(t: SchedTask) {
  return !!t.actualFinish || t.percent >= 100;
}

function buildEngineInputs(
  tasks: SchedTask[],
  links: ScheduleImportLink[],
  idOf: Map<string, number>,
  hasKids: Set<string>,
  calendar: CalendarInput,
  today: DateStr,
  delayMap: Record<string, number>,
  mitigations: readonly MitigationOp[],
  planOnly: boolean,
): { tasks: TaskInput[]; links: LinkInput[] } {
  const crashByUid = new Map<string, number>();
  const fastTrackByKey = new Map<string, number>();
  for (const m of mitigations) {
    if (m.type === 'crash' && m.reduceDays) {
      crashByUid.set(m.targetUid, (crashByUid.get(m.targetUid) ?? 0) + m.reduceDays);
    } else if (m.type === 'fast_track' && m.predUid && m.newLag !== undefined) {
      fastTrackByKey.set(`${m.predUid}::${m.targetUid}`, m.newLag);
    }
  }

  const engineTasks: TaskInput[] = tasks.map((t) => {
    const summary = hasKids.has(t.uid);
    const extraDelay = Math.max(0, Math.round(delayMap[t.uid] ?? 0));
    const crashReduce = Math.max(0, Math.round(crashByUid.get(t.uid) ?? 0));
    const rawDur = summary ? 0 : Math.max(0, Math.round(t.durationDays));
    const simDur = summary ? 0 : Math.max(rawDur > 0 ? 1 : 0, rawDur + extraDelay - crashReduce);

    const base: TaskInput = {
      id: idOf.get(t.uid)!,
      name: t.name,
      outlineLevel: t.outlineLevel,
      parentId: t.parentUid && idOf.has(t.parentUid) ? idOf.get(t.parentUid)! : null,
      summary,
      mode: 'auto',
      duration: simDur,
    };
    if (summary) return base;

    const planned: TaskInput = t.start ? { ...base, constraintType: 'SNET', constraintDate: t.start } : base;
    // 歷史計畫版本模式（v1 開案版本／另存新版本）：忠實依該版原始計畫日期與工期起算，不套用「過期推到今天」
    if (planOnly) return planned;

    if (isDone(t)) {
      const af = t.actualFinish ?? t.forecastFinish ?? t.finish;
      const aStart = t.actualStart ?? (af && t.start && t.start <= af ? t.start : af);
      if (extraDelay > 0 && af && isDateStr(af)) {
        const shiftedAf = shiftByWorkdays(af, extraDelay, calendar);
        return { ...base, mode: 'manual', actualStart: aStart, manualStart: aStart, manualFinish: shiftedAf, percentComplete: 100 };
      }
      return { ...base, actualStart: aStart, actualFinish: af, percentComplete: 100 };
    }

    const target = t.forecastFinish ?? (t.finish && t.finish < today ? today : null);
    if (t.actualStart) {
      if (target && isDateStr(target)) {
        const netDelta = extraDelay - crashReduce;
        const adjTarget = netDelta !== 0 ? shiftByWorkdays(target, netDelta, calendar) : target;
        const safeFinish = adjTarget < t.actualStart ? t.actualStart : adjTarget;
        return { ...base, mode: 'manual', actualStart: t.actualStart, manualStart: t.actualStart, manualFinish: safeFinish, percentComplete: t.percent };
      }
      return { ...base, actualStart: t.actualStart, percentComplete: t.percent };
    }

    if (target && isDateStr(target)) {
      const netDelta = extraDelay - crashReduce;
      const adjTarget = netDelta !== 0 ? shiftByWorkdays(target, netDelta, calendar) : target;
      return { ...base, constraintType: 'FNET', constraintDate: adjTarget };
    }
    return planned;
  });

  const engineLinks: LinkInput[] = links.map((l) => {
    const key = `${l.predId}::${l.succId}`;
    const overrideLag = fastTrackByKey.get(key);
    return {
      pred: idOf.get(l.predId)!,
      succ: idOf.get(l.succId)!,
      type: l.type,
      lag: overrideLag !== undefined ? overrideLag : (l.lagDays ?? 0),
    };
  });

  return { tasks: engineTasks, links: engineLinks };
}

/** 執行一次延誤槓桿衝擊模擬（純函式） */
export function runRippleSimulation(
  ds: ProjectScheduleDataset,
  today: DateStr,
  delayMap: Record<string, number> = {},
  appliedMitigations: readonly MitigationOp[] = [],
  opts: { planOnly?: boolean } = {},
): RippleSimResult {
  const planOnly = !!opts.planOnly;
  const view = computeProjectReview(ds, today);
  const rowsIn = view.rows;
  if (!rowsIn.length) {
    return {
      hasSchedule: false,
      hasLinks: false,
      hasActiveSimulation: false,
      totalSimulatedWorkdays: 0,
      baseProjectFinish: null,
      simProjectFinish: null,
      projectShiftCalendarDays: 0,
      projectShiftWorkdays: 0,
      affectedLeafCount: 0,
      downstreamAffectedCount: 0,
      totalLeafCount: 0,
      bottleneck: null,
      rows: [],
      links: [],
      waves: [],
      suggestions: [],
      milestones: [],
    };
  }

  const calendar = ds.calendar ?? DEFAULT_CALENDAR;
  const tasks = rowsIn.map((r) => r.task);
  const idOf = new Map(tasks.map((t, i) => [t.uid, i + 1]));
  const rowByUid = new Map(rowsIn.map((r) => [r.task.uid, r]));
  const hasKids = new Set(tasks.map((t) => t.parentUid).filter((p): p is string => !!p && idOf.has(p)));
  const rawLinks = currentLinks(ds);
  const links = rawLinks.filter((l) => idOf.has(l.predId) && idOf.has(l.succId) && l.predId !== l.succId);
  const hasLinks = links.length > 0;

  const starts = tasks.flatMap((t) => [t.start, t.actualStart]).filter((d): d is string => !!d && isDateStr(d)).sort();
  const projectStart = starts[0] ?? today;

  // 前置任務對照（顯示用）
  const predsByUid = new Map<string, RippleRow['predLabels']>();
  for (const l of links) {
    const pRow = rowByUid.get(l.predId);
    if (!pRow) continue;
    const arr = predsByUid.get(l.succId) ?? [];
    arr.push({ uid: l.predId, wbs: pRow.task.wbs, name: pRow.task.name, type: l.type, lagDays: l.lagDays ?? 0 });
    predsByUid.set(l.succId, arr);
  }

  const totalSimulatedWorkdays = Object.values(delayMap).reduce((s, v) => s + Math.max(0, Math.round(v || 0)), 0);
  const hasActiveSimulation = totalSimulatedWorkdays > 0 || appliedMitigations.length > 0;

  let baseRes: ReturnType<typeof schedule> | null = null;
  let simRes: ReturnType<typeof schedule> | null = null;
  let engineError: string | undefined;

  try {
    const baseIn = buildEngineInputs(tasks, links, idOf, hasKids, calendar, today, {}, [], planOnly);
    baseRes = schedule({ projectStart, calendar, tasks: baseIn.tasks, links: baseIn.links });
    const simIn = buildEngineInputs(tasks, links, idOf, hasKids, calendar, today, delayMap, appliedMitigations, planOnly);
    simRes = schedule({ projectStart, calendar, tasks: simIn.tasks, links: simIn.links });
  } catch (e) {
    engineError = e instanceof Error ? e.message : String(e);
  }

  const baseProjectFinish = baseRes
    ? d10(baseRes.projectFinish)
    : maxDate(...rowsIn.map((r) => r.current.finish));
  const simProjectFinish = simRes
    ? d10(simRes.projectFinish)
    : baseProjectFinish;

  const projectShiftCalendarDays =
    baseProjectFinish && simProjectFinish ? diffDays(baseProjectFinish, simProjectFinish) : 0;
  // 約略工作日換算（5/7，僅作輔助顯示；真正計算一律以日曆天與假日曆為準）
  const projectShiftWorkdays =
    projectShiftCalendarDays === 0
      ? 0
      : Math.sign(projectShiftCalendarDays) * Math.max(1, Math.round((Math.abs(projectShiftCalendarDays) * 5) / 7));

  // 建立每一列的模擬結果
  const rippleRows: RippleRow[] = rowsIn.map((r) => {
    const uid = r.task.uid;
    const id = idOf.get(uid)!;
    const b = baseRes?.byId[id];
    const s = simRes?.byId[id];
    const bStart = b ? d10(b.start) : r.current.start;
    const bFinish = b ? d10(b.finish) : r.current.finish;
    const sStart = s ? d10(s.start) : bStart;
    const sFinish = s ? d10(s.finish) : bFinish;
    const shift = bFinish && sFinish ? diffDays(bFinish, sFinish) : 0;
    const simDelay = Math.max(0, Math.round(delayMap[uid] ?? 0));

    let impactStatus: ImpactStatus = 'unaffected';
    if (simDelay > 0) {
      impactStatus = 'source';
    } else if (shift > 0) {
      impactStatus = (s?.critical || (baseProjectFinish && sFinish && sFinish > baseProjectFinish)) ? 'critical_pushed' : 'float_absorbed';
    }

    return {
      row: r,
      uid,
      wbs: r.task.wbs,
      name: r.task.name,
      depth: r.depth,
      isLeaf: r.isLeaf,
      done: r.done,
      owner: r.task.owner,
      baseDuration: Math.max(0, Math.round(r.task.durationDays)),
      simDelayWorkdays: simDelay,
      baseStart: bStart,
      baseFinish: bFinish,
      simStart: sStart,
      simFinish: sFinish,
      shiftCalendarDays: shift,
      baseFloat: b?.totalFloat ?? 0,
      simFloat: s?.totalFloat ?? 0,
      baseCritical: b?.critical ?? false,
      simCritical: s?.critical ?? false,
      predLabels: predsByUid.get(uid) ?? [],
      impactStatus,
    };
  });

  // 摘要列狀態依子孫列補強（若有子孫受影響但摘要完工日沒動，仍標示為 float_absorbed 避免整段淡出）
  const rippleByUid = new Map(rippleRows.map((r) => [r.uid, r]));
  for (const rr of rippleRows) {
    if (!rr.isLeaf) continue;
    if (rr.impactStatus === 'unaffected') continue;
    let p = rr.row.task.parentUid;
    const seen = new Set<string>([rr.uid]);
    while (p && rippleByUid.has(p) && !seen.has(p)) {
      seen.add(p);
      const pr = rippleByUid.get(p)!;
      if (pr.impactStatus === 'unaffected') {
        pr.impactStatus = rr.impactStatus === 'float_absorbed' ? 'float_absorbed' : 'critical_pushed';
      } else if (pr.impactStatus === 'float_absorbed' && (rr.impactStatus === 'source' || rr.impactStatus === 'critical_pushed')) {
        pr.impactStatus = 'critical_pushed';
      }
      p = pr.row.task.parentUid;
    }
  }

  const leafRows = rippleRows.filter((r) => r.isLeaf);
  const affectedLeafCount = leafRows.filter((r) => r.impactStatus !== 'unaffected').length;
  const downstreamAffectedCount = leafRows.filter((r) => r.impactStatus === 'critical_pushed' || r.impactStatus === 'float_absorbed').length;

  // 找出核心瓶頸任務（要徑上未完成、工期最長的葉節點）
  const critLeaves = leafRows
    .filter((r) => r.simCritical && !r.done)
    .sort((a, b) => b.baseDuration + b.simDelayWorkdays - (a.baseDuration + a.simDelayWorkdays));
  const topBottleneck = critLeaves[0] ?? leafRows.filter((r) => r.impactStatus !== 'unaffected')[0] ?? null;
  const bottleneck = topBottleneck
    ? {
        uid: topBottleneck.uid,
        wbs: topBottleneck.wbs,
        name: topBottleneck.name,
        duration: topBottleneck.baseDuration + topBottleneck.simDelayWorkdays,
        totalFloat: topBottleneck.simFloat,
      }
    : null;

  // 多米諾骨牌因果鏈（BFS）
  const waves: DominoWave[] = [];
  if (hasActiveSimulation) {
    const succsByUid = new Map<string, string[]>();
    for (const l of links) {
      const arr = succsByUid.get(l.predId) ?? [];
      arr.push(l.succId);
      succsByUid.set(l.predId, arr);
    }
    const sources = leafRows.filter((r) => r.simDelayWorkdays > 0);
    if (sources.length > 0) {
      const visited = new Set<string>(sources.map((s) => s.uid));
      waves.push({
        wave: 0,
        nodes: sources.map((s) => ({
          uid: s.uid,
          wbs: s.wbs,
          name: s.name,
          owner: s.owner,
          baseFinish: s.baseFinish,
          simFinish: s.simFinish,
          shiftCalendarDays: s.shiftCalendarDays,
          simDelayWorkdays: s.simDelayWorkdays,
          simCritical: s.simCritical,
          causedBy: [],
        })),
      });

      let frontier = sources.map((s) => s.uid);
      let waveIdx = 1;
      while (frontier.length > 0 && waveIdx <= 12) {
        const nextCauses = new Map<string, { uid: string; wbs: string; name: string }[]>();
        for (const fromUid of frontier) {
          const fromRow = rippleByUid.get(fromUid)!;
          for (const toUid of succsByUid.get(fromUid) ?? []) {
            if (visited.has(toUid)) continue;
            const toRow = rippleByUid.get(toUid);
            if (!toRow || toRow.shiftCalendarDays <= 0) continue;
            const list = nextCauses.get(toUid) ?? [];
            list.push({ uid: fromRow.uid, wbs: fromRow.wbs, name: fromRow.name });
            nextCauses.set(toUid, list);
          }
        }
        if (nextCauses.size === 0) break;
        const nodes: DominoNode[] = [];
        const nextFrontier: string[] = [];
        for (const [uid, causes] of nextCauses) {
          visited.add(uid);
          nextFrontier.push(uid);
          const r = rippleByUid.get(uid)!;
          nodes.push({
            uid: r.uid,
            wbs: r.wbs,
            name: r.name,
            owner: r.owner,
            baseFinish: r.baseFinish,
            simFinish: r.simFinish,
            shiftCalendarDays: r.shiftCalendarDays,
            simDelayWorkdays: r.simDelayWorkdays,
            simCritical: r.simCritical,
            causedBy: causes,
          });
        }
        waves.push({ wave: waveIdx, nodes });
        frontier = nextFrontier;
        waveIdx += 1;
      }
    }
  }

  // 智慧緩解建議（純演算法規則＋實測可追回日曆天）
  const suggestions: MitigationOp[] = [];
  if (simRes && simProjectFinish && projectShiftCalendarDays > 0) {
    const appliedIds = new Set(appliedMitigations.map((m) => m.id));
    const trialRecover = (op: Omit<MitigationOp, 'recoverableDays'>): number => {
      try {
        const trialIn = buildEngineInputs(tasks, links, idOf, hasKids, calendar, today, delayMap, [
          ...appliedMitigations,
          { ...op, recoverableDays: 0 },
        ], planOnly);
        const trialRes = schedule({ projectStart, calendar, tasks: trialIn.tasks, links: trialIn.links });
        return Math.max(0, diffDays(d10(trialRes.projectFinish), simProjectFinish));
      } catch {
        return 0;
      }
    };

    // 1. 趕工法（Crashing）：縮短要徑上較長之未完成任務
    for (const r of critLeaves.slice(0, 4)) {
      if (suggestions.length >= 2) break;
      const curDur = r.baseDuration + r.simDelayWorkdays;
      if (curDur < 4) continue;
      const reduceDays = Math.max(1, Math.min(5, Math.round(curDur * 0.25)));
      const id = `crash:${r.uid}:${reduceDays}`;
      if (appliedIds.has(id)) continue;
      const candidate: Omit<MitigationOp, 'recoverableDays'> = {
        id,
        type: 'crash',
        title: `趕工法（Crashing）：壓縮「${r.wbs} ${r.name}」工期`,
        detail: `透過增派人力或加班，將此要徑任務工期縮短 ${reduceDays} 個工作日（原 ${curDur} 工作日）。`,
        targetUid: r.uid,
        reduceDays,
      };
      const rec = trialRecover(candidate);
      if (rec > 0) suggestions.push({ ...candidate, recoverableDays: rec });
    }

    // 2. 快速跟進（Fast-Tracking）：將要徑上 FS 相依改為提前平行進場
    for (const l of links) {
      if (suggestions.length >= 4) break;
      if (l.type !== 'FS' || (l.lagDays ?? 0) < 0) continue;
      const pred = rippleByUid.get(l.predId);
      const succ = rippleByUid.get(l.succId);
      if (!pred || !succ || pred.done || succ.done || !pred.simCritical || !succ.simCritical) continue;
      if (pred.baseDuration < 3 || succ.baseDuration < 3) continue;
      const overlap = Math.min(3, Math.floor(pred.baseDuration / 2));
      if (overlap <= 0) continue;
      const id = `fast:${pred.uid}:${succ.uid}:${overlap}`;
      if (appliedIds.has(id)) continue;
      const candidate: Omit<MitigationOp, 'recoverableDays'> = {
        id,
        type: 'fast_track',
        title: `快速跟進（Fast-Tracking）：提前啟動「${succ.wbs} ${succ.name}」`,
        detail: `不必等「${pred.wbs} ${pred.name}」100% 完工，於最後 ${overlap} 個工作日提前平行進場。`,
        predUid: pred.uid,
        targetUid: succ.uid,
        newLag: -overlap,
      };
      const rec = trialRecover(candidate);
      if (rec > 0) suggestions.push({ ...candidate, recoverableDays: rec });
    }
  }

  // 利害關係人檢視：各第一層階段里程碑彙整
  const phases = rippleRows.filter((r) => r.depth === 1);
  const milestones: StakeholderMilestone[] = phases.map((p) => {
    const phaseLeaves = leafRows.filter((l) => l.row.phaseId === p.row.task.id);
    const aff = phaseLeaves.filter((l) => l.impactStatus !== 'unaffected').length;
    const status: StakeholderMilestone['status'] =
      p.shiftCalendarDays > 0 ? 'delayed' : aff > 0 ? 'at_risk' : 'on_track';
    return {
      uid: p.uid,
      wbs: p.wbs,
      name: p.name,
      baseFinish: p.baseFinish,
      simFinish: p.simFinish,
      shiftCalendarDays: p.shiftCalendarDays,
      leafCount: phaseLeaves.length,
      affectedLeafCount: aff,
      status,
    };
  });

  return {
    hasSchedule: true,
    hasLinks,
    engineError,
    hasActiveSimulation,
    totalSimulatedWorkdays,
    baseProjectFinish,
    simProjectFinish,
    projectShiftCalendarDays,
    projectShiftWorkdays,
    affectedLeafCount,
    downstreamAffectedCount,
    totalLeafCount: leafRows.length,
    bottleneck,
    rows: rippleRows,
    links,
    waves,
    suggestions,
    milestones,
  };
}

/** 計算整個甘特圖的時間範圍（含模擬前後日期） */
export function computeRippleRange(rows: readonly RippleRow[], today: DateStr): { start: DateStr; end: DateStr } | null {
  const ds = rows.flatMap((r) => [r.baseStart, r.baseFinish, r.simStart, r.simFinish]);
  const lo = minDate(...ds, today);
  const hi = maxDate(...ds, today);
  if (!lo || !hi) return null;
  return { start: lo, end: hi };
}

/**
 * 將某個歷史版本快照（開案版本或另存新版本）轉成可供衝擊模擬的虛擬 Dataset。
 * 僅使用該版本的計畫工期、日期與相依（不含後來才填的實際進度），方便比較「原計畫 vs 改版計畫」的延誤衝擊。
 */
export function datasetFromVersion(ds: ProjectScheduleDataset, version: SchedVersion): ProjectScheduleDataset {
  const snapTasks = version.snapshot?.tasks ?? [];
  const snapLinks = version.snapshot?.links ?? [];
  const tasks: SchedTask[] = snapTasks.map((t, idx) => ({
    id: `ver-${version.id}-${t.id}`,
    uid: t.id,
    parentUid: t.parentId,
    sort: idx + 1,
    wbs: t.wbs,
    name: t.name,
    outlineLevel: t.outlineLevel,
    isSummary: t.isSummary,
    durationDays: t.durationDays,
    start: t.start,
    finish: t.finish,
    actualStart: null,
    actualFinish: null,
    forecastFinish: null,
    percent: 0,
    owner: t.owner ?? '',
  }));

  return {
    ...ds,
    tasks,
    links: snapLinks,
  };
}
