import { describe, expect, it } from 'vitest';
import { buildLegacySamples, DEMO_TODAY } from './__fixtures__/demo-data';
import { buildReviewSnapshot } from './calc';
import { demoSaveReview } from './demo-mutations';
import { movement, prepareMeeting, type MeetingInput } from './preparation';

const input: MeetingInput = {
  requestId: '477c1cf5-7313-49f2-8af0-26e64787949a',
  previousId: null,
  decisions: [
    {
      id: 'trial',
      question: '確認驗收窗口',
      phase: '全案',
      owner: 'PM',
      deadline: DEMO_TODAY,
      impact: '影響驗收',
      status: '待決',
      conclusion: '',
      decidedOn: '',
      caId: '',
    },
  ],
};

describe('跨會議的檢討準備', () => {
  it('以日曆天比較，無基準時保留缺值', () => {
    expect(movement('2026-12-16', '2026-12-20')).toBe('延後 4 天');
    expect(movement(undefined, '2026-12-20')).toBe('無法比較');
  });
  it('採待辦期限判定逾期，同時保留原對策期限', () => {
    const ds = buildLegacySamples()[0];
    const ca = { ...ds.correctiveActions[0], status: 'open' as const, dueDate: '2026-12-10', linkedDue: DEMO_TODAY };
    ds.correctiveActions = [ca];
    const prep = () =>
      prepareMeeting(ds, buildReviewSnapshot(ds, DEMO_TODAY), DEMO_TODAY).commitments.find((c) => c.id === ca.id)!;
    expect(prep().status).toBe('今日到期');
    ca.linkedDue = '2026-11-29';
    expect(prep().status).toBe('逾期');
    expect(prep().now?.dueDate).toBe('2026-12-10');
  });
  it('首次存檔、重試、並行與舊快照', () => {
    const ds = buildLegacySamples()[0];
    ds.reviews = [];
    const result = demoSaveReview(ds, DEMO_TODAY, '首次', input);
    expect(result.success).toBe(true);
    if (!result.success) throw Error(result.message);
    const retry = demoSaveReview(result.data, DEMO_TODAY, '首次', input);
    expect(retry.success && retry.data.reviews.length).toBe(1);
    const stale = demoSaveReview(result.data, DEMO_TODAY, '另一場', {
      ...input,
      requestId: '077c1cf5-7313-49f2-8af0-26e64787949a',
    });
    expect(stale.success).toBe(false);
    expect(result.data.reviews[0].snapshot.decisions?.[0].owner).toBe('PM');
    expect(ds.reviews.length).toBe(0);
  });
  it('已決需有結論與日期', () => {
    const ds = buildLegacySamples()[0];
    ds.reviews = [];
    const result = demoSaveReview(ds, DEMO_TODAY, '', {
      ...input,
      decisions: [{ ...input.decisions[0], status: '已決' }],
    });
    expect(result.success).toBe(false);
  });
});
