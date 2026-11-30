/**
 * 已知差異：MS Project 存檔裡的值本身不一致（存檔時沒有重算），不是引擎算錯。
 * 測試會檢查：不一致的項目必須「剛好」是這裡列的；若某項已經一致了，也要從這裡移除。
 */
export interface KnownDifference {
  file: string;
  /** 列出的任務；'*' 代表整份案例都不能當標準答案 */
  ids: number[] | '*';
  fields: Array<'start' | 'finish' | 'critical' | 'percent' | 'totalFloat'>;
  reason: string;
}

export const KNOWN_DIFFERENCES: KnownDifference[] = [
  {
    file: 'case-04.json',
    ids: '*',
    fields: ['start', 'finish', 'critical', 'percent', 'totalFloat'],
    reason:
      'MS Project 存檔時沒有重算：摘要任務的日期沒有包住自己的子任務（例：摘要 5/3～6/16，唯一的子任務卻是 7/29～8/29），' +
      '專案開始日落在週六，沒有前置任務的「越早越好」任務排在 10 個月後。這份檔的「答案」本身矛盾，不能當標準答案。',
  },
  {
    file: 'case-07.json',
    ids: [11, 12],
    fields: ['totalFloat'],
    reason:
      'MS Project 存的總浮時是舊值：case-05 與 case-07 的輸入（工期、相依、限制、實際日期、日曆）完全相同，' +
      'case-05 存 137／157 天、case-07 卻存 5／25 天。引擎兩份都算 137／157。要徑旗標兩份都一致（都不是要徑）。',
  },
  {
    file: 'case-15.json',
    ids: [17, 18],
    fields: ['totalFloat'],
    reason:
      'MS Project 存的總浮時是舊值：任務 17、18 的唯一後續任務 19 最晚開始是 11/18（FS、無延後），' +
      '最晚完成應為 11/17（浮時 29 天），存檔卻是 11/13（27 天），與檔案自己的數字矛盾。要徑旗標一致（都不是要徑）。',
  },
];

export function isKnown(file: string, id: number, field: KnownDifference['fields'][number]): KnownDifference | undefined {
  return KNOWN_DIFFERENCES.find(
    (k) => k.file === file && (k.ids === '*' || k.ids.includes(id)) && k.fields.includes(field),
  );
}
