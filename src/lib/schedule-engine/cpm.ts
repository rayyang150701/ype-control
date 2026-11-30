/**
 * 要徑法（CPM）：拓撲排序、循環偵測、前推、後推、總浮時、要徑。
 * 規則照 MS Project（見 README「引擎規則」）。
 */
import { fromDay, toDay, WorkCalendar, WorkTimeline } from './calendar';
import { rollupPercent } from './rollup';
import {
  CycleError,
  ScheduleInputError,
  type LinkInput,
  type LinkType,
  type ScheduleInput,
  type ScheduleResult,
  type TaskInput,
  type TaskResult,
} from './types';

const { startKey, endKey, pointOf } = WorkTimeline;

interface Rel {
  pred: number;
  type: LinkType;
  lag: number;
}

interface Node {
  t: TaskInput;
  children: number[];
  ancestors: number[]; // 由近到遠
  summary: boolean;
  manual: boolean;
  dur: number;
  /** 前推用：自己的＋所有上層摘要的前置關係 */
  rels: Rel[];
  // 計算結果（鍵值）
  es: number;
  ef: number;
  startDate: string;
  finishDate: string;
  /** 手動摘要：子任務彙總出來的範圍 [開始鍵, 開始日, 完成鍵, 完成日]（上層摘要彙總時也要算進去） */
  roll?: [number, string, number, string];
  // 後推（點號）
  ls: number;
  lf: number;
  percent: number;
}

/** 拓撲排序；有循環時丟出 CycleError（列出循環內的任務 id） */
export function topoSort(ids: number[], deps: Map<number, number[]>): number[] {
  const state = new Map<number, 0 | 1 | 2>(); // 0 未訪、1 在堆疊、2 完成
  const order: number[] = [];
  const stack: number[] = [];
  const visit = (id: number) => {
    // 迭代式 DFS，避免深度過深
    const iters: Array<{ id: number; i: number }> = [{ id, i: 0 }];
    state.set(id, 1);
    stack.push(id);
    while (iters.length) {
      const top = iters[iters.length - 1];
      const ds = deps.get(top.id) ?? [];
      if (top.i < ds.length) {
        const d = ds[top.i++];
        const st = state.get(d) ?? 0;
        if (st === 1) {
          const from = stack.indexOf(d);
          throw new CycleError([...stack.slice(from), d]);
        }
        if (st === 0) {
          state.set(d, 1);
          stack.push(d);
          iters.push({ id: d, i: 0 });
        }
      } else {
        state.set(top.id, 2);
        stack.pop();
        iters.pop();
        order.push(top.id);
      }
    }
  };
  for (const id of ids) if ((state.get(id) ?? 0) === 0) visit(id);
  return order;
}

/** 檢查循環相依；沒有循環回傳 null，有則回傳循環內的任務 id（只看相依，不含摘要結構） */
export function findCycle(input: Pick<ScheduleInput, 'tasks' | 'links'>): number[] | null {
  try {
    buildGraph(input.tasks, input.links);
    return null;
  } catch (e) {
    if (e instanceof CycleError) return e.taskIds;
    throw e;
  }
}

