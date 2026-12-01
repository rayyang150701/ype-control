
export interface PageImage {
  jpeg: Buffer;
  width: number; // px
  height: number; // px
}

const SCALE = 2; // 72dpi × 2 ≈ 144dpi，報價單文字清楚、檔案不會太大

/** 把簽呈 PDF 指定頁（1 起算）轉成 JPEG，放進合約附件一。失敗的頁略過 */
export async function renderPdfPages(pdf: Buffer, pages: number[]): Promise<PageImage[]> {
  if (!pages.length) return [];
  // 兩個套件在 next.config.js 設為 serverComponentsExternalPackages，執行時才載入
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { createCanvas } = await import('@napi-rs/canvas');

  const task = pdfjs.getDocument({ data: new Uint8Array(pdf) });
  const doc = await task.promise;
  const out: PageImage[] = [];
  try {
    for (const n of pages) {
      if (n < 1 || n > doc.numPages) continue;
      try {
        const page = await doc.getPage(n);
        const viewport = page.getViewport({ scale: SCALE });
        const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx as unknown as CanvasRenderingContext2D, canvas: canvas as unknown as HTMLCanvasElement, viewport }).promise;
        out.push({ jpeg: canvas.toBuffer('image/jpeg', 85), width: canvas.width, height: canvas.height });
      } catch (err: any) {
        console.error('[contracts] 報價單頁面轉圖失敗', n, err?.message);
      }
    }
  } finally {
    await task.destroy();
  }
  return out;
}
