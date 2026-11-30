/**
 * 標準答案比對：用引擎重算每份測試案例，與 MS Project 存的結果逐任務比較。
 * 測試（engine.test.ts）與一致率報告都用這支。
 */
import { schedule } from '../cpm';
import type { ScheduleInput, TaskInput, LinkInput } from '../types';

export interface FixtureCase extends ScheduleInput {
  name: string;
  tasks: TaskInput[];
  links: LinkInput[];
  expected: Array<{ id: number; start: string; finish: string; critical: boolean; percent: number; totalFloat: number | null }>;
  expectedProject: { start: string | null; finish: string | null };
}

export interface Mismatch {
  id: number;
  field: 'start' | 'finish' | 'critical' | 'percent' | 'totalFloat';
  expected: unknown;
  actual: unknown;
}

export interface CaseStats {
  file: string;
  name: string;
  tasks: number;
  dates: { ok: number; total: number };
  critical: { ok: number; total: number };
  percent: { ok: number; total: number };
  float: { ok: number; total: number };
  projectFinish: { expected: string | null; actual: string };
  mismatches: Mismatch[];
}

export function checkCase(file: string, c: FixtureCase): CaseStats {
  const r = schedule(c);
  const st: CaseStats = {
    file,
    name: c.name,
    tasks: c.tasks.length,
    dates: { ok: 0, total: 0 },
    critical: { ok: 0, total: 0 },
    percent: { ok: 0, total: 0 },
    float: { ok: 0, total: 0 },
    projectFinish: { expected: c.expectedProject.finish, actual: r.projectFinish },
    mismatches: [],
  };
  const summaryIds = new Set(c.tasks.filter((t) => c.tasks.some((x) => x.parentId === t.id)).map((t) => t.id));
  for (const e of c.expected) {
    const a = r.byId[e.id];
    // 開始＋完成都對才算這個任務的日期一致
    st.dates.total++;
    const dOk = a.start === e.start && a.finish === e.finish;
    if (dOk) st.dates.ok++;
    else {
      if (a.start !== e.start) st.mismatches.push({ id: e.id, field: 'start', expected: e.start, actual: a.start });
      if (a.finish !== e.finish) st.mismatches.push({ id: e.id, field: 'finish', expected: e.finish, actual: a.finish });
    }
    st.critical.total++;
    if (a.critical === e.critical) st.critical.ok++;
    else st.mismatches.push({ id: e.id, field: 'critical', expected: e.critical, actual: a.critical });
    if (summaryIds.has(e.id)) {
      st.percent.total++;
      if (a.percent === e.percent) st.percent.ok++;
      else st.mismatches.push({ id: e.id, field: 'percent', expected: e.percent, actual: a.percent });
    }
    if (e.totalFloat != null) {
      st.float.total++;
      if (Math.abs(a.totalFloat - e.totalFloat) < 1e-9) st.float.ok++;
      else st.mismatches.push({ id: e.id, field: 'totalFloat', expected: e.totalFloat, actual: a.totalFloat });
    }
  }
  return st;
}
