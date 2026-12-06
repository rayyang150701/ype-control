/**
 * 展示模式的修改：與 server action 同一套檢查，但只改瀏覽器裡的資料，不碰資料庫。
 */
import type { CalendarInput } from '@/lib/schedule-engine';
import { buildReviewSnapshot } from './calc';
import { mergeImportedTasks } from './import';
import type { PlanDoc, PlanState } from './plan';
import { actualsFromTasks, planToImportFile, runPlan } from './plan-engine';
import type { DateStr, ProjectScheduleDataset, ReviewActionResult, ScheduleImportKind } from './types';
import {
  parseCorrectiveActionInput,
  parseDelayReasonInput,
  parsePlanDoc,
  parseProgressInput,
  parseScheduleImport,
  parseTaskName,
  parseVersionReason,
} from './validate';

let seq = 0;
const newId = (p: string) => `${p}-demo-${Date.now().toString(36)}-${(seq++).toString(36)}`;
const nowIso = () => new Date().toISOString();
const ok = (data: ProjectScheduleDataset, message: string): ReviewActionResult => ({ success: true, data, message });
const bad = (message: string): ReviewActionResult => ({ success: false, message });

export function demoImport(ds: ProjectScheduleDataset, kind: ScheduleImportKind, text: string): ReviewActionResult {
  const parsed = parseScheduleImport(text);
  if (!parsed.ok) return bad(parsed.errors.join('；'));
  const file = parsed.value;
  let next = { ...ds };
  if (kind === 'baseline') {
    if (ds.baseline) return bad('這個專案已經有開案版本，開案版本不可覆蓋');
    next.baseline = { id: newId('ver'), name: '開案版本', isBaseline: true, reason: '匯入開案版本', createdAt: nowIso(), createdBy: '展示', snapshot: file };
    if (ds.tasks.length) return ok(next, `已匯入開案版本（${file.tasks.length} 個任務）`);
  }
  const merged = mergeImportedTasks(file, ds.tasks, () => newId('task'));
  next = { ...next, tasks: merged.tasks };
  return ok(next, `已匯入：新增 ${merged.added}、更新 ${merged.updated}${merged.removed.length ? `、封存 ${merged.removed.length}` : ''} 個任務`);
}

export function demoUpdateProgress(ds: ProjectScheduleDataset, taskId: string, input: unknown): ReviewActionResult {
  const parsed = parseProgressInput(input);
  if (!parsed.ok) return bad(parsed.errors.join('；'));
  if (!ds.tasks.some((t) => t.id === taskId)) return bad('找不到這個任務');
  const v = parsed.value;
  return ok(
    { ...ds, tasks: ds.tasks.map((t) => (t.id === taskId ? { ...t, ...v, updatedAt: nowIso(), updatedBy: '展示' } : t)) },
    '已儲存實際進度（展示模式）',
  );
}

export function demoSaveFa(ds: ProjectScheduleDataset, reasonId: string | null, input: unknown): ReviewActionResult {
  const parsed = parseDelayReasonInput(input);
  if (!parsed.ok) return bad(parsed.errors.join('；'));
  const v = parsed.value;
  if (!ds.tasks.some((t) => t.id === v.taskId)) return bad('任務不屬於這個專案');
  if (reasonId) {
    if (!ds.delayReasons.some((r) => r.id === reasonId)) return bad('找不到這筆 F/A');
    return ok({ ...ds, delayReasons: ds.delayReasons.map((r) => (r.id === reasonId ? { ...r, ...v } : r)) }, '已更新 F/A');
  }
  return ok(
    { ...ds, delayReasons: [...ds.delayReasons, { id: newId('fa'), ...v, createdBy: '展示', createdAt: nowIso() }] },
    '已新增 F/A',
  );
}

export function demoDeleteFa(ds: ProjectScheduleDataset, reasonId: string): ReviewActionResult {
  return ok({ ...ds, delayReasons: ds.delayReasons.filter((r) => r.id !== reasonId) }, '已刪除 F/A');
}

export function demoSaveCa(ds: ProjectScheduleDataset, caId: string | null, input: unknown): ReviewActionResult {
  const parsed = parseCorrectiveActionInput(input);
  if (!parsed.ok) return bad(parsed.errors.join('；'));
  const v = parsed.value;
  if (!ds.tasks.some((t) => t.id === v.phaseTaskId)) return bad('階段不屬於這個專案');
  if (caId) {
    return ok({ ...ds, correctiveActions: ds.correctiveActions.map((c) => (c.id === caId ? { ...c, ...v } : c)) }, '已更新 C/A');
  }
  return ok(
    {
      ...ds,
      correctiveActions: [
        ...ds.correctiveActions,
        { id: newId('ca'), ...v, actionItemId: null, createdBy: '展示', createdAt: nowIso() },
      ],
    },
    '已新增 C/A',
  );
}

export function demoDeleteCa(ds: ProjectScheduleDataset, caId: string): ReviewActionResult {
  return ok({ ...ds, correctiveActions: ds.correctiveActions.filter((c) => c.id !== caId) }, '已刪除 C/A');
}

