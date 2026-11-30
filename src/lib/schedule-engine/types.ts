/**
 * 排程引擎的輸入／輸出型別。全部是可直接 JSON 序列化的純資料。
 *
 * 日期格式：
 * - 一般寫 'YYYY-MM-DD'。開始類欄位視為當天 08:00（上班開始），完成類欄位視為當天 17:00（下班）。
 * - 只有和慣例不同時才寫時間，例如里程碑在早上完成：'2025-03-10T08:00'。只支援 08:00 與 17:00。
 */

/** ISO 日期字串 'YYYY-MM-DD'（可選 'THH:MM' 後綴，見上方說明） */
export type DateStr = string;

/** ISO 星期：1＝週一 … 7＝週日 */
export type IsoWeekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;

export interface CalendarException {
  /** 起日（含） */
  from: DateStr;
  /** 迄日（含） */
  to: DateStr;
  /** true＝這幾天上班（補班）；false＝放假 */
  working: boolean;
}

export interface CalendarInput {
  /** 一般每週的上班日，預設 [1,2,3,4,5] */
  workWeek: number[];
  exceptions: CalendarException[];
}

export type LinkType = 'FS' | 'SS' | 'FF' | 'SF';

export interface LinkInput {
  /** 前置任務 id */
  pred: number;
  /** 後續任務 id */
  succ: number;
  type: LinkType;
  /** 延後（正）或提前（負），單位工作日 */
  lag: number;
}

export type ConstraintType =
  | 'ASAP' // 越早越好
  | 'ALAP' // 越晚越好（目前當 ASAP 處理，見 README）
  | 'SNET' // 不早於…開始
  | 'SNLT' // 不晚於…開始
  | 'FNET' // 不早於…完成
  | 'FNLT' // 不晚於…完成
  | 'MSO' // 必須開始於
  | 'MFO'; // 必須完成於

export interface TaskInput {
  id: number;
  name: string;
  /** 大綱層級，第一層＝1 */
  outlineLevel: number;
  /** 上層摘要任務 id；第一層為 null */
  parentId: number | null;
  /** 是否為摘要任務（有子任務）。實際以 parentId 推得的子任務為準。 */
  summary?: boolean;
  /** auto＝自動排程；manual＝手動排程（保留輸入日期） */
  mode: 'auto' | 'manual';
  /** 工期（工作日）。摘要任務的工期由子任務推得，此欄忽略。 */
  duration: number;
  milestone?: boolean;
  constraintType?: ConstraintType;
  constraintDate?: DateStr | null;
  actualStart?: DateStr | null;
  actualFinish?: DateStr | null;
  /** 完成%（0–100），只有子任務需要填；摘要任務由引擎彙總 */
  percentComplete?: number | null;
  /**
   * 實際工期（工作日，可有小數）。沒填時＝工期 × 完成%。
   * MS Project 內部存的是實際工期，完成% 只是四捨五入後的顯示值；從 .mpp 匯入時填這欄才能完全一致。
   */
  actualDuration?: number | null;
  /** 手動排程任務的輸入開始／完成 */
  manualStart?: DateStr | null;
  manualFinish?: DateStr | null;
  owner?: string | null;
  /**
   * MS Project 相容欄位（只有從 .mpp 匯入才會有）：摘要任務本身被指派了資源、而且工時還沒做完。
   * MS Project 會讓這種摘要（和它的上層）完成% 最多 99、不算完成。系統自己建的排程不用填。
   */
  summaryWorkPending?: boolean;
}

export interface ScheduleInput {
  /** 專案開始日 */
  projectStart: DateStr;
  calendar: CalendarInput;
  tasks: TaskInput[];
  links: LinkInput[];
}

export interface TaskResult {
  id: number;
  start: DateStr;
  finish: DateStr;
  /** 推算用工期（工作日） */
  duration: number;
  /** 最晚開始／完成 */
  lateStart: DateStr;
  lateFinish: DateStr;
  /** 總浮時（工作日） */
  totalFloat: number;
  /** 要徑：總浮時 ≤ 0 且未完成 */
  critical: boolean;
  /** 完成%（摘要任務＝子任務實際工期合計 ÷ 工期合計，四捨五入；未全部完成時最多 99） */
  percent: number;
  summary: boolean;
}

export interface ScheduleResult {
  projectStart: DateStr;
  projectFinish: DateStr;
  tasks: TaskResult[];
  /** 依 id 查找 */
  byId: Record<number, TaskResult>;
  /** 提示（例如限制與相依衝突），不影響計算 */
  warnings: string[];
}

/** 循環相依：拒絕計算，並列出循環內的任務 */
export class CycleError extends Error {
  readonly taskIds: number[];
  constructor(taskIds: number[]) {
    super(`循環相依：任務 ${taskIds.join(' → ')}`);
    this.name = 'CycleError';
    this.taskIds = taskIds;
  }
}

/** 輸入資料不合法（工期為負、實際完成早於實際開始、找不到任務…） */
export class ScheduleInputError extends Error {
  readonly taskId?: number;
  constructor(message: string, taskId?: number) {
    super(message);
    this.name = 'ScheduleInputError';
    this.taskId = taskId;
  }
}

// ---------- 版本比較 ----------

/** 比較用的一個任務：某版本的原定或目前日期 */
export interface CompareTask {
  id: number;
  name?: string;
  start: DateStr | null;
  finish: DateStr | null;
  /** 實際完成（已完成的任務） */
  actualFinish?: DateStr | null;
  /** 預計完成（未完成、負責人估的日期） */
  forecastFinish?: DateStr | null;
  /** 目前版本有沒有完成 */
  done?: boolean;
  critical?: boolean;
  summary?: boolean;
  parentId?: number | null;
  /** 工期（工作日），用來拆分自身延誤 */
  duration?: number;
}

export interface CompareInput {
  /** 比較基準（例如原始版本） */
  baseline: { projectFinish: DateStr | null; tasks: CompareTask[] };
  /** 目前版本 */
  current: { projectFinish: DateStr | null; tasks: CompareTask[] };
  /** 今天（由呼叫端傳入，引擎不自己取） */
  today: DateStr;
}

export type VarianceStatus =
  | 'late' // 延誤
  | 'early' // 提前
  | 'on-time' // 準時
  | 'added' // 基準之後才新增，不計延誤
  | 'removed'; // 目前版本已刪除

export interface TaskVariance {
  id: number;
  name?: string;
  status: VarianceStatus;
  baselineStart: DateStr | null;
  baselineFinish: DateStr | null;
  /** 用來比較的目前完成日（實際 → 預計 → 今天 → 推算） */
  currentFinish: DateStr | null;
  /** currentFinish 的來源 */
  finishSource: 'actual' | 'forecast' | 'today' | 'scheduled' | null;
  /** 完成日差（日曆天）；正＝晚了，負＝提前 */
  finishVarianceDays: number | null;
  /** 開始日差（日曆天） */
  startVarianceDays: number | null;
  /** 被前置任務推遲的天數（日曆天，≥0） */
  pushedDays: number | null;
  /** 自身延誤（日曆天）＝完成日差 − 被推遲；可為負（自己做得比較快） */
  ownDelayDays: number | null;
  /** 未完成、已過原定完成日、又沒填預計完成日 → 提示負責人更新 */
  needsUpdate: boolean;
  critical: boolean;
  summary: boolean;
}

export interface CompareResult {
  tasks: TaskVariance[];
  /** 專案完工差（日曆天）；正＝延誤 */
  projectVarianceDays: number | null;
  baselineProjectFinish: DateStr | null;
  currentProjectFinish: DateStr | null;
}
