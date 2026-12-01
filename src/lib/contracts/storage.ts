import { createClient } from '@/lib/supabase/server';

// 私有 bucket：範本、上傳的簽呈、產出的草稿都放這裡（不放進公開 repo）
export const CONTRACT_BUCKET = 'contract-drafts';
export const TEMPLATE_PATHS = {
  contract: 'templates/contract_template_v2.docx', // 附件一報價單、附件二硬體、附件三軟體／功能
  hardwareAcceptance: 'templates/acceptance_hardware_template.docx', // 附件二：硬體驗收單（第一期款）
  functionAcceptance: 'templates/acceptance_function_template.docx', // 附件三：軟體／功能驗收單（第二期款）
} as const;
export const MAX_PETITION_BYTES = 30 * 1024 * 1024;
export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

let bucketReady = false;

export async function ensureBucket() {
  if (bucketReady) return;
  const supabase = createClient();
  const { data } = await supabase.storage.getBucket(CONTRACT_BUCKET);
  if (!data) {
    const { error } = await supabase.storage.createBucket(CONTRACT_BUCKET, {
      public: false,
      fileSizeLimit: MAX_PETITION_BYTES,
      allowedMimeTypes: ['application/pdf', DOCX_MIME],
    });
    if (error && !/already exists/i.test(error.message)) throw new Error(`建立儲存空間失敗：${error.message}`);
  }
  bucketReady = true;
}

export async function downloadFile(path: string): Promise<Buffer> {
  const { data, error } = await createClient().storage.from(CONTRACT_BUCKET).download(path);
  if (error || !data) throw new Error(`讀取檔案失敗（${path}）：${error?.message || '找不到檔案'}`);
  return Buffer.from(await data.arrayBuffer());
}

export async function uploadFile(path: string, body: Buffer, contentType: string) {
  const { error } = await createClient().storage.from(CONTRACT_BUCKET).upload(path, body, { contentType, upsert: true });
  if (error) throw new Error(`儲存檔案失敗（${path}）：${error.message}`);
}

/** 產生下載連結。中文檔名由前端下載時指定（Supabase 的 download 參數會把中文檔名重複編碼） */
export async function signedDownloadUrl(path: string, expiresIn = 60 * 60) {
  const { data, error } = await createClient().storage.from(CONTRACT_BUCKET).createSignedUrl(path, expiresIn);
  if (error || !data) throw new Error(`產生下載連結失敗：${error?.message}`);
  return data.signedUrl;
}

/** 只接受本功能自己產生的上傳路徑，避免讀到 bucket 裡的其他檔案 */
export function isPetitionPath(path: unknown): path is string {
  return typeof path === 'string' && /^uploads\/[0-9a-f-]{36}\.pdf$/.test(path);
}
