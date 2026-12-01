import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { createClient } from '@/lib/supabase/server';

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

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const email = String(body.email || '').trim().toLowerCase();
    if (!email) {
      return NextResponse.json({ message: '請先登入帳號' }, { status: 401 });
    }

    const secret = process.env.SSO_SHARED_SECRET;
    if (!secret) {
      return NextResponse.json({ message: '尚未設定 SSO_SHARED_SECRET' }, { status: 500 });
    }

    let resolvedName = email;
    let resolvedRole: 'ADMIN' | 'PM' | null = null;

    if (email === 'admin@emmt.com.tw') {
      resolvedName = 'admin';
      resolvedRole = 'ADMIN';
    } else {
      const supabase = createClient();
      const { data: dbUser } = await supabase
        .from('users')
        .select('email, display_name, role, department')
        .ilike('email', email)
        .maybeSingle();

      if (!dbUser) {
        return NextResponse.json({ message: '查無此帳號權限' }, { status: 403 });
      }

      const rawRole = String(dbUser.role || '').toLowerCase();
      const dept = String(dbUser.department || '').toUpperCase();

      if (rawRole === 'admin' || rawRole === 'super_admin') {
        resolvedRole =
          email === 'jamesyang@emmt.com.tw' || email === 'admin@emmt.com.tw' || dept !== 'PM'
            ? 'ADMIN'
            : 'PM';
      } else if (rawRole === 'management' || (rawRole === 'editor' && dept === 'PM')) {
        resolvedRole = 'PM';
      }

      resolvedName = dbUser.display_name || email;
    }

    if (!resolvedRole) {
      return NextResponse.json(
        { message: '僅管理者與億威 PM 可進入 EMMT PM Tracker' },
        { status: 403 },
      );
    }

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
    return NextResponse.json({ message: err?.message || 'SSO 簽發失敗' }, { status: 500 });
  }
}
