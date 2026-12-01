// 合約草稿產生器：前後端共用的資料結構與格式化（不可 import 伺服器端模組）

export type TaxType = '含稅' | '未稅';
export type ItemKind = '硬體' | '軟體';

export interface PaymentTerm {
  condition: string; // 付款條件，例：工程安裝施工完成
  percent: number;   // 0-100
}

export interface AcceptItem {
  kind: ItemKind;
  name: string;  // 品名
  spec: string;  // 型號／規格
  qty: number;
  unit: string;  // 個、台、套…
  desc: string;  // 驗收單「說明」欄的補充，例：含風向風速計
}

export interface FieldCheck {
  item: string;    // 測試項目
  content: string; // 測試內容
  note: string;    // 備註預填，例：IP：____________
}

export interface FieldTest {
  device: string; // 設備名稱
  label: string;  // 點位1／第 1 台
  detail: string; // 位置或型號
  checks: FieldCheck[];
}

export interface FunctionCheck {
  item: string;     // 功能驗收項目，例：瑕疵辨識率、即時數據顯示
  criteria: string; // 驗收標準，例：連續 7 天上線運作，辨識率達 90% 以上
}

export interface ContractData {
  projectName: string;   // 合約標題用專案名稱
  productScope: string;  // 免責條款「本產品僅提供甲方○○之功能」
  amount: number;        // 合約總價（元）
  taxType: TaxType;
  deliveryDate: string;  // YYYY-MM-DD
  signDate: string;      // YYYY-MM-DD
  payments: PaymentTerm[];
  laborText: string;     // 工程勞務說明，空白則不出現
  trainingText: string;
  acceptanceDays: number;
  warrantyYears: number;
  includeSoftware: boolean; // 是否加入軟體保固條款
  items: AcceptItem[];
  fieldTests: FieldTest[];
  functionChecks: FunctionCheck[]; // 第二期款的軟體／功能驗收項目
  quotePages: number[];  // 簽呈裡報價單所在頁碼（1 起算），放進合約附件一
  extraClauses: string[]; // PM 要求的額外條款，放在「其他約定」
  warnings: string[];    // AI 不確定、需 PM 確認的事項（不輸出到文件）
}

export const DEFAULT_SINGLE_PAYMENT = '乙方交付標的物經甲方確認及驗收完成及人員教育訓練完成';

/** 慣例：第一期看硬體驗收單，第二期看實際上線後的軟體／功能驗收 */
export const DEFAULT_PAYMENTS: PaymentTerm[] = [
  { condition: '乙方完成硬體設備交貨及安裝，並經甲方依硬體驗收單（附件二）驗收合格', percent: 80 },
  { condition: '系統實際上線運作，並經甲方依軟體／功能驗收單（附件三）驗收合格', percent: 20 },
];

export function emptyContract(): ContractData {
  return {
    projectName: '',
    productScope: '',
    amount: 0,
    taxType: '含稅',
    deliveryDate: '',
    signDate: '',
    payments: DEFAULT_PAYMENTS.map((p) => ({ ...p })),
    laborText: '',
    trainingText: '乙方提供1次2小時教育訓練。',
    acceptanceDays: 60,
    warrantyYears: 1,
    includeSoftware: true,
    items: [],
    fieldTests: [],
    functionChecks: [],
    quotePages: [],
    extraClauses: [],
    warnings: [],
  };
}

const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const num = (v: unknown, fallback = 0) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(/[,，\s]/g, ''));
  return Number.isFinite(n) ? n : fallback;
};
const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const list = (v: unknown, max: number): any[] => (Array.isArray(v) ? v.slice(0, max) : []);

