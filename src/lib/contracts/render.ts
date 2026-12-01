import Docxtemplater from 'docxtemplater';
import PizZip from 'pizzip';
import type { PageImage } from './quote';

/** 合約範本附件一的佔位文字，換成簽呈裡的報價單圖片 */
export const QUOTE_MARKER = '[[QUOTE_PAGES]]';
const QUOTE_FALLBACK = '（請附上報價單）';

// 附件一在直式 A4 頁面，可用範圍約 17 × 25 cm；圖片預留標題空間
const MAX_W_EMU = 17 * 360000;
const MAX_H_EMU = 23 * 360000;

function imageParagraph(rId: string, id: number, img: PageImage): string {
  const ratio = Math.min(MAX_W_EMU / img.width, MAX_H_EMU / img.height);
  const cx = Math.round(img.width * ratio);
  const cy = Math.round(img.height * ratio);
  return (
    `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing>` +
    `<wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/>` +
    `<wp:docPr id="${9000 + id}" name="報價單 ${id}"/>` +
    `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">` +
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
    `<pic:nvPicPr><pic:cNvPr id="${9000 + id}" name="quote${id}.jpg"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
  );
}

/** 把含 QUOTE_MARKER 的段落換成報價單圖片（每頁一段）；沒有圖片就換成提示文字 */
function insertQuoteImages(zip: PizZip, images: PageImage[]) {
  const docPath = 'word/document.xml';
  let xml = zip.file(docPath)!.asText();
  if (!xml.includes(QUOTE_MARKER)) return;
  if (!images.length) {
    zip.file(docPath, xml.replace(QUOTE_MARKER, QUOTE_FALLBACK));
    return;
  }

  const relsPath = 'word/_rels/document.xml.rels';
  let rels = zip.file(relsPath)!.asText();
  const paragraphs = images.map((img, i) => {
    const rId = `rIdQuote${i + 1}`;
    zip.file(`word/media/quote${i + 1}.jpg`, img.jpeg);
    rels = rels.replace(
      '</Relationships>',
      `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/quote${i + 1}.jpg"/></Relationships>`,
    );
    return imageParagraph(rId, i + 1, img);
  });
  zip.file(relsPath, rels);

  const types = zip.file('[Content_Types].xml')!.asText();
  if (!/Extension="jpe?g"/i.test(types)) {
    zip.file('[Content_Types].xml', types.replace('</Types>', '<Default Extension="jpg" ContentType="image/jpeg"/></Types>'));
  }

  // 找出佔位文字所在的整個段落換掉
  const at = xml.indexOf(QUOTE_MARKER);
  const start = Math.max(xml.lastIndexOf('<w:p>', at), xml.lastIndexOf('<w:p ', at));
  const end = xml.indexOf('</w:p>', at) + '</w:p>'.length;
  xml = xml.slice(0, start) + paragraphs.join('') + xml.slice(end);
  zip.file(docPath, xml);
}

/** 用 docxtemplater 把資料填進 .docx 範本；quoteImages 有給才處理附件一 */
export function renderDocx(template: Buffer, data: Record<string, unknown>, quoteImages: PageImage[] = []): Buffer {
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
  const out = doc.getZip();
  insertQuoteImages(out, quoteImages);
  return out.generate({ type: 'nodebuffer', compression: 'DEFLATE' }) as Buffer;
}
