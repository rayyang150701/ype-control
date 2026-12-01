import { randomUUID } from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { extractContract } from '@/lib/contracts/extract';
import { renderDocx } from '@/lib/contracts/render';
import { renderPdfPages } from '@/lib/contracts/quote';
import { DOCX_MIME, TEMPLATE_PATHS, downloadFile, isPetitionPath, signedDownloadUrl, uploadFile } from '@/lib/contracts/storage';
import { missingFields, money, paymentSummary, rocDate, templateData } from '@/lib/contracts/types';
import { taipeiToday } from '@/lib/ai-todo';
import { authorizeContracts } from '@/lib/module-access-server';

export const maxDuration = 300;
export const dynamic = 'force-dynamic';

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\s]+/g, '').slice(0, 60) || '專案';

// 一次完成：讀簽呈 → AI 整理 → 依範本產出 Word 草稿。細節由 PM 在 Word 裡確認修改。
export async function POST(request: NextRequest) {
  const access = await authorizeContracts();
  if (!access.ok) return NextResponse.json({ error: access.message }, { status: access.status });
  const body = await request.json().catch(() => null);
  if (!isPetitionPath(body?.path)) return NextResponse.json({ error: '請先上傳簽呈' }, { status: 400 });
  const pmNotes = typeof body?.pmNotes === 'string' ? body.pmNotes.trim().slice(0, 4000) : '';
  const fileName = typeof body?.fileName === 'string' ? body.fileName.slice(0, 200) : '簽呈.pdf';

  try {
    const [pdf, contractTpl, hardwareTpl, functionTpl] = await Promise.all([
      downloadFile(body.path),
      downloadFile(TEMPLATE_PATHS.contract),
      downloadFile(TEMPLATE_PATHS.hardwareAcceptance),
      downloadFile(TEMPLATE_PATHS.functionAcceptance),
    ]);
    const today = taipeiToday();
    const contract = await extractContract(pdf, fileName, pmNotes, today);
    const data = templateData(contract);
    // 附件一：簽呈裡的報價單頁面轉成圖片放進合約；轉不出來就留提示文字
    const quoteImages = await renderPdfPages(pdf, contract.quotePages).catch((err) => {
      console.error('[contracts/draft] 報價單轉圖失敗', err?.message);
      return [];
    });
    if (contract.quotePages.length && !quoteImages.length) contract.quotePages = [];
    const stamp = today.replace(/-/g, '');
    const name = safeName(contract.projectName);
    const dir = `outputs/${stamp}-${randomUUID()}`;

    // Storage 路徑只能用英數字；中文檔名由前端下載時指定
    const docs = [
      { key: 'contract', label: '買賣合約書', file: `${name}-買賣合約書(草稿)-${stamp}.docx`, buf: renderDocx(contractTpl, data, quoteImages) },
      { key: 'hardware', label: '附件二 硬體驗收單', file: `${name}_附件二_硬體驗收單(草稿)-${stamp}.docx`, buf: renderDocx(hardwareTpl, data) },
      { key: 'function', label: '附件三 軟體／功能驗收單', file: `${name}_附件三_軟體功能驗收單(草稿)-${stamp}.docx`, buf: renderDocx(functionTpl, data) },
    ];
    const files = await Promise.all(
      docs.map(async (d) => {
        await uploadFile(`${dir}/${d.key}.docx`, d.buf, DOCX_MIME);
        return { label: d.label, fileName: d.file, url: await signedDownloadUrl(`${dir}/${d.key}.docx`) };
      }),
    );

    return NextResponse.json({
      files,
      summary: {
        projectName: contract.projectName || '（未填）',
        amount: contract.amount ? `${money(contract.amount)}(${contract.taxType})` : '（未填）',
        deliveryDate: contract.deliveryDate ? rocDate(contract.deliveryDate).text : '（未填）',
        signDate: rocDate(contract.signDate).text,
        payments: paymentSummary(contract),
        hardwareItems: contract.items.filter((i) => i.kind === '硬體').length,
        quotePages: quoteImages.length,
        functionChecks: contract.functionChecks.length,
        fieldTests: contract.fieldTests.length,
        extraClauses: contract.extraClauses.length,
      },
      warnings: [
        // AI 已提到同一個欄位就不重複列
        ...missingFields(contract)
          .filter((m) => !contract.warnings.some((w) => w.includes(m.keyword)))
          .map((m) => `草稿中${m.text}，請在 Word 補上`),
        ...contract.warnings,
      ],
    });
  } catch (err: any) {
    console.error('[contracts/draft]', err?.message);
    const message =
      err?.name === 'TimeoutError'
        ? 'AI 讀取簽呈逾時，請再試一次'
        : err?.message === 'fetch failed'
        ? '連線 AI 或儲存服務失敗（網路暫時中斷），請再試一次'
        : err?.message || '產生草稿失敗';
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