function buildGraph(tasks: TaskInput[], links: LinkInput[]) {
  const nodes = new Map<number, Node>();
  for (const t of tasks) {
    if (nodes.has(t.id)) throw new ScheduleInputError(`任務 id 重複：${t.id}`, t.id);
    if (!(t.duration >= 0)) throw new ScheduleInputError(`工期不可為負：任務 ${t.id}`, t.id);
    nodes.set(t.id, {
      t,
      children: [],
      ancestors: [],
      summary: false,
      manual: t.mode === 'manual',
      dur: Math.round(t.duration),
      rels: [],
      es: 0,
      ef: 0,
      startDate: '',
      finishDate: '',
      ls: 0,
      lf: 0,
      percent: 0,
    });
  }
  for (const t of tasks) {
    if (t.parentId == null) continue;
    const p = nodes.get(t.parentId);
    if (!p) throw new ScheduleInputError(`找不到上層任務 ${t.parentId}（任務 ${t.id}）`, t.id);
    p.children.push(t.id);
    p.summary = true;
  }
  for (const n of nodes.values()) {
    let a = n.t.parentId;
    const seen = new Set<number>();
    while (a != null) {
      if (seen.has(a) || a === n.t.id) throw new ScheduleInputError(`大綱層級循環：任務 ${n.t.id}`, n.t.id);
      seen.add(a);
      n.ancestors.push(a);
      a = nodes.get(a)!.t.parentId;
    }
  }
  const own = new Map<number, Rel[]>();
  for (const l of links) {
    const p = nodes.get(l.pred);
    const s = nodes.get(l.succ);
    if (!p || !s) throw new ScheduleInputError(`相依指到不存在的任務：${l.pred} → ${l.succ}`);
    if (l.pred === l.succ) throw new CycleError([l.pred, l.pred]);
    if (s.ancestors.includes(l.pred) || p.ancestors.includes(l.succ)) {
      throw new ScheduleInputError(`摘要任務不可和自己的子任務相依：${l.pred} → ${l.succ}`, l.succ);
    }
    if (!own.has(l.succ)) own.set(l.succ, []);
    own.get(l.succ)!.push({ pred: l.pred, type: l.type, lag: Math.round(l.lag || 0) });
  }
  for (const n of nodes.values()) {
    n.rels = [...(own.get(n.t.id) ?? [])];
    for (const a of n.ancestors) n.rels.push(...(own.get(a) ?? []));
  }
  // 相依圖：任務依賴它的前置；摘要依賴它的子任務
  const deps = new Map<number, number[]>();
  for (const n of nodes.values()) {
    const ds = n.rels.map((r) => r.pred);
    if (n.summary) ds.push(...n.children);
    deps.set(n.t.id, ds);
  }
  const order = topoSort(
    tasks.map((t) => t.id),
    deps,
  );
  return { nodes, order, own };
}

/** 所有下層任務（不含自己） */
function descendantsOf(nodes: Map<number, Node>, id: number): number[] {
  return nodes.get(id)!.children.flatMap((c) => [c, ...descendantsOf(nodes, c)]);
}

/** 所有最底層的子任務（自己就是子任務時回傳自己） */
function leavesOf(nodes: Map<number, Node>, id: number): number[] {
  const n = nodes.get(id)!;
  if (!n.summary) return [id];
  return n.children.flatMap((c) => leavesOf(nodes, c));
}

