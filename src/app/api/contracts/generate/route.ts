import { randomUUID } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { docxToPdf } from '@/lib/contracts/pdf';
import { renderDocx } from '@/lib/contracts/render';
import { DOCX_MIME, TEMPLATE_PATHS, downloadFile, signedDownloadUrl, uploadFile } from '@/lib/contracts/storage';
import { normalizeContract, templateData, validateContract } from '@/lib/contracts/types';
import { taipeiToday } from '@/lib/ai-todo';

export const maxDuration = 120;
export const dynamic = 'force-dynamic';

interface OutputFile {
  label: string;
  format: 'docx' | 'pdf';
  fileName?: string;
  url?: string;
  error?: string;
}

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, '').slice(0, 60) || '專案';

export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const contract = normalizeContract(body?.data);
  const errors = validateContract(contract);
  if (errors.length) return NextResponse.json({ error: errors.join('；') }, { status: 400 });
  const withPdf = body?.withPdf !== false;

  try {
    const [contractTpl, acceptTpl] = await Promise.all([
      downloadFile(TEMPLATE_PATHS.contract),
      downloadFile(TEMPLATE_PATHS.acceptance),
    ]).catch((e) => {
      throw new Error(`讀不到範本，請先上傳範本（${e.message}）`);
    });
    const data = templateData(contract);
    const stamp = taipeiToday().replace(/-/g, '');
    const name = safeName(contract.projectName);
    // Storage 路徑只能用英數字；中文檔名放在下載連結的 download 參數
    const docs = [
      { key: 'contract', label: '合約草稿', file: `${name}-買賣合約書(草稿)-${stamp}`, buf: renderDocx(contractTpl, data) },
      { key: 'acceptance', label: '驗收紀錄表', file: `${name}_驗收紀錄表(草稿)-${stamp}`, buf: renderDocx(acceptTpl, data) },
    ];
    const dir = `outputs/${stamp}-${randomUUID()}`;

    const files: OutputFile[] = [];
    await Promise.all(
      docs.map(async (d) => {
        await uploadFile(`${dir}/${d.key}.docx`, d.buf, DOCX_MIME);
        files.push({ label: d.label, format: 'docx', fileName: `${d.file}.docx`, url: await signedDownloadUrl(`${dir}/${d.key}.docx`) });
        if (!withPdf) return;
        try {
          const pdf = await docxToPdf(d.buf, d.file);
          await uploadFile(`${dir}/${d.key}.pdf`, pdf, 'application/pdf');
          files.push({ label: d.label, format: 'pdf', fileName: `${d.file}.pdf`, url: await signedDownloadUrl(`${dir}/${d.key}.pdf`) });
        } catch (e: any) {
          console.error('[contracts/generate] pdf', e?.message);
          files.push({ label: d.label, format: 'pdf', error: e?.message || '轉 PDF 失敗，請用 Word 另存 PDF' });
        }
      }),
    );
    const order = (f: OutputFile) => (f.label === '合約草稿' ? 0 : 2) + (f.format === 'pdf' ? 1 : 0);
    return NextResponse.json({ files: files.sort((a, b) => order(a) - order(b)) });
  } catch (err: any) {
    console.error('[contracts/generate]', err?.message);
    return NextResponse.json({ error: err?.message || '產生文件失敗' }, { status: 500 });
  }
}
