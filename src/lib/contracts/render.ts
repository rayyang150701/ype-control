import Docxtemplater from 'docxtemplater';
import PizZip from 'pizzip';

/** 用 docxtemplater 把資料填進 .docx 範本 */
export function renderDocx(template: Buffer, data: Record<string, unknown>): Buffer {
  const zip = new PizZip(template);
  const doc = new Docxtemplater(zip, {
    paragraphLoop: true,
    linebreaks: true,
    nullGetter: () => '',
  });
  try {
    doc.render(data);
  } catch (err: any) {
    const detail = err?.properties?.errors?.map((e: any) => e?.properties?.explanation).filter(Boolean).join('；');
    throw new Error(`範本格式錯誤：${detail || err?.message}`);
  }
  return doc.getZip().generate({ type: 'nodebuffer', compression: 'DEFLATE' }) as Buffer;
}
