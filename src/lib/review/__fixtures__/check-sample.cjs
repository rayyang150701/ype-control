/**
 * 驗收檢查：用去識別化樣本重現規格 4.6 的檢討簡報數字。
 * 執行：node src/lib/review/__fixtures__/check-sample.cjs
 * （用 node_modules 裡現成的 jiti 直接跑 TypeScript，不需額外套件）
 */
const path = require('path');
const assert = require('assert');

const root = path.resolve(__dirname, '../../../..');
const jiti = require(path.join(root, 'node_modules/jiti'))(__filename, {
  alias: { '@': path.join(root, 'src') },
  interopDefault: true,
});
const { buildDemoDatasets, DEMO_TODAY } = jiti(path.join(root, 'src/lib/review/__fixtures__/demo-data.ts'));
const { computeProjectReview } = jiti(path.join(root, 'src/lib/review/calc.ts'));

const a = buildDemoDatasets().find((d) => d.project.id === 'sample-a');
const view = computeProjectReview(a, DEMO_TODAY);
const phase = (name) => view.phases.find((p) => p.row.task.name === name);

const verify = phase('驗證階段');
assert.strictEqual(verify.row.delayDays, 304, '驗證階段延遲應為 304 天');
assert.deepStrictEqual(verify.fa.map((f) => f.days).sort((x, y) => x - y), [126, 179], '驗證階段 F/A 應為 126＋179 天');
// 自動順延（2026-11-30 Ray 決定「只解釋自身延誤」）：驗證階段的開始被安裝階段推遲 69 天，這 69 天不用 F/A 說明，
// 自身延誤＝304 − 69＝235；簡報上的 F/A 合計 305 是解釋整段延誤（舊做法），所以畫面提醒「F/A 比自身延誤多 70 天」。
// 這是預期的提示，不是錯誤（見同資料夾 README.md）。
assert.strictEqual(view.reschedule.status, 'engine', '樣本 A 有相依，應依相依自動順延');
assert.strictEqual(verify.pushedDays, 69, '驗證階段應被安裝階段推遲 69 天');
assert.strictEqual(verify.pushedBy, '安裝階段');
assert.strictEqual(verify.ownDelayDays, 235);
assert.strictEqual(verify.unexplainedDays, -70, 'F/A 合計 305 比自身延誤 235 多 70 天，應提醒');

const install = phase('安裝階段');
assert.strictEqual(install.row.delayDays, 69, '安裝階段延遲應為 69 天');
assert.deepStrictEqual(install.fa.map((f) => f.days).sort((x, y) => x - y), [34, 35], '安裝階段 F/A 應為 35＋34 天');
assert.strictEqual(install.pushedDays, 0, '安裝階段的前置（設計階段）準時，沒有被推遲');
assert.strictEqual(install.unexplainedDays, 0);

for (const p of [verify, install]) {
  assert.ok(p.ca.length > 0 && p.ca.every((c) => c.owner === 'PMO'), `${p.row.task.name} C/A 負責人應為 PMO`);
}

// 與上次檢討比
assert.strictEqual(verify.change.newFa.length, 1, '驗證階段應顯示新增 F/A 1 條');
assert.strictEqual(install.change.completedCa.length, 1, '安裝階段應顯示 C/A 已完成 1 條');
assert.strictEqual(phase('驗收階段').change.delta, 18, '驗收階段應比上次 +18 天');

console.log('OK：驗證 304 天（F/A 126＋179，其中被安裝推遲 69 天）、安裝 69 天（F/A 35＋34）、C/A 負責 PMO、與上次比變化正確');
