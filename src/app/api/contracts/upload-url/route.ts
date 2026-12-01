import { randomUUID } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { authorizeContracts } from '@/lib/module-access-server';
import { CONTRACT_BUCKET, MAX_PETITION_BYTES, ensureBucket } from '@/lib/contracts/storage';

export const dynamic = 'force-dynamic';

// 簽呈 PDF 常超過 Vercel 4.5MB 請求上限，所以由瀏覽器直接上傳到 Supabase Storage
export async function POST(request: NextRequest) {
  const access = await authorizeContracts();
  if (!access.ok) return NextResponse.json({ error: access.message }, { status: access.status });
  const body = await request.json().catch(() => null);
  const size = Number(body?.size) || 0;
  const fileName = typeof body?.fileName === 'string' ? body.fileName : '';
  if (!/\.pdf$/i.test(fileName)) return NextResponse.json({ error: '請上傳 PDF 格式的簽呈' }, { status: 400 });
  if (size > MAX_PETITION_BYTES) return NextResponse.json({ error: '檔案超過 30MB' }, { status: 400 });

  try {
    await ensureBucket();
    const path = `uploads/${randomUUID()}.pdf`;
    const { data, error } = await createClient().storage.from(CONTRACT_BUCKET).createSignedUploadUrl(path);
    if (error || !data) throw new Error(error?.message || '無法建立上傳連結');
    return NextResponse.json({ path, token: data.token });
  } catch (err: any) {
    console.error('[contracts/upload-url]', err?.message);
    return NextResponse.json({ error: err?.message || '無法建立上傳連結' }, { status: 500 });
  }
}
