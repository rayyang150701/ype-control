import { notFound } from 'next/navigation';
import { ProjectReviewClient } from '@/components/review/project-review-client';
import { DEMO_TODAY } from '@/lib/review/__fixtures__/demo-data';
import { loadProjectReview } from '@/lib/review/data';
import { todayInTaipei } from '@/lib/review/dates';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** 專案檢討會：單一專案檢討頁 */
export default async function ProjectReviewPage({
  params,
  searchParams,
}: {
  params: { projectId: string };
  searchParams: { demo?: string };
}) {
  const res = await loadProjectReview(decodeURIComponent(params.projectId), searchParams.demo === '1');
  if (!res.data) notFound();
  const today = res.mode === 'demo' ? DEMO_TODAY : todayInTaipei();
  return <ProjectReviewClient initial={res.data} mode={res.mode} notice={res.notice} today={today} />;
}
