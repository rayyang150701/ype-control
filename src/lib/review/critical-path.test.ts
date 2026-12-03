import { describe, expect, it } from 'vitest';
import { buildDemoDatasets } from './__fixtures__/demo-data';
import { computeProjectReview } from './calc';
import { buildReviewAiContext, criticalChain } from './critical-path';

describe('關鍵路徑', () => {
  it('示範資料：鏈的最後一項就是專案完工日，且每一項都有任務名稱', () => {
    for (const ds of buildDemoDatasets()) {
      const view = computeProjectReview(ds, '2026-06-01');
      const chain = criticalChain(view, ds);
      if (!chain.length) continue;
      expect(chain[chain.length - 1].finish).toBe(view.summary.forecastFinish);
      expect(chain.every((c) => c.name.length > 0)).toBe(true);
      // 鏈上除了第一項外，都是被前面推遲的
      for (const c of chain.slice(1)) expect(c.pushedDays >= 0).toBe(true);
    }
  });

  it('AI 資料包含階段、關鍵路徑與自身延誤排行', () => {
    const ds = buildDemoDatasets()[0];
    const view = computeProjectReview(ds, '2026-06-01');
    const ctx = buildReviewAiContext(view, ds, '2026-06-01');
    expect(ctx.phases.length).toBe(view.phases.length);
    expect(Array.isArray(ctx.criticalPath)).toBe(true);
    expect(ctx.topOwnDelays.length).toBeLessThanOrEqual(8);
  });
});
