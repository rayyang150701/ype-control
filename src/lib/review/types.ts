/**
 * 專案檢討會／實際進度（規格 P3＋P4）共用型別。
 *
 * 日期一律用 'YYYY-MM-DD' 字串（不帶時區），差距天數一律算日曆天。
 * 本檔不可 import 任何 server-only 或 'use client' 模組，伺服器與瀏覽器都會用到。
 */

import type { DELAY_REASON_CATEGORIES } from '@/lib/phase-constants';
import type { CalendarInput } from '@/lib/schedule-engine';
import type { PlanDoc, PlanState } from './plan';

export type DateStr = string; // 'YYYY-MM-DD'

// ─────────────────────────────────────────────
// 1. 匯入檔格式（由軌道 A 的 .mpp 轉換腳本產生；目前先手動定義）
// ─────────────────────────────────────────────

export type ScheduleLinkType = 'FS' | 'SS' | 'FF' | 'SF';

export interface ScheduleImportTask {
  /** 任務唯一識別（MS Project UID）。開案版本與目前排程靠它對齊。 */
  id: string;
  parentId: string | null;
  wbs: string;
  name: string;
  /** 1 = 第一層（階段）。0 = 專案摘要列（若有，會被忽略）。 */
  outlineLevel: number;
  isSummary: boolean;
  /** 工期（工作日） */
  durationDays: number;
  start: DateStr | null;
  finish: DateStr | null;
  actualStart: DateStr | null;
  actualFinish: DateStr | null;
  /** 0–100 */
  percent: number;
  owner: string | null;
}

export interface ScheduleImportLink {
  predId: string;
  succId: string;
  type: ScheduleLinkType;
  /** 正＝延後、負＝提前（工作日） */
  lagDays: number;
}

export interface ScheduleImportFile {
  format: 'ype-schedule';
  version: 1;
  /** 選填：檔案自己標明是開案版本還是目前排程；實際用途由匯入時選擇決定 */
  kind?: ScheduleImportKind;
  projectName?: string;
  exportedAt?: string;
  tasks: ScheduleImportTask[];
  links: ScheduleImportLink[];
  /** 由「計畫排程」鎖定／另存的版本：當時的計畫內容（工期、相依、限制） */
  plan?: PlanDoc;
}

export type ScheduleImportKind = 'baseline' | 'current';

// ─────────────────────────────────────────────
// 2. 系統內資料（對應 supabase/migrations/create_sched_review_tables.sql）
// ─────────────────────────────────────────────

export type DelayReasonCategory = (typeof DELAY_REASON_CATEGORIES)[number];

export interface SchedTask {
  /** 資料列 id（資料庫 uuid；展示模式為樣本 id）。F/A、C/A 用它連結。 */
  id: string;
  /** 匯入檔任務 id，與開案版本快照對齊用 */
  uid: string;
  parentUid: string | null;
  sort: number;
  wbs: string;
  name: string;
  outlineLevel: number;
  isSummary: boolean;
  durationDays: number;
  /** 目前排程開始／完成（第一版＝匯入值，之後改由排程引擎推算） */
  start: DateStr | null;
  finish: DateStr | null;
  actualStart: DateStr | null;
  actualFinish: DateStr | null;
  forecastFinish: DateStr | null;
  percent: number;
  owner: string;
  updatedAt?: string | null;
  updatedBy?: string | null;
}

export interface SchedVersion {
  id: string;
  name: string;
  isBaseline: boolean;
  reason: string;
  createdAt: string;
  createdBy: string | null;
  snapshot: ScheduleImportFile;
}

export interface DelayReason {
  id: string;
  taskId: string;
  category: DelayReasonCategory;
  description: string;
  /** 日曆天 */
  days: number;
  createdBy: string | null;
  createdAt: string;
}

export type CorrectiveActionStatus = 'open' | 'in_progress' | 'done' | 'cancelled';

export const CA_STATUS_LABELS: Record<CorrectiveActionStatus, string> = {
  open: '未開始',
  in_progress: '進行中',
  done: '已完成',
  cancelled: '取消',
};

