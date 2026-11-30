import { JWT } from 'google-auth-library';
import { DOCX_MIME } from './storage';

/**
 * 用 Google Drive 把 .docx 轉成 PDF：上傳成 Google 文件 → 匯出 PDF → 刪除暫存檔。
 * Vercel 上無法執行 Word / LibreOffice，這是不用另外架服務的做法。
 * 注意：Google 文件的排版可能與 Word 略有差異，正式用印版建議用 Word 另存 PDF。
 */
export async function docxToPdf(docx: Buffer, name: string): Promise<Buffer> {
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const key = (process.env.GOOGLE_PRIVATE_KEY || '').replace(/\\n/g, '\n');
  // 服務帳號沒有自己的儲存空間，資料夾必須在「共用雲端硬碟」裡，且服務帳號要有內容管理員以上權限
  const folderId = process.env.CONTRACT_PDF_DRIVE_FOLDER_ID?.trim();
  if (!email || !key) throw new Error('未設定 Google 服務帳號，無法轉 PDF');
  if (!folderId) throw new Error('尚未設定 PDF 轉檔資料夾（CONTRACT_PDF_DRIVE_FOLDER_ID），請先用 Word 另存 PDF');

  const { token } = await new JWT({ email, key, scopes: ['https://www.googleapis.com/auth/drive'] }).getAccessToken();
  if (!token) throw new Error('取得 Google 存取權杖失敗');
  const auth = { Authorization: `Bearer ${token}` };

  const boundary = `contract${Date.now()}`;
  const meta = { name: `[暫存] ${name}`, mimeType: 'application/vnd.google-apps.document', parents: [folderId] };
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${boundary}\r\nContent-Type: ${DOCX_MIME}\r\n\r\n`),
    docx,
    Buffer.from(`\r\n--${boundary}--`),
  ]);
  const up = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id', {
    method: 'POST',
    headers: { ...auth, 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  if (!up.ok) {
    const detail = await up.text();
    if (/storage quota/i.test(detail)) throw new Error('PDF 轉檔資料夾不在共用雲端硬碟，服務帳號無法建立檔案，請先用 Word 另存 PDF');
    throw new Error(`Google 轉檔上傳失敗 ${up.status}`);
  }
  const { id } = await up.json();

  try {
    const exp = await fetch(`https://www.googleapis.com/drive/v3/files/${id}/export?mimeType=application/pdf`, { headers: auth });
    if (!exp.ok) throw new Error(`Google 匯出 PDF 失敗 ${exp.status}`);
    return Buffer.from(await exp.arrayBuffer());
  } finally {
    await fetch(`https://www.googleapis.com/drive/v3/files/${id}?supportsAllDrives=true`, { method: 'DELETE', headers: auth }).catch(() => {});
  }
}
