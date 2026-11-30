/**
 * 計畫排程的「公司標準範本」——定案版（Ray 已審，2026-11-30，第 2 版）。
 * 來源：排程引擎軌道從 17 個專案的 .mpp 歸納（工期＝工作天中位數，range＝範圍，畫面當參考提示）。
 *
 * 規則
 * - 預設範本 A「設備導入型」；建立時勾「含客製開發／AI」改用範本 B「開發整合型」。
 * - 前置全部是 FS、沒有延後，用 key 指向前置任務；寫在摘要上的前置會套用到底下所有子任務（引擎支援）。
 * - 選用區塊（optional: 'poc'）：建立時勾選才加入；沒勾時整段不建立，
 *   原本接在它後面的任務（sign）改接它的前置（A：start；B：eval）。
 * - 可複製區塊（repeatable：lines.site）：每條產線／廠區各自一段「安裝 → 測試 → 驗證 → 專案驗收」，
 *   建立時指定幾份（或之後在計畫排程頁按「複製此區塊」）。內部前置、從外面接進來的前置（例如 B 的 design.dev）
 *   都跟著每一份複製；後面的 manual 要等全部份數完成。
 *   為了讓檢討頁每條產線各自一張階段卡、各自算延誤，建立時會把這個區塊提到第一層，
 *   名稱是「產線 1：施工與驗收階段」（只有一份時就是「施工與驗收階段」），見 plan.ts 的 planFromTemplate。
 *
 * 名稱都是通用名稱，不含客戶、廠區、產線或人名。
 */
import type { LinkType } from '@/lib/schedule-engine';

export interface PlanTemplatePred {
  key: string;
  type?: LinkType;
  lag?: number;
}

export interface PlanTemplateTask {
  key: string;
  name: string;
  level: number;
  /** 工作天；0＝里程碑；摘要填 0（由子任務彙總） */
  duration: number;
  /** 參考範圍（畫面放在備註當提示），例如 '22–87' */
  range?: string;
  after?: (string | PlanTemplatePred)[];
  owner?: string;
  note?: string;
  /** 選用區塊的選項 id；標在區塊的最上層 */
  optional?: string;
  /** 可依產線／廠區複製的區塊；標在區塊的最上層 */
  repeatable?: boolean;
}

export interface PlanTemplateOption {
  id: string;
  label: string;
  description: string;
}

export interface PlanTemplate {
  id: string;
  name: string;
  description: string;
  /** 不含 POC、只有一份產線區塊時，照中位數的總長（工作天），畫面提示用 */
  typicalDays?: number;
  options?: PlanTemplateOption[];
  tasks: PlanTemplateTask[];
}

const POC_OPTION: PlanTemplateOption = {
  id: 'poc',
  label: '含 POC 驗證',
  description: '在簽約前加入 POC 驗證階段（驗證計畫、設備準備、現場安裝設定、追蹤驗證、結果報告）',
};

/** POC 選用區塊（兩份範本相同，只有接在誰後面不同） */
function pocBlock(after: string): PlanTemplateTask[] {
  return [
    { key: 'poc', name: 'POC 驗證階段', level: 1, duration: 0, after: [after], optional: 'poc' },
    { key: 'poc.plan', name: 'POC 驗證計畫', level: 2, duration: 5 },
    { key: 'poc.prep', name: 'POC 設備準備', level: 2, duration: 22, range: '22–87', after: ['poc.plan'] },
    { key: 'poc.install', name: 'POC 現場安裝設定', level: 2, duration: 1, range: '1–6', after: ['poc.prep'] },
    { key: 'poc.track', name: 'POC 追蹤驗證', level: 2, duration: 20, range: '20–179', after: ['poc.install'] },
    { key: 'poc.report', name: 'POC 結果報告', level: 2, duration: 5, after: ['poc.track'] },
  ];
}