export function demoConvertCa(ds: ProjectScheduleDataset, caId: string): ReviewActionResult {
  const ca = ds.correctiveActions.find((c) => c.id === caId);
  if (!ca) return bad('找不到這筆 C/A');
  if (ca.actionItemId) return bad('這筆 C/A 已經轉成待辦了');
  return ok(
    { ...ds, correctiveActions: ds.correctiveActions.map((c) => (c.id === caId ? { ...c, actionItemId: newId('todo') } : c)) },
    '展示模式：已標記為「已轉待辦」（不會真的建立待辦）',
  );
}

import { validateMeeting, type MeetingInput } from './preparation';

export function demoSaveReview(ds: ProjectScheduleDataset, today: DateStr, note: string, input?: MeetingInput): ReviewActionResult {
  if (input) {
    if (ds.reviews.some(r => r.snapshot.requestId === input.requestId)) return ok(ds, "已儲存");
    const problem = validateMeeting(input, ds);
    if (problem) return bad(problem);
  }
  if (!ds.tasks.length) return bad('還沒有排程資料，無法存檢討紀錄');
  const rec = {
    id: newId('rv'),
    reviewDate: today,
    note: note.slice(0, 500),
    createdAt: nowIso(),
    createdBy: '展示',
    snapshot: {...buildReviewSnapshot(ds, today), decisions:input?.decisions ?? ds.reviews[0]?.snapshot.decisions ?? [], requestId:input?.requestId},
  };
  return ok({ ...ds, reviews: [rec, ...ds.reviews] }, `已存成 ${today} 檢討紀錄（展示模式）`);
}

/** 改任務名稱：只改目前排程；開案版本快照與檢討紀錄不動 */
export function demoRenameTask(ds: ProjectScheduleDataset, taskId: string, rawName: unknown): ReviewActionResult {
  const parsed = parseTaskName(rawName);
  if (!parsed.ok) return bad(parsed.errors.join('；'));
  if (!ds.tasks.some((t) => t.id === taskId)) return bad('找不到這個任務');
  return ok({ ...ds, tasks: ds.tasks.map((t) => (t.id === taskId ? { ...t, name: parsed.value } : t)) }, '已更新任務名稱（展示模式）');
}

// ── 計畫排程（展示模式）：同一套檢查與推算，只改瀏覽器分頁裡的資料 ─────────────

function preparePlan(ds: ProjectScheduleDataset, raw: unknown, calendar: CalendarInput) {
  const parsed = parsePlanDoc(raw);
  if (!parsed.ok) return { ok: false as const, message: parsed.errors.join('；') };
  const run = runPlan(parsed.value, calendar, actualsFromTasks(ds.tasks));
  if (!run.ok) return { ok: false as const, message: run.message };
  return { ok: true as const, doc: parsed.value, run };
}

function planState(ds: ProjectScheduleDataset, doc: PlanDoc, publish: boolean): PlanState {
  const now = nowIso();
  return {
    draft: doc,
    published: publish ? doc : ds.plan?.published ?? null,
    updatedAt: now,
    updatedBy: '展示',
    publishedAt: publish ? now : ds.plan?.publishedAt ?? null,
  };
}

export function demoSavePlanDraft(ds: ProjectScheduleDataset, raw: unknown, calendar: CalendarInput): ReviewActionResult {
  const p = preparePlan(ds, raw, calendar);
  if (!p.ok) return bad(p.message);
  return ok({ ...ds, plan: planState(ds, p.doc, false) }, '已儲存草稿（展示模式）');
}

export function demoLockPlan(ds: ProjectScheduleDataset, raw: unknown, calendar: CalendarInput): ReviewActionResult {
  if (ds.baseline) return bad('這個專案已經有開案版本，開案版本不可再改；請用「另存新版本」');
  const p = preparePlan(ds, raw, calendar);
  if (!p.ok) return bad(p.message);
  const file = planToImportFile(p.doc, p.run, 'baseline', ds.project.name);
  const merged = mergeImportedTasks(file, ds.tasks, () => newId('task'));
  return ok(
    {
      ...ds,
      baseline: { id: newId('ver'), name: '開案版本', isBaseline: true, reason: '計畫排程鎖定為開案版本', createdAt: nowIso(), createdBy: '展示', snapshot: { ...file, plan: p.doc } },
      tasks: merged.tasks,
      links: file.links,
      plan: planState(ds, p.doc, true),
    },
    `已鎖定為開案版本（預計完工 ${p.run.projectFinish}，展示模式）`,
  );
}

export function demoPublishPlan(ds: ProjectScheduleDataset, raw: unknown, reason: unknown, calendar: CalendarInput): ReviewActionResult {
  const r = parseVersionReason(reason);
  if (!r.ok) return bad(r.errors.join('；'));
  if (!ds.baseline) return bad('還沒有開案版本，請先「鎖定為開案版本」');
  const p = preparePlan(ds, raw, calendar);
  if (!p.ok) return bad(p.message);
  const file = planToImportFile(p.doc, p.run, 'current', ds.project.name);
  const merged = mergeImportedTasks(file, ds.tasks, () => newId('task'));
  return ok(
    { ...ds, tasks: merged.tasks, links: file.links, plan: planState(ds, p.doc, true) },
    `另存新版本：新增 ${merged.added}、更新 ${merged.updated}${merged.removed.length ? `、移除 ${merged.removed.length}` : ''} 個任務（展示模式）`,
  );
}
