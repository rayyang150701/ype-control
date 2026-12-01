import { FeedbackClient } from '@/components/feedback/feedback-client';
import { DEFAULT_FEEDBACK_TOPIC } from '@/lib/feedback/constants';

export const dynamic = 'force-dynamic';

/** 問題回饋：/feedback?topic=ma-2027（預設 MA 年度整合提案）。資料由 server action 依登入者權限讀取 */
export default function FeedbackPage({ searchParams }: { searchParams: { topic?: string } }) {
  return <FeedbackClient topic={searchParams.topic || DEFAULT_FEEDBACK_TOPIC} />;
}
