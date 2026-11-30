import { ReviewOverviewClient } from '@/components/review/review-overview-client';
import { DEMO_TODAY } from '@/lib/review/__fixtures__/demo-data';
import { loadReviewOverview } from '@/lib/review/data';
import { todayInTaipei } from '@/lib/review/dates';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** 專案檢討會：多專案總表。?demo=1 或資料表尚未建立時使用去識別化樣本 */
export default async function ProjectReviewOverviewPage({ searchParams }: { searchParams: { demo?: string } }) {
  const res = await loadReviewOverview(searchParams.demo === '1');
  const today = res.mode === 'demo' ? DEMO_TODAY : todayInTaipei();
  return <ReviewOverviewClient datasets={res.data} mode={res.mode} notice={res.notice} today={today} />;
}
