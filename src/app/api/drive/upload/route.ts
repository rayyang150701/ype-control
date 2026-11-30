import { NextRequest, NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// 支援 Vercel Serverless Function 執行時間最大化 (Node.js runtime)
export const maxDuration = 60;

/**
 * 向 Google Apps Script 發送 POST 請求，並正確處理 GAS 的 HTTP 302 轉址：
 * GAS 執行完 doPost(e) 後會回傳 302 Found 導向 script.googleusercontent.com/macros/echo?...
 * 在 Node.js (undici) 中若使用 redirect: 'follow'，會因保留 POST 標頭導致 googleusercontent 回傳 HTTP 404。
 * 因此必須以 redirect: 'manual' 攔截 302 Location，再改用乾淨的 GET 請求讀取最終 JSON 回應。
 */
async function postToGas(gasUrl: string, payload: Record<string, any>): Promise<Response> {
  const res = await fetch(gasUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload),
    redirect: 'manual',
  });

  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get('location');
    if (location) {
      return await fetch(location, {
        method: 'GET',
        headers: { Accept: 'application/json, text/plain, */*' },
        redirect: 'follow',
      });
    }
  }

  return res;
}

/**
 * 系統內部 Drive 代理端點：
 * 接收 Client 端上傳與刪除請求，由伺服器端直通 Google Apps Script (5TB 雲端硬碟)。
 * 好處：
 * 1. 同源請求 (/api/drive/upload)，徹底免除瀏覽器跨域 (CORS) 與企業內網防火牆攔截 script.google.com 問題。
 * 2. 避開瀏覽器隨附 Google 帳號 Cookie 或企業 SSO 導致的 302 轉址 404/403 異常。
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const gasUrl = (
      process.env.GOOGLE_APPS_SCRIPT_URL ||
      process.env.NEXT_PUBLIC_GOOGLE_APPS_SCRIPT_URL ||
      ''
    ).trim();

    if (!gasUrl) {
      return NextResponse.json(
        { success: false, message: '系統尚未設定 GOOGLE_APPS_SCRIPT_URL 或 NEXT_PUBLIC_GOOGLE_APPS_SCRIPT_URL 環境變數' },
        { status: 500 }
      );
    }

    // 處理檔案刪除
    if (body.action === 'delete') {
      const { fileId } = body;
      if (!fileId) {
        return NextResponse.json({ success: false, message: '缺少 fileId' }, { status: 400 });
      }

      const res = await postToGas(gasUrl, { action: 'delete', fileId });

      if (!res.ok) {
        return NextResponse.json(
          { success: false, message: `雲端硬碟刪除回應 HTTP ${res.status}` },
          { status: res.status }
        );
      }

      const data = await res.json();
      return NextResponse.json(data);
    }

    // 處理專屬資料夾建立 / 尋找 (一個專案或課程只對應一個資料夾)
    if (body.action === 'ensureFolder') {
      const { folderName, key, parentFolderId } = body;
      if (!folderName) {
        return NextResponse.json({ success: false, message: '缺少 folderName' }, { status: 400 });
      }

      const res = await postToGas(gasUrl, { action: 'ensureFolder', folderName, key, parentFolderId });

      if (!res.ok) {
        return NextResponse.json(
          { success: false, message: `雲端硬碟建立資料夾回應 HTTP ${res.status}` },
          { status: res.status }
        );
      }

      const data = await res.json();
      return NextResponse.json(data);
    }

    // 以 uploadId 或檔名查詢檔案是否已寫入雲端硬碟 (冪等上傳用)
    if (body.action === 'lookup') {
      if (!body.uploadId && !body.fileName) {
        return NextResponse.json({ success: false, message: '缺少 uploadId 或 fileName' }, { status: 400 });
      }
      const res = await postToGas(gasUrl, {
        action: 'lookup',
        uploadId: body.uploadId,
        fileName: body.fileName,
        folderId: body.folderId,
      });
      if (!res.ok) {
        return NextResponse.json(
          { success: false, message: `雲端硬碟查詢回應 HTTP ${res.status}` },
          { status: res.status }
        );
      }
      return NextResponse.json(await res.json());
    }

    // 處理檔案上傳
    const { fileName, mimeType, base64, folderId, uploadId } = body;
    if (!fileName || !base64) {
      return NextResponse.json(
        { success: false, message: '缺少檔案名稱或 Base64 內容' },
        { status: 400 }
      );
    }

    // 呼叫 Google Apps Script 端點
    const res = await postToGas(gasUrl, {
      fileName,
      mimeType: mimeType || 'application/octet-stream',
      base64,
      ...(folderId ? { folderId } : {}),
      ...(uploadId ? { uploadId } : {}),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error('GAS 回應非 200:', res.status, errText);
      return NextResponse.json(
        { success: false, message: `Google 雲端硬碟回應錯誤 (HTTP ${res.status})` },
        { status: res.status }
      );
    }

    const data = await res.json();
    if (!data.success || !data.file) {
      return NextResponse.json(
        { success: false, message: data.error || 'Google 雲端硬碟未正常回傳檔案物件' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      file: data.file,
    });
  } catch (err: any) {
    console.error('API /api/drive/upload 處理異常:', err);
    return NextResponse.json(
      { success: false, message: err?.message || '內部伺服器處理上傳時發生異常' },
      { status: 500 }
    );
  }
}
