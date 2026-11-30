/**
 * 伺服器端登入憑證（簽章 cookie）。
 *
 * 為什麼需要：原本登入後只把使用者資料存在瀏覽器 localStorage，
 * 伺服器無法確認「發出請求的人是誰」。現在登入成功時，伺服器另外發一個
 * httpOnly cookie（瀏覽器的程式讀不到、也改不了），內容是 email＋到期時間，
 * 用伺服器密鑰做 HMAC 簽章。伺服器端的權限檢查改以這個 cookie 為準。
 *
 * 密鑰：環境變數 SESSION_SECRET；沒設定時改用 SUPABASE_SERVICE_ROLE_KEY（同樣只存在伺服器）。
 * 兩者都沒有時不發 cookie，需要驗證身分的寫入會被拒絕。
 *
 * 只能在 Server Action／Route Handler 裡呼叫（要讀寫 cookie）。本檔不是 'use server'，
 * 函式不會被當成可從瀏覽器呼叫的端點。
 */
import { createHmac, timingSafeEqual } from 'crypto';
import { cookies } from 'next/headers';

export const SESSION_COOKIE = 'ype_session';
const MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 天（每次通過驗證會自動延長）

function secret(): string | null {
  return process.env.SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || null;
}

const b64url = (buf: Buffer) => buf.toString('base64url');

function sign(payload: string, key: string): string {
  return b64url(createHmac('sha256', key).update(payload).digest());
}

export function createSessionToken(email: string, nowMs = Date.now()): string | null {
  const key = secret();
  if (!key) return null;
  const payload = b64url(Buffer.from(JSON.stringify({ e: email.trim().toLowerCase(), x: nowMs + MAX_AGE_SECONDS * 1000 })));
  return `${payload}.${sign(payload, key)}`;
}

export function verifySessionToken(token: string | undefined | null, nowMs = Date.now()): string | null {
  const key = secret();
  if (!key || !token) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = Buffer.from(sign(payload, key));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (typeof data?.e !== 'string' || typeof data?.x !== 'number' || data.x < nowMs) return null;
    return data.e;
  } catch {
    return null;
  }
}

/** 登入成功後呼叫：發 httpOnly cookie。失敗不影響登入本身。 */
export function setSessionCookie(email: string): void {
  try {
    const token = createSessionToken(email);
    if (!token) return;
    cookies().set(SESSION_COOKIE, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: MAX_AGE_SECONDS,
    });
  } catch (e) {
    console.warn('[session] 無法設定登入 cookie:', e);
  }
}

export function clearSessionCookie(): void {
  try {
    cookies().delete(SESSION_COOKIE);
  } catch {}
}

/** 目前請求的登入者 email（cookie 無效、過期或不存在時回傳 null） */
export function getSessionEmail(): string | null {
  try {
    return verifySessionToken(cookies().get(SESSION_COOKIE)?.value);
  } catch {
    return null;
  }
}
