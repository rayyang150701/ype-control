/**
 * 計畫排程的「公司標準範本」。
 *
 * ⚠ 暫定內容：正式範本由排程引擎軌道從公司 .mpp 歸納、Ray 審過後再替換這個檔案。
 *   替換時只要改 PLAN_TEMPLATES 的資料，畫面與「從範本建立」的機制不用改。
 *
 * 欄位說明
 * - level：大綱層級，第一層＝1（第一層就是檢討頁的「階段」）。
 * - duration：工期（工作日），0＝里程碑。摘要任務（下一列層級比較深）的工期由子任務推得，這裡填 0 即可。
 * - predecessors：前置任務，寫法同畫面（用範本裡的列號）：'2'＝第 2 列完成才開始；'4SS+3'、'5FF-1'。
 * - 不放任何真實專案、客戶或人名。
 */

export interface PlanTemplateTask {
  name: string;
  level: number;
  duration: number;
  predecessors?: string;
  owner?: string;
  note?: string;
}

export interface PlanTemplate {
  id: string;
  name: string;
  description: string;
  /** true＝暫定內容，畫面會標示「暫定」 */
  provisional?: boolean;
  tasks: PlanTemplateTask[];
}

export const PLAN_TEMPLATES: PlanTemplate[] = [
  {
    id: 'standard-v0',
    name: '公司標準範本（暫定）',
    description: '開案 → 簽呈／合約 → 軟硬體設計 → 備料 → 安裝 → 驗證 → 教育訓練 → 驗收。工期為暫定預設值，請依專案調整。',
    provisional: true,
    tasks: [
      /* 1 */ { name: '專案開案', level: 1, duration: 0, note: '里程碑' },
      /* 2 */ { name: '簽呈／合約', level: 1, duration: 10, predecessors: '1' },
      /* 3 */ { name: '設計', level: 1, duration: 0 },
      /* 4 */ { name: '軟體設計', level: 2, duration: 20, predecessors: '2' },
      /* 5 */ { name: '硬體設計', level: 2, duration: 15, predecessors: '2' },
      /* 6 */ { name: '備料', level: 1, duration: 30, predecessors: '5' },
      /* 7 */ { name: '安裝', level: 1, duration: 15, predecessors: '6' },
      /* 8 */ { name: '驗證', level: 1, duration: 20, predecessors: '7, 4' },
      /* 9 */ { name: '教育訓練', level: 1, duration: 5, predecessors: '8' },
      /* 10 */ { name: '驗收', level: 1, duration: 5, predecessors: '9' },
    ],
  },
];

export function findPlanTemplate(id: string): PlanTemplate | undefined {
  return PLAN_TEMPLATES.find((t) => t.id === id);
}
