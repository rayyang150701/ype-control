/**
 * 標準答案測試：由 .mpp 轉出的去識別化案例，引擎重算結果必須與 MS Project 一致。
 * 只有 __fixtures__/known-differences.ts 列出的項目（MS Project 存檔本身矛盾）可以不同。
 * 跑 `npm test` 會在最後印出一致率表（README 的數字就是從這裡來的）。
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { checkCase, type CaseStats, type FixtureCase } from './__fixtures__/check';
import { KNOWN_DIFFERENCES, isKnown } from './__fixtures__/known-differences';

const dir = join(__dirname, '__fixtures__');
const files = readdirSync(dir)
  .filter((f) => /^case-\d+\.json$/.test(f))
  .sort();

const all: CaseStats[] = [];

describe('MS Project 標準答案', () => {
  it('至少 20 份案例', () => {
    expect(files.length).toBeGreaterThanOrEqual(20);
  });

  for (const f of files) {
    it(f, () => {
      const c = JSON.parse(readFileSync(join(dir, f), 'utf8')) as FixtureCase;
      const st = checkCase(f, c);
      all.push(st);
      const unexpected = st.mismatches.filter((m) => !isKnown(f, m.id, m.field));
      expect(unexpected, `${f}（${c.name}）不一致`).toEqual([]);
      // 已知差異若已經一致，就該從清單移除
      for (const k of KNOWN_DIFFERENCES.filter((x) => x.file === f && x.ids !== '*')) {
        for (const id of k.ids as number[]) {
          const still = st.mismatches.some((m) => m.id === id && k.fields.includes(m.field));
          expect(still, `${f} 任務 ${id} 已一致，請從 known-differences 移除`).toBe(true);
        }
      }
      if (!KNOWN_DIFFERENCES.some((k) => k.file === f && k.ids === '*')) {
        expect(st.projectFinish.actual).toBe(st.projectFinish.expected);
      }
    });
  }

  afterAll(() => {
    // 除錯用：ENGINE_DEBUG=<檔案路徑> 會把所有不一致寫成 JSON
    if (process.env.ENGINE_DEBUG) writeFileSync(process.env.ENGINE_DEBUG, JSON.stringify(all, null, 1));
    const report = (rows: CaseStats[]) => {
      const sum = (k: 'dates' | 'critical' | 'percent' | 'float') =>
        rows.reduce((a, s) => ({ ok: a.ok + s[k].ok, total: a.total + s[k].total }), { ok: 0, total: 0 });
      const pct = (x: { ok: number; total: number }) =>
        `${x.ok}/${x.total}（${((100 * x.ok) / Math.max(1, x.total)).toFixed(1)}%）`;
      const pf = rows.filter((s) => s.projectFinish.actual === s.projectFinish.expected).length;
      return [
        `  開始＋完成日期：${pct(sum('dates'))}`,
        `  要徑旗標：      ${pct(sum('critical'))}`,
        `  摘要完成%：     ${pct(sum('percent'))}`,
        `  總浮時：        ${pct(sum('float'))}`,
        `  專案完工日：    ${pf}/${rows.length}`,
      ].join('\n');
    };
    const whole = new Set(KNOWN_DIFFERENCES.filter((k) => k.ids === '*').map((k) => k.file));
    const valid = all.filter((s) => !whole.has(s.file));
    const n = (rows: CaseStats[]) => `${rows.length} 份案例、${rows.reduce((a, s) => a + s.tasks, 0)} 個任務`;
    // eslint-disable-next-line no-console
    console.log(
      [
        `一致率｜全部（${n(all)}）`,
        report(all),
        `一致率｜排除存檔未重算的案例（${n(valid)}）`,
        report(valid),
      ].join('\n'),
    );
  });
});
