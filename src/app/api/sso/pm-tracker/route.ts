import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { authorizePmTracker } from '@/lib/module-access-server';

function base64url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function signSsoTicket(payload: Record<string, unknown>, secret: string): string {
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const now = Math.floor(Date.now() / 1000);
  const body = base64url(JSON.stringify({ ...payload, iat: now, exp: now + 90 }));
  const sig = base64url(
    crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest(),
  );
  return `${header}.${body}.${sig}`;
}

// 2026-12-01：PM Tracker 目前只開放管理者（src/lib/module-access.ts）。
// 身分改以伺服器簽發的登入 cookie 為準，不再採信前端傳來的 email。
export async function POST(_req: NextRequest) {
  try {
    const access = await authorizePmTracker();
    if (!access.ok) {
      return NextResponse.json({ message: access.message, error: access.message }, { status: access.status });
    }

    const secret = process.env.SSO_SHARED_SECRET;
    if (!secret) {
      return NextResponse.json({ message: '尚未設定 SSO_SHARED_SECRET', error: '尚未設定 SSO_SHARED_SECRET' }, { status: 500 });
    }

    const email = access.email;
    const resolvedName = email === 'admin@emmt.com.tw' ? 'admin' : access.displayName;
    const resolvedRole = 'ADMIN' as const;

    const ticket = signSsoTicket(
      { email, name: resolvedName, role: resolvedRole },
      secret,
    );
    const trackerBase = (
      process.env.NEXT_PUBLIC_PM_TRACKER_URL || 'https://emmt-pm-tracker.vercel.app'
    ).replace(/\/$/, '');

    return NextResponse.json({
      redirectUrl: `${trackerBase}/sso?ticket=${encodeURIComponent(ticket)}`,
    });
  } catch (err: any) {
    return NextResponse.json({ message: err?.message || 'SSO 簽發失敗', error: err?.message || 'SSO 簽發失敗' }, { status: 500 });
  }
}
