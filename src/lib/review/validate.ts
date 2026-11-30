/**
 * 輸入檢查（伺服器端與展示模式共用）。所有 server action 都先過這裡再寫入。
 */
import { z } from 'zod';
import { DELAY_REASON_CATEGORIES } from '@/lib/phase-constants';
import { isDateStr } from './dates';
import type {
  CorrectiveActionInput,
  DelayReasonInput,
  ScheduleImportFile,
  TaskProgressInput,
} from './types';

const dateOrNull = z
  .union([z.string(), z.null()])
  .optional()
  .transform((v) => (v ? v : null))
  .refine((v) => v === null || isDateStr(v), { message: '日期格式須為 YYYY-MM-DD' });

const importTask = z.object({
  id: z.union([z.string(), z.number()]).transform(String).pipe(z.string().min(1)),
  parentId: z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => (v === null || v === undefined || v === '' ? null : String(v))),
  wbs: z.string().optional().default(''),
  name: z.string().min(1, '任務名稱不可空白').max(300),
  outlineLevel: z.number().int().min(0).max(20),
  isSummary: z.boolean(),
  durationDays: z.number().min(0, '工期不可為負').max(10000),
  start: dateOrNull,
  finish: dateOrNull,
  actualStart: dateOrNull,
  actualFinish: dateOrNull,
  percent: z.number().min(0).max(100).optional().default(0),
  owner: z.union([z.string(), z.null()]).optional().transform((v) => v ?? null),
});

const importLink = z.object({
  predId: z.union([z.string(), z.number()]).transform(String),
  succId: z.union([z.string(), z.number()]).transform(String),
  type: z.enum(['FS', 'SS', 'FF', 'SF']),
  lagDays: z.number().optional().default(0),
});

const importFile = z.object({
  format: z.literal('ype-schedule', { errorMap: () => ({ message: 'format 必須是 "ype-schedule"' }) }),
  version: z.literal(1),
  kind: z.enum(['baseline', 'current']).optional(),
  projectName: z.string().optional(),
  exportedAt: z.string().optional(),
  tasks: z.array(importTask).min(1, '至少要有一個任務').max(2000),
  links: z.array(importLink).optional().default([]),
});

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; errors: string[] };

function zodErrors(err: z.ZodError): string[] {
  return err.issues.slice(0, 10).map((i) => `${i.path.join('.') || '(根)'}：${i.message}`);
}

/** 檢查匯入 JSON：結構、id 不重複、parentId 存在、實際完成 ≥ 實際開始 */
export function parseScheduleImport(raw: unknown): ValidationResult<ScheduleImportFile> {
  let data = raw;
  if (typeof raw === 'string') {
    try {
      data = JSON.parse(raw);
    } catch {
      return { ok: false, errors: ['不是有效的 JSON 檔'] };
    }
  }
  const r = importFile.safeParse(data);
  if (!r.success) return { ok: false, errors: zodErrors(r.error) };
  const file = r.data as ScheduleImportFile;

  const errors: string[] = [];
  const ids = new Set<string>();
  for (const t of file.tasks) {
    if (ids.has(t.id)) errors.push(`任務 id 重複：${t.id}`);
    ids.add(t.id);
  }
  for (const t of file.tasks) {
    if (t.parentId && !ids.has(t.parentId)) errors.push(`任務 ${t.id} 的 parentId ${t.parentId} 不存在`);
    if (t.actualStart && t.actualFinish && t.actualFinish < t.actualStart)
      errors.push(`任務 ${t.id}「${t.name}」實際完成早於實際開始`);
    if (t.start && t.finish && t.finish < t.start) errors.push(`任務 ${t.id}「${t.name}」完成早於開始`);
  }
  for (const l of file.links) {
    if (!ids.has(l.predId) || !ids.has(l.succId)) errors.push(`相依 ${l.predId}→${l.succId} 參照不存在的任務`);
  }
  if (!file.tasks.some((t) => t.outlineLevel === 1)) errors.push('找不到第一層任務（outlineLevel = 1），無法分階段');
  if (errors.length) return { ok: false, errors: errors.slice(0, 10) };
  return { ok: true, value: file };
}

const progressSchema = z
  .object({
    actualStart: dateOrNull,
    actualFinish: dateOrNull,
    forecastFinish: dateOrNull,
    percent: z.number().min(0, '完成% 介於 0–100').max(100, '完成% 介於 0–100'),
  })
  .refine((v) => !v.actualStart || !v.actualFinish || v.actualFinish >= v.actualStart, {
    message: '實際完成不可早於實際開始',
  });

/** 有實際完成 → 完成% 自動 100%、清掉預計完成（規格 5 防呆） */
export function parseProgressInput(raw: unknown): ValidationResult<TaskProgressInput> {
  const r = progressSchema.safeParse(raw);
  if (!r.success) return { ok: false, errors: zodErrors(r.error) };
  const v = r.data;
  const value: TaskProgressInput = {
    actualStart: v.actualStart,
    actualFinish: v.actualFinish,
    forecastFinish: v.actualFinish ? null : v.forecastFinish,
    percent: v.actualFinish ? 100 : Math.round(v.percent),
  };
  if (value.percent >= 100 && !value.actualFinish) {
    return { ok: false, errors: ['完成% 為 100 時請填實際完成日'] };
  }
  return { ok: true, value };
}

const faSchema = z.object({
  taskId: z.string().min(1),
  category: z.enum(DELAY_REASON_CATEGORIES as unknown as [string, ...string[]], {
    errorMap: () => ({ message: '請選擇延誤原因分類' }),
  }),
  description: z.string().trim().min(1, '請填原因說明').max(500),
  days: z.number().int('天數須為整數').min(0, '天數不可為負').max(3650),
});

export function parseDelayReasonInput(raw: unknown): ValidationResult<DelayReasonInput> {
  const r = faSchema.safeParse(raw);
  if (!r.success) return { ok: false, errors: zodErrors(r.error) };
  return { ok: true, value: r.data as DelayReasonInput };
}

const caSchema = z.object({
  phaseTaskId: z.string().min(1),
  description: z.string().trim().min(1, '請填對策內容').max(500),
  owner: z.string().trim().max(100).default(''),
  dueDate: dateOrNull,
  status: z.enum(['open', 'in_progress', 'done', 'cancelled']),
});

export function parseCorrectiveActionInput(raw: unknown): ValidationResult<CorrectiveActionInput> {
  const r = caSchema.safeParse(raw);
  if (!r.success) return { ok: false, errors: zodErrors(r.error) };
  return { ok: true, value: r.data as CorrectiveActionInput };
}

/** 任務名稱：去掉前後空白、不可空白、最多 300 字 */
export function parseTaskName(raw: unknown): ValidationResult<string> {
  if (typeof raw !== 'string') return { ok: false, errors: ['任務名稱格式錯誤'] };
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name) return { ok: false, errors: ['任務名稱不可空白'] };
  if (name.length > 300) return { ok: false, errors: ['任務名稱最多 300 字'] };
  return { ok: true, value: name };
}
