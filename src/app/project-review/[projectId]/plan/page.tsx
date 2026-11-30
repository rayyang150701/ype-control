import { notFound } from 'next/navigation';
import { PlanClient } from '@/components/review/plan-client';
import { DEMO_TODAY } from '@/lib/review/__fixtures__/demo-data';
import { loadPlanPage } from '@/lib/review/data';
import { todayInTaipei } from '@/lib/review/dates';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** 計畫排程（規格 P2）：在網站上直接建立／修改專案排程，取代 MS Project */
export default async function ProjectPlanPage({
  params,
  searchParams,
}: {
  params: { projectId: string };
  searchParams: { demo?: string };
}) {
  const res = await loadPlanPage(decodeURIComponent(params.projectId), searchParams.demo === '1');
  if (!res.data) notFound();
  const today = res.mode === 'demo' ? DEMO_TODAY : todayInTaipei();
  return (
    <PlanClient
      initial={res.data.dataset}
      mode={res.mode}
      notice={res.notice}
      today={today}
      holidays={res.data.holidays}
      copySources={res.data.copySources}
      defaultStart={res.data.defaultStart}
    />
  );
}
