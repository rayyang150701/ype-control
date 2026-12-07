import crypto from 'node:crypto';

function base64url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf.toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function getBridgeSecret(): string | null {
  return process.env.SSO_SHARED_SECRET || null;
}

export function signBridgeToken(payload: Record<string, unknown> = {}, ttlSec = 60): string {
  const secret = getBridgeSecret();
  if (!secret) throw new Error('尚未設定 SSO_SHARED_SECRET');
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'BRIDGE' }));
  const now = Math.floor(Date.now() / 1000);
  const body = base64url(JSON.stringify({ ...payload, iss: 'ype-control', iat: now, exp: now + ttlSec }));
  const sig = base64url(crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest());
  return `${header}.${body}.${sig}`;
}

export function verifyBridgeToken(token: string | null | undefined): Record<string, any> | null {
  try {
    const secret = getBridgeSecret();
    if (!secret || !token) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;
    const expected = base64url(crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest());
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const decoded = JSON.parse(Buffer.from(body.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    if (!decoded.exp || decoded.exp < Math.floor(Date.now() / 1000)) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function getTrackerBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_PM_TRACKER_URL || 'https://emmt-pm-tracker.vercel.app').replace(/\/$/, '');
}
