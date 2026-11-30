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
assert.strictEqual(verify.unexplainedDays, -1, 'F/A 合計 305 比延遲 304 多 1 天，應提醒');

const install = phase('安裝階段');
assert.strictEqual(install.row.delayDays, 69, '安裝階段延遲應為 69 天');
assert.deepStrictEqual(install.fa.map((f) => f.days).sort((x, y) => x - y), [34, 35], '安裝階段 F/A 應為 35＋34 天');
assert.strictEqual(install.unexplainedDays, 0);

for (const p of [verify, install]) {
  assert.ok(p.ca.length > 0 && p.ca.every((c) => c.owner === 'PMO'), `${p.row.task.name} C/A 負責人應為 PMO`);
}

// 與上次檢討比
assert.strictEqual(verify.change.newFa.length, 1, '驗證階段應顯示新增 F/A 1 條');
assert.strictEqual(install.change.completedCa.length, 1, '安裝階段應顯示 C/A 已完成 1 條');
assert.strictEqual(phase('驗收階段').change.delta, 18, '驗收階段應比上次 +18 天');

console.log('OK：驗證 304 天（F/A 126＋179）、安裝 69 天（F/A 35＋34）、C/A 負責 PMO、與上次比變化正確');
