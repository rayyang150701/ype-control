import { NextRequest, NextResponse } from 'next/server';
import { extractContract } from '@/lib/contracts/extract';
import { downloadFile, isPetitionPath } from '@/lib/contracts/storage';
import { taipeiToday } from '@/lib/ai-todo';

export const maxDuration = 300;
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  if (!isPetitionPath(body?.path)) return NextResponse.json({ error: '請先上傳簽呈' }, { status: 400 });
  const pmNotes = typeof body?.pmNotes === 'string' ? body.pmNotes.trim().slice(0, 4000) : '';
  const fileName = typeof body?.fileName === 'string' ? body.fileName.slice(0, 200) : '簽呈.pdf';

  try {
    const pdf = await downloadFile(body.path);
    const data = await extractContract(pdf, fileName, pmNotes, taipeiToday());
    return NextResponse.json({ data });
  } catch (err: any) {
    console.error('[contracts/extract]', err?.message);
    const message = err?.name === 'TimeoutError' ? 'AI 讀取簽呈逾時，請再試一次' : err?.message || '整理失敗';
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