/** 把 AI 或使用者送來的任意 JSON 整理成合法的 ContractData */
export function normalizeContract(raw: any): ContractData {
  const base = emptyContract();
  if (!raw || typeof raw !== 'object') return base;
  const deliveryDate = str(raw.deliveryDate, 10);
  const signDate = str(raw.signDate, 10);
  const payments = list(raw.payments, 6)
    .map((p) => ({ condition: str(p?.condition, 200), percent: Math.max(0, Math.min(100, num(p?.percent))) }))
    .filter((p) => p.condition || p.percent);
  return {
    projectName: str(raw.projectName, 100),
    productScope: str(raw.productScope, 100) || str(raw.projectName, 100),
    amount: Math.max(0, Math.round(num(raw.amount))),
    taxType: raw.taxType === '未稅' ? '未稅' : '含稅',
    deliveryDate: isDate(deliveryDate) ? deliveryDate : '',
    signDate: isDate(signDate) ? signDate : '',
    payments: payments.length ? payments : base.payments,
    laborText: str(raw.laborText, 300),
    trainingText: str(raw.trainingText, 300) || base.trainingText,
    acceptanceDays: Math.max(1, Math.min(365, Math.round(num(raw.acceptanceDays, 60)))),
    warrantyYears: Math.max(1, Math.min(10, Math.round(num(raw.warrantyYears, 1)))),
    includeSoftware: raw.includeSoftware !== false,
    items: list(raw.items, 80).map((it): AcceptItem => ({
      kind: it?.kind === '軟體' ? '軟體' : '硬體',
      name: str(it?.name, 100),
      spec: str(it?.spec, 200),
      qty: Math.max(0, num(it?.qty, 1)),
      unit: str(it?.unit, 10) || (it?.kind === '軟體' ? '套' : '個'),
      desc: str(it?.desc, 300),
    })).filter((it) => it.name),
    fieldTests: list(raw.fieldTests, 60).map((f) => ({
      device: str(f?.device, 100),
      label: str(f?.label, 50),
      detail: str(f?.detail, 150),
      checks: list(f?.checks, 20).map((c) => ({
        item: str(c?.item, 50),
        content: str(c?.content, 300),
        note: str(c?.note, 100),
      })).filter((c) => c.item || c.content),
    })).filter((f) => f.device),
    functionChecks: list(raw.functionChecks, 30).map((f) => ({
      item: str(f?.item, 100),
      criteria: str(f?.criteria, 300),
    })).filter((f) => f.item),
    quotePages: Array.from(new Set(list(raw.quotePages, 4).map((n) => Math.round(num(n))).filter((n) => n >= 1 && n <= 500))),
    extraClauses: list(raw.extraClauses, 10).map((s) => str(s, 1000)).filter(Boolean),
    warnings: list(raw.warnings, 20).map((w) => str(w, 300)).filter(Boolean),
  };
}

// ---------- 格式化 ----------

const ZH = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

/** 1-999 轉中文數字：60 → 六十、15 → 十五 */
export function zhNumber(n: number): string {
  n = Math.floor(n);
  if (n <= 0 || n >= 1000) return String(n);
  const h = Math.floor(n / 100), t = Math.floor((n % 100) / 10), o = n % 10;
  let s = '';
  if (h) s += ZH[h] + '百';
  if (t) s += (t === 1 && !h ? '' : ZH[t]) + '十';
  else if (h && o) s += '零';
  if (o) s += ZH[o];
  return s;
}

export function rocDate(iso: string): { y: string; m: string; d: string; text: string } {
  if (!iso) return { y: '＿＿＿', m: '＿＿', d: '＿＿', text: '＿＿＿年＿＿月＿＿日' };
  const [y, m, d] = iso.split('-').map(Number);
  const r = { y: String(y - 1911), m: String(m), d: String(d) };
  return { ...r, text: `${r.y}年${r.m}月${r.d}日` };
}

const BLANK = '＿＿＿＿';
export const money = (n: number) => (n ? `NT$${Math.round(n).toLocaleString('en-US')}元` : `NT$${BLANK}元`);

/** 依比例算各期金額；最後一期吸收四捨五入差額，總和必等於合約總價 */
export function paymentAmounts(amount: number, payments: PaymentTerm[]): number[] {
  const out = payments.map((p) => Math.round((amount * p.percent) / 100));
  if (out.length) out[out.length - 1] = amount - out.slice(0, -1).reduce((a, b) => a + b, 0);
  return out;
}

export function paymentTexts(c: ContractData): string[] {
  const tax = `(${c.taxType})`;
  const sum = c.payments.reduce((a, p) => a + p.percent, 0);
  if (c.payments.length === 1 && sum === 100) {
    const cond = c.payments[0].condition || DEFAULT_SINGLE_PAYMENT;
    return [`甲方於${cond}後，開立總價金100%發票。甲方於收到乙方發票後30日內將款項${money(c.amount)}${tax}匯款至乙方指定帳戶。`];
  }
  const amounts = paymentAmounts(c.amount, c.payments);
  return c.payments.map(
    (p, i) =>
      `第${zhNumber(i + 1)}期款項於${p.condition || BLANK}後，甲方應給付乙方總價金之${p.percent || BLANK}%，為${money(amounts[i])}整${tax}。甲方於收到乙方發票後30日內將款項匯款至乙方指定帳戶。`,
  );
}