export function schedule(input: ScheduleInput): ScheduleResult {
  const cal = new WorkCalendar(input.calendar);
  const tl = new WorkTimeline(cal, toDay(input.projectStart));
  const { nodes, order, own } = buildGraph(input.tasks, input.links);
  const warnings: string[] = [];
  const projectStartKey = startKey(tl.startPoint(toDay(input.projectStart)));

  // 手動摘要：保留輸入日期；它底下的自動任務不早於它的開始（MS Project 的做法）
  const manualSummaryStart = new Map<number, number>();
  for (const n of nodes.values()) {
    if (n.summary && n.manual && n.t.manualStart && n.t.manualFinish) {
      manualSummaryStart.set(n.t.id, tl.keyOf(n.t.manualStart, '08:00'));
    }
  }

  // ---------- 前推 ----------
  for (const id of order) {
    const n = nodes.get(id)!;
    const t = n.t;
    if (t.actualStart && t.actualFinish && toDay(t.actualFinish) < toDay(t.actualStart)) {
      throw new ScheduleInputError(`實際完成早於實際開始：任務 ${id}`, id);
    }
    if (n.summary) {
      // 彙總子任務；手動摘要子任務同時算它自己的日期與它底下的子任務
      let es = Infinity;
      let ef = -Infinity;
      let sd = '';
      let fd = '';
      for (const c of n.children) {
        const cn = nodes.get(c)!;
        const spans: Array<[number, string, number, string]> = [[cn.es, cn.startDate, cn.ef, cn.finishDate]];
        if (cn.roll) spans.push(cn.roll);
        for (const [cs, csd, cf, cfd] of spans) {
          if (cs < es) [es, sd] = [cs, csd];
          if (cf > ef) [ef, fd] = [cf, cfd];
        }
      }
      if (n.manual && n.t.manualStart && n.t.manualFinish) {
        n.roll = [es, sd, ef, fd];
        n.es = tl.keyOf(n.t.manualStart, '08:00');
        n.ef = tl.keyOf(n.t.manualFinish, '17:00');
        n.startDate = n.t.manualStart.slice(0, 10);
        n.finishDate = n.t.manualFinish.slice(0, 10);
      } else Object.assign(n, { es, ef, startDate: sd, finishDate: fd });
      continue;
    }
    if (n.manual && !t.actualStart && !t.actualFinish && t.manualStart && t.manualFinish) {
      n.es = tl.keyOf(t.manualStart, '08:00');
      n.ef = tl.keyOf(t.manualFinish, '17:00');
      n.startDate = t.manualStart.slice(0, 10);
      n.finishDate = t.manualFinish.slice(0, 10);
      continue;
    }
    const dur = n.dur;
    const milestone = dur === 0;
    /** 由最早開始鍵值推完成鍵值 */
    const efFromEs = (es: number) => (milestone ? es : endKey(pointOf(es) + dur));
    const esFromEf = (ef: number) => (milestone ? ef : startKey(pointOf(ef) - dur));

    let es = projectStartKey;
    for (const a of n.ancestors) {
      const k = manualSummaryStart.get(a);
      if (k !== undefined && k > es) es = k;
    }
    for (const r of n.rels) {
      const p = nodes.get(r.pred)!;
      const lag = 2 * r.lag;
      let c: number;
      if (r.type === 'FS') c = p.ef + lag;
      else if (r.type === 'SS') c = p.es + lag;
      else if (r.type === 'FF') c = esFromEf(p.ef + lag);
      else c = esFromEf(p.es + lag); // SF
      if (c > es) es = c;
    }
    const ct = t.constraintType ?? 'ASAP';
    if (t.constraintDate && ct !== 'ASAP' && ct !== 'ALAP') {
      const isStart = ct === 'SNET' || ct === 'SNLT' || ct === 'MSO';
      const k = tl.keyOf(t.constraintDate, isStart ? '08:00' : '17:00');
      const cs = isStart ? k : esFromEf(k);
      if (ct === 'SNET' || ct === 'FNET') es = Math.max(es, cs);
      else if (ct === 'MSO' || ct === 'MFO') {
        if (es > cs) warnings.push(`任務 ${id}：限制日期早於相依推算日期，依限制排定`);
        es = cs;
      } else if (es > cs) {
        // SNLT／FNLT：相依推得比限制晚 → 照 MS Project 預設「限制優先」
        warnings.push(`任務 ${id}：相依推算晚於「不晚於」限制，依限制排定`);
        es = cs;
      }
    }
    if (!milestone) es = startKey(pointOf(es));
    let ef = efFromEs(es);
    let sd = tl.dateOfKey(es);
    let fd = tl.dateOfKey(ef);

    // 實際日期覆蓋推算
    if (t.actualStart) {
      es = tl.keyOf(t.actualStart, '08:00');
      if (!milestone) es = startKey(pointOf(es));
      sd = t.actualStart.slice(0, 10);
      ef = efFromEs(es);
      fd = tl.dateOfKey(ef);
    }
    if (t.actualFinish) {
      ef = tl.keyOf(t.actualFinish, '17:00');
      if (!milestone) ef = endKey(pointOf(ef));
      fd = t.actualFinish.slice(0, 10);
      if (milestone) {
        es = t.actualStart ? es : ef;
        if (!t.actualStart) sd = fd;
      } else if (!t.actualStart) {
        es = esFromEf(ef);
        sd = tl.dateOfKey(es);
      }
    } else if (n.manual && t.manualFinish && t.actualStart) {
      // 手動任務已開始：完成日保留輸入
      ef = tl.keyOf(t.manualFinish, '17:00');
      fd = t.manualFinish.slice(0, 10);
    }
    Object.assign(n, { es, ef, startDate: sd, finishDate: fd });
  }

  // ---------- 完成% ----------
  const leafPct = (n: Node) => (n.t.actualFinish ? 100 : Math.max(0, Math.min(100, n.t.percentComplete ?? 0)));
  for (const n of nodes.values()) {
    if (!n.summary) n.percent = leafPct(n);
    else {
      const leaves = leavesOf(nodes, n.t.id).map((l) => nodes.get(l)!);
      const pending = [n.t.id, ...descendantsOf(nodes, n.t.id)].some((x) => !!nodes.get(x)!.t.summaryWorkPending);
      n.percent = rollupPercent(leaves.map((l) => ({ duration: l.dur, percent: leafPct(l), actualDuration: l.t.actualDuration })), pending);
    }
  }

  // ---------- 後推（點號） ----------
  let projectFinishKey = -Infinity;
  let projectFinishDate = '';
  let projectStartKeyOut = Infinity;
  let projectStartDate = input.projectStart.slice(0, 10);
  for (const n of nodes.values()) {
    if (n.t.parentId != null) continue;
    if (n.ef > projectFinishKey) [projectFinishKey, projectFinishDate] = [n.ef, n.finishDate];
    if (n.es < projectStartKeyOut) [projectStartKeyOut, projectStartDate] = [n.es, n.startDate];
  }
  const pf = nodes.size ? pointOf(projectFinishKey) : pointOf(projectStartKey);

  // 子任務層級的後續關係：前置是摘要 → 展開到它所有子任務；後續是摘要 → 展開到它所有子任務
  const succOf = new Map<number, Array<{ succ: number; type: LinkType; lag: number }>>();
  for (const [succ, rels] of own) {
    const succLeaves = leavesOf(nodes, succ);
    for (const r of rels) {
      for (const a of leavesOf(nodes, r.pred)) {
        if (!succOf.has(a)) succOf.set(a, []);
        for (const b of succLeaves) succOf.get(a)!.push({ succ: b, type: r.type, lag: r.lag });
      }
    }
  }
  const isDone = (n: Node) => n.percent >= 100;
  const isStarted = (n: Node) =>
    leavesOf(nodes, n.t.id).some((l) => {
      const ln = nodes.get(l)!;
      return !!ln.t.actualStart || !!ln.t.actualFinish || (ln.t.percentComplete ?? 0) > 0;
    });
  for (let i = order.length - 1; i >= 0; i--) {
    const n = nodes.get(order[i])!;
    if (n.summary) continue;
    const esP = pointOf(n.es);
    const efP = pointOf(n.ef);
    const d = efP - esP;
    if (isDone(n)) {
      // 已完成：最晚＝最早（浮時 0），也不限制它的前置任務
      n.ls = esP;
      n.lf = efP;
      continue;
    }
    let lf = pf;
    for (const s of succOf.get(n.t.id) ?? []) {
      const sn = nodes.get(s.succ)!;
      if (isDone(sn)) continue;
      let b: number;
      if (s.type === 'FS') b = sn.ls - s.lag;
      else if (s.type === 'SS') b = sn.ls - s.lag + d;
      else if (s.type === 'FF') b = sn.lf - s.lag;
      else b = sn.lf - s.lag + d; // SF
      if (b < lf) lf = b;
    }
    const ct = n.t.constraintType ?? 'ASAP';
    if (n.t.constraintDate && (ct === 'SNLT' || ct === 'FNLT' || ct === 'MSO' || ct === 'MFO')) {
      const isStart = ct === 'SNLT' || ct === 'MSO';
      const k = pointOf(tl.keyOf(n.t.constraintDate, isStart ? '08:00' : '17:00'));
      lf = Math.min(lf, isStart ? k + d : k);
    }
    n.lf = lf;
    n.ls = lf - d;
  }
  // 摘要：最晚開始＝子任務最早的最晚開始；最晚完成＝子任務最晚的最晚完成
  for (const id of order) {
    const n = nodes.get(id)!;
    if (!n.summary) continue;
    const cs = n.children.map((c) => nodes.get(c)!);
    // 手動摘要子任務是釘住的：上層彙總最晚開始時用它的排定開始（MS Project 的做法）
    n.ls = Math.min(...cs.map((c) => (c.summary && c.manual ? Math.min(c.ls, pointOf(c.es)) : c.ls)));
    n.lf = Math.max(...cs.map((c) => c.lf));
  }
  /** 總浮時：已開始的任務只看完成浮時；未開始取開始浮時與完成浮時較小者 */
  const floatOf = (n: Node): number => {
    if (isDone(n)) return 0;
    const ff = n.lf - pointOf(n.ef);
    if (isStarted(n)) return ff;
    return Math.min(ff, n.ls - pointOf(n.es));
  };

  // ---------- 輸出 ----------
  const results: TaskResult[] = [];
  const byId: Record<number, TaskResult> = {};
  for (const t of input.tasks) {
    const n = nodes.get(t.id)!;
    const esP = pointOf(n.es);
    const efP = pointOf(n.ef);
    const tf = floatOf(n);
    const done = isDone(n);
    const r: TaskResult = {
      id: t.id,
      start: n.startDate,
      finish: n.finishDate,
      duration: Math.max(0, efP - esP),
      lateStart: fromDay(tl.dayOfPoint(n.ls)),
      lateFinish: fromDay(tl.dayOfPoint(Math.max(n.ls, n.lf - 1))),
      totalFloat: tf,
      critical: tf <= 0 && !done,
      percent: n.percent,
      summary: n.summary,
    };
    results.push(r);
    byId[t.id] = r;
  }
  return {
    projectStart: projectStartDate,
    projectFinish: projectFinishDate || input.projectStart.slice(0, 10),
    tasks: results,
    byId,
    warnings,
  };
}
