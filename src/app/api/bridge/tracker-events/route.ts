import { NextRequest, NextResponse } from 'next/server';
import { getSessionAccess } from '@/lib/module-access-server';
import { getTrackerBaseUrl, signBridgeToken } from '@/lib/bridge-auth';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const access = await getSessionAccess();
  if (!access.ok) {
    return NextResponse.json({ error: access.message || '請先登入' }, { status: access.status });
  }
  const email = access.email.toLowerCase();
  // 僅億威內部人員（非外部客戶）可檢視 PM Tracker 內部事件流
  if (!access.isAdmin && !email.endsWith('@emmt.com.tw') && !email.includes('emmt')) {
    return NextResponse.json({ linked: false, events: [] });
  }

  const ypeProjectId = req.nextUrl.searchParams.get('ypeProjectId');
  const days = Number(req.nextUrl.searchParams.get('days') || '30');
  if (!ypeProjectId) {
    return NextResponse.json({ error: '缺少 ypeProjectId' }, { status: 400 });
  }

  try {
    const token = signBridgeToken({ actorEmail: access.email, actorName: access.displayName });
    const base = getTrackerBaseUrl();
    const res = await fetch(
      `${base}/api/bridge/tracker-events?ypeProjectId=${encodeURIComponent(ypeProjectId)}&days=${Math.min(90, Math.max(7, days))}`,
      {
        headers: { 'x-bridge-token': token },
        cache: 'no-store',
      },
    );
    if (!res.ok) {
      return NextResponse.json({ linked: false, events: [], error: `HTTP ${res.status}` });
    }
    const data = await res.json();
    return NextResponse.json(data);
  } catch (err: any) {
    return NextResponse.json({ linked: false, events: [], error: err?.message || '無法連線 PM Tracker' });
  }
}
