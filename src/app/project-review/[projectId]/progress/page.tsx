import { notFound } from 'next/navigation';
import { ProgressClient } from '@/components/review/progress-client';
import { DEMO_TODAY } from '@/lib/review/__fixtures__/demo-data';
import { loadProjectReview } from '@/lib/review/data';
import { todayInTaipei } from '@/lib/review/dates';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** 實際進度：負責人填實際開始／完成、預計完成、完成%、F/A（手機卡片式） */
export default async function ProjectProgressPage({
  params,
  searchParams,
}: {
  params: { projectId: string };
  searchParams: { demo?: string };
}) {
  const res = await loadProjectReview(decodeURIComponent(params.projectId), searchParams.demo === '1');
  if (!res.data) notFound();
  const today = res.mode === 'demo' ? DEMO_TODAY : todayInTaipei();
  return <ProgressClient initial={res.data} mode={res.mode} notice={res.notice} today={today} />;
}