/** 下載畫面顯示各期金額，方便 PM 核對 */
export function paymentSummary(c: ContractData): string[] {
  const amounts = paymentAmounts(c.amount, c.payments);
  return c.payments.map((p, i) => `第${zhNumber(i + 1)}期 ${p.percent}%：${c.amount ? money(amounts[i]) : '金額未填'}｜${p.condition || '條件未填'}`);
}

/** 草稿裡留空、需要 PM 補的地方；不擋產出，列在下載畫面提醒 */
export function missingFields(c: ContractData): { keyword: string; text: string }[] {
  const out: { keyword: string; text: string }[] = [];
  if (!c.projectName) out.push({ keyword: '專案名稱', text: '專案名稱留空' });
  if (!c.amount) out.push({ keyword: '金額', text: '合約金額留空' });
  if (!c.deliveryDate) out.push({ keyword: '交貨', text: '交貨期限留空' });
  const sum = c.payments.reduce((a, p) => a + p.percent, 0);
  if (Math.abs(sum - 100) > 0.001) out.push({ keyword: '付款比例', text: `付款比例合計 ${sum}%，不是 100%` });
  if (c.payments.some((p) => !p.condition)) out.push({ keyword: '付款條件', text: '有付款期別沒有付款條件' });
  if (!c.items.some((i) => i.kind === '硬體')) out.push({ keyword: '附件二', text: '附件二硬體驗收品項是空的' });
  if (!c.functionChecks.length) out.push({ keyword: '附件三', text: '附件三軟體／功能驗收項目是空的' });
  if (!c.quotePages.length) out.push({ keyword: '附件一', text: '附件一沒有放入報價單（簽呈裡找不到）' });
  return out;
}

/** 轉成 docxtemplater 用的資料 */
export function templateData(c: ContractData) {
  const sign = rocDate(c.signDate);
  const hwItems = c.items.filter((i) => i.kind === '硬體');
  const swItems = c.items.filter((i) => i.kind === '軟體');
  const numbered = <T,>(rows: T[]) => rows.map((r, i) => ({ no: i + 1, ...r }));
  const qtyText = (it: AcceptItem) => `${it.qty} ${it.unit}`.trim();
  const emptyRow = { no: '', name: '（無）', desc: '', note: '' };
  // 驗收單（附件二硬體／附件三軟體與功能）各自從 1 編號
  const hardware = numbered(hwItems.map((it) => ({
    name: it.name,
    desc: [it.spec ? `${it.spec} × ${qtyText(it)}` : `× ${qtyText(it)}`, it.desc].filter(Boolean).join('\n'),
    note: '',
  })));
  const software = numbered([
    ...swItems.map((it) => ({ name: it.name, desc: [it.spec, `× ${qtyText(it)}`, it.desc].filter(Boolean).join('\n'), note: '' })),
    ...c.functionChecks.map((f) => ({ name: f.item, desc: f.criteria, note: '' })),
  ]);
  // 合約附件二、附件三的表格
  const blankAnnex = [{ no: 1, kind: '', name: BLANK, spec: '', qty: '' }];
  const hardwareItems = numbered(hwItems.map((it) => ({ kind: it.kind, name: it.name, spec: it.spec, qty: qtyText(it) })));
  const functionItems = numbered([
    ...swItems.map((it) => ({ kind: it.kind, name: it.name, spec: it.spec, qty: qtyText(it) })),
    ...c.functionChecks.map((f) => ({ kind: '功能', name: f.item, spec: f.criteria, qty: '' })),
  ]);
  const projectName = c.projectName || `${BLANK}專案`;
  return {
    projectName,
    productScope: c.productScope || projectName,
    amountText: `${money(c.amount)}(${c.taxType})`,
    deliveryDateRoc: rocDate(c.deliveryDate).text,
    payments: paymentTexts(c).map((text) => ({ text })),
    laborText: c.laborText,
    trainingText: c.trainingText,
    acceptanceDaysText: zhNumber(c.acceptanceDays),
    warrantyText: `${zhNumber(c.warrantyYears)}年`,
    includeSoftware: c.includeSoftware,
    signY: sign.y,
    signM: sign.m,
    signD: sign.d,
    signDateRoc: c.signDate ? sign.text : '＿＿＿年＿＿月＿＿日',
    hardwareItems: hardwareItems.length ? hardwareItems : blankAnnex,
    functionItems: functionItems.length ? functionItems : blankAnnex,
    hardware: hardware.length ? hardware : [emptyRow],
    software: software.length ? software : [emptyRow],
    fieldTests: c.fieldTests,
    extraClauses: c.extraClauses,
  };
}
