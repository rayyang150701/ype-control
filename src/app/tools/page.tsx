import { redirect } from 'next/navigation';

export const dynamic = 'force-dynamic';

export default function ToolsIndexPage() {
  redirect('/tools/completion');
}