export interface CorrectiveAction {
  id: string;
  /** 所屬第一層階段任務的 id */
  phaseTaskId: string;
  description: string;
  owner: string;
  dueDate: DateStr | null;
  status: CorrectiveActionStatus;
  /** 轉成 project_action_items 待辦後的 id */
  actionItemId: string | null;
  linkedDue?: string | null;
  createdBy: string | null;
  createdAt: string;
}

/** 檢討紀錄快照：存檔後不可修改，「與上次比」以它為準 */
export interface ReviewSnapshot {
  schemaVersion: 1;
  decisions?: import('./preparation').MeetingDecision[];
  requestId?: string;
  reviewDate: DateStr;
  baselineVersionId: string | null;
  project: {
    progress: number;
    baselineFinish: DateStr | null;
    forecastFinish: DateStr | null;
    delayDays: number | null;
  };
  phases: ReviewSnapshotPhase[];
  /** 每個任務當時的「目前」起訖，供「比較基準＝上次檢討」時畫灰條 */
  tasks: { uid: string; start: DateStr | null; finish: DateStr | null; done: boolean }[];
}

export interface ReviewSnapshotPhase {
  uid: string;
  name: string;
  baselineFinish: DateStr | null;
  currentFinish: DateStr | null;
  delayDays: number | null;
  /** 其中被前面階段推遲的天數（舊快照沒有這欄） */
  pushedDays?: number;
  fa: { id: string; category: string; description: string; days: number; taskName: string }[];
  ca: { id: string; description: string; owner: string; dueDate: DateStr | null; status: CorrectiveActionStatus }[];
}

export interface ReviewRecord {
  id: string;
  reviewDate: DateStr;
  note: string;
  createdAt: string;
  createdBy: string | null;
  snapshot: ReviewSnapshot;
}

export interface ReviewProjectInfo {
  id: string;
  name: string;
  caseNumber: string;
  responsiblePm: string;
  clientName: string;
  /** 負責 PM 是否對得上系統帳號（false＝對不上，該負責人無法在檢討會編輯；undefined＝未檢查） */
  responsiblePmIsAccount?: boolean;
  /** 內部專案狀態（undefined 視為進行中；已結案預設於總表隱藏，可勾選顯示） */
  internalStatus?: 'in_progress' | 'on_hold' | 'completed';
}

/** 一個專案在檢討會需要的全部原始資料；畫面上的數字都由 calc.ts 從它算出來 */
export interface ProjectScheduleDataset {
  project: ReviewProjectInfo;
  tasks: SchedTask[];
  baseline: SchedVersion | null;
  /** 全部版本歷程（舊到新：v1 開案版本、v2 另存新版本…） */
  versions?: SchedVersion[];
  delayReasons: DelayReason[];
  correctiveActions: CorrectiveAction[];
  /** 新到舊 */
  reviews: ReviewRecord[];
  /** 計畫排程（規格 P2）；undefined／null＝還沒建立（或資料表尚未建立） */
  plan?: PlanState | null;
  /** 目前排程的相依（sched_links，uid 對 uid）；沒有就用開案版本快照的相依 */
  links?: ScheduleImportLink[];
  /** 工作日曆（公司假日＋補班）；沒有就用內建國定假日 */
  calendar?: CalendarInput;
}

// ─────────────────────────────────────────────
// 3. Server action 輸入／輸出
// ─────────────────────────────────────────────

export interface TaskProgressInput {
  actualStart: DateStr | null;
  actualFinish: DateStr | null;
  forecastFinish: DateStr | null;
  percent: number;
}

export interface DelayReasonInput {
  taskId: string;
  category: DelayReasonCategory;
  description: string;
  days: number;
}

export interface CorrectiveActionInput {
  phaseTaskId: string;
  description: string;
  owner: string;
  dueDate: DateStr | null;
  status: CorrectiveActionStatus;
}

export type ReviewActionResult<T = ProjectScheduleDataset> =
  | { success: true; data: T; message?: string }
  | { success: false; message: string; /** true＝伺服器端找不到有效的登入憑證，需重新登入 */ needLogin?: boolean };

/** 資料來源：live＝Supabase；demo＝去識別化樣本（資料表尚未建立或 ?demo=1） */
export type ReviewDataMode = 'live' | 'demo';