export const PLAN_TEMPLATES: PlanTemplate[] = [
  {
    id: 'equipment',
    name: 'A 設備導入型',
    description: '開案 →（POC）→ 簽呈／合約／訂單 → 備料 → 每條產線：施工安裝 → 測試 → 驗證 → 專案驗收 → 教材 → 教育訓練',
    typicalDays: 147,
    options: [POC_OPTION],
    tasks: [
      { key: 'start', name: '專案開案', level: 1, duration: 0 },
      ...pocBlock('start'),
      // 沒有 POC 時自動改接 start
      { key: 'sign', name: '簽呈／合約／訂單', level: 1, duration: 1, range: '1–56', after: ['poc'] },
      { key: 'prep', name: '備料階段', level: 1, duration: 0, after: ['sign'] },
      { key: 'prep.partno', name: '建立料號', level: 2, duration: 2 },
      { key: 'prep.internal', name: '內部訂單簽呈', level: 2, duration: 4, after: ['prep.partno'] },
      { key: 'prep.request', name: '請購作業', level: 2, duration: 2, range: '1–15', after: ['prep.internal'] },
      { key: 'prep.purchase', name: '採購作業', level: 2, duration: 9, range: '1–38', after: ['prep.request'] },
      { key: 'prep.arrive', name: '物料齊料', level: 2, duration: 24, range: '24–56', after: ['prep.purchase'] },
      { key: 'lines', name: '施工與驗收階段', level: 1, duration: 0, after: ['prep'] },
      { key: 'lines.site', name: '＜產線／廠區名稱＞', level: 2, duration: 0, repeatable: true },
      { key: 'lines.site.fab', name: '支架／機構件製作', level: 3, duration: 14, range: '11–68' },
      { key: 'lines.site.arrange', name: '生產安排（配合現場排程）', level: 3, duration: 7, after: ['lines.site.fab'] },
      { key: 'lines.site.install', name: '施工安裝', level: 3, duration: 7, range: '1–246', after: ['lines.site.arrange'] },
      { key: 'lines.site.test', name: '測試', level: 3, duration: 21, range: '1–32', after: ['lines.site.install'] },
      { key: 'lines.site.verify', name: '驗證', level: 3, duration: 40, range: '20–124', after: ['lines.site.test'] },
      { key: 'lines.site.accept', name: '專案驗收', level: 3, duration: 10, range: '3–77', after: ['lines.site.verify'] },
      { key: 'manual', name: '教材／操作手冊製作', level: 1, duration: 4, range: '1–29', after: ['lines'] },
      { key: 'train', name: '教育訓練', level: 1, duration: 2, range: '1–34', after: ['manual'] },
    ],
  },
  {
    id: 'development',
    name: 'B 開發整合型',
    description: '啟始會議 → 評估 →（POC）→ 簽呈／合約 → 設計開發＋備料 → 每條產線：安裝 → 系統整合測試 → 驗證 → 專案驗收 → 操作手冊 → 教育訓練',
    typicalDays: 274,
    options: [POC_OPTION],
    tasks: [
      { key: 'start', name: '專案啟始會議', level: 1, duration: 0 },
      { key: 'eval', name: '評估階段', level: 1, duration: 0, after: ['start'] },
      { key: 'eval.req', name: '需求定義', level: 2, duration: 10 },
      { key: 'eval.site', name: '場勘／現場評估', level: 2, duration: 15, range: '5–54', after: ['eval.req'] },
      { key: 'eval.quote', name: '提案／報價', level: 2, duration: 10, range: '10–30', after: ['eval.site'] },
      ...pocBlock('eval'),
      // 沒有 POC 時自動改接 eval
      { key: 'sign', name: '簽呈／合約', level: 1, duration: 1, range: '0–49', after: ['poc'] },
      { key: 'design', name: '設計開發階段', level: 1, duration: 0, after: ['sign'] },
      { key: 'design.sw', name: '軟體設計／架構', level: 2, duration: 14, range: '10–18' },
      { key: 'design.dev', name: '程式開發', level: 2, duration: 35, range: '12–71', after: ['design.sw'] },
      { key: 'design.hw', name: '硬體／機構設計', level: 2, duration: 60, range: '56–63' },
      { key: 'material', name: '備料', level: 1, duration: 75, range: '21–91', after: ['sign'] },
      { key: 'lines', name: '安裝與驗收階段', level: 1, duration: 0, after: ['material', 'design.hw'] },
      { key: 'lines.site', name: '＜產線／廠區名稱＞', level: 2, duration: 0, repeatable: true },
      { key: 'lines.site.window', name: '等待產線停機窗口', level: 3, duration: 25, range: '20–41' },
      { key: 'lines.site.install', name: '安裝／施工', level: 3, duration: 20, range: '6–29', after: ['lines.site.window'] },
      { key: 'lines.site.sit', name: '系統整合測試', level: 3, duration: 38, range: '22–74', after: ['lines.site.install', 'design.dev'] },
      { key: 'lines.site.verify', name: '驗證（AI 類含模型收集與訓練）', level: 3, duration: 60, range: '22–121', after: ['lines.site.sit'] },
      { key: 'lines.site.accept', name: '專案驗收', level: 3, duration: 10, range: '1–78', after: ['lines.site.verify'] },
      { key: 'manual', name: '操作手冊', level: 1, duration: 5, range: '0–5', after: ['lines'] },
      { key: 'train', name: '教育訓練', level: 1, duration: 5, range: '1–31', after: ['manual'] },
    ],
  },
];

/** 預設範本（A） */
export const DEFAULT_PLAN_TEMPLATE_ID = 'equipment';
/** 勾「含客製開發／AI」時改用的範本（B） */
export const CUSTOM_DEV_TEMPLATE_ID = 'development';

export function findPlanTemplate(id: string): PlanTemplate | undefined {
  return PLAN_TEMPLATES.find((t) => t.id === id);
}
