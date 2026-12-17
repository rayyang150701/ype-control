/**
 * 常用工具：完工單與出貨單 Word (.docx) 產生器。
 *
 * 純前端以 PizZip 組裝標準 OOXML (.docx)，不依賴外部伺服器、無個資硬編碼。
 * A4 頁面（11906 × 16838 twips），左右邊界 1440 twips，內容可用寬度 9026 twips。
 */
import PizZip from 'pizzip';

export interface CompletionSlipInput {
  /** 表頭抬頭（例如公司簡稱），會自動加字距置中顯示 */
  headerTitle: string;
  clientName: string;
  /** YYYY-MM-DD */
  constructionDate: string;
  /** YYYY-MM-DD */
  completionDate: string;
  /** 可含換行 */
  workContent: string;
  contractorName: string;
  siteManager: string;
  address: string;
  phone: string;
  taxId: string;
}

export interface DeliveryItem {
  name: string;
  quantity: string;
  unit: string;
  note: string;
}

export interface DeliverySlipInput {
  /** 出貨方中文公司名稱 */
  senderName: string;
  /** 出貨方英文公司名稱（選填） */
  senderEnglishName: string;
  /** 出貨方地址 */
  senderAddress: string;
  /** 客戶公司名 */
  clientCompany: string;
  /** 出貨日期 YYYY-MM-DD */
  deliveryDate: string;
  /** 客戶聯絡人 */
  contactPerson: string;
  /** 聯絡電話 */
  contactPhone: string;
  /** 專案名稱 */
  projectName: string;
  /** 交貨／安裝地點 */
  location: string;
  /** 出貨明細列 */
  items: DeliveryItem[];
  /** 備註／保固條款（可多行） */
  remarks: string;
}

/** 跳脫 XML 保留字元，防止特殊符號造成 Word 檔案損毀 */
export function escapeXml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** YYYY-MM-DD → 西元YYYY年MM月DD日 */
export function formatAdChineseDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((iso || '').trim());
  if (!m) return (iso || '').trim();
  return `西元${m[1]}年${m[2]}月${m[3]}日`;
}

/** YYYY-MM-DD → YYYY/MM/DD */
export function formatSlashDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((iso || '').trim());
  if (!m) return (iso || '').trim();
  return `${m[1]}/${m[2]}/${m[3]}`;
}

/** YYYY-MM-DD → YYYYMMDD（用於下載檔名前綴） */
export function formatCompactDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((iso || '').trim());
  if (!m) return '';
  return `${m[1]}${m[2]}${m[3]}`;
}

/** 移除檔名不允許字元 */
export function sanitizeFilePart(s: string): string {
  return (s || '')
    .trim()
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .slice(0, 40);
}

export function buildCompletionFileName(input: CompletionSlipInput): string {
  const datePart = formatCompactDate(input.completionDate) || formatCompactDate(input.constructionDate);
  const label = sanitizeFilePart(input.workContent.split(/\r?\n/)[0] || input.clientName);
  const prefix = datePart ? `${datePart} ` : '';
  return `${prefix}完工單${label ? `(${label})` : ''}.docx`;
}

export function buildDeliveryFileName(input: DeliverySlipInput): string {
  const datePart = formatCompactDate(input.deliveryDate);
  const label = sanitizeFilePart(input.projectName || input.clientCompany);
  const prefix = datePart ? `${datePart} ` : '';
  return `${prefix}出貨單${label ? `-${label}` : ''}.docx`;
}

// ── OOXML 共用組裝工具 ──────────────────────────────────────

interface RunStyle {
  font?: string;
  sizeHalfPt?: number; // Word w:sz 單位為半點（12pt = 24）
  bold?: boolean;
  color?: string;
  spacingTwips?: number;
}

function buildRunProps(style: RunStyle = {}): string {
  const font = style.font ?? 'DFKai-SB';
  const sz = style.sizeHalfPt ?? 24;
  const parts = [
    `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}" w:cs="${font}"/>`,
    `<w:sz w:val="${sz}"/>`,
    `<w:szCs w:val="${sz}"/>`,
  ];
  if (style.bold) parts.push('<w:b/><w:bCs/>');
  if (style.color) parts.push(`<w:color w:val="${style.color}"/>`);
  if (style.spacingTwips) parts.push(`<w:spacing w:val="${style.spacingTwips}"/>`);
  return `<w:rPr>${parts.join('')}</w:rPr>`;
}

/** 支援多行文字的 Run（以 <w:br/> 換行） */
function xmlTextRuns(text: string, style: RunStyle = {}): string {
  const rPr = buildRunProps(style);
  const lines = String(text ?? '').split(/\r?\n/);
  return lines
    .map((line, idx) => {
      const br = idx > 0 ? '<w:br/>' : '';
      return `<w:r>${rPr}${br}<w:t xml:space="preserve">${escapeXml(line)}</w:t></w:r>`;
    })
    .join('');
}

interface ParagraphOpts {
  align?: 'left' | 'center' | 'right';
  spaceBefore?: number;
  spaceAfter?: number;
  line?: number;
  style?: RunStyle;
}

function xmlParagraph(text: string, opts: ParagraphOpts = {}): string {
  const pPr: string[] = [];
  if (opts.align) pPr.push(`<w:jc w:val="${opts.align}"/>`);
  const spAttrs: string[] = [];
  if (opts.spaceBefore !== undefined) spAttrs.push(`w:before="${opts.spaceBefore}"`);
  if (opts.spaceAfter !== undefined) spAttrs.push(`w:after="${opts.spaceAfter}"`);
  if (opts.line !== undefined) spAttrs.push(`w:line="${opts.line}" w:lineRule="auto"`);
  if (spAttrs.length) pPr.push(`<w:spacing ${spAttrs.join(' ')}/>`);
  const pPrXml = pPr.length ? `<w:pPr>${pPr.join('')}</w:pPr>` : '';
  return `<w:p>${pPrXml}${xmlTextRuns(text, opts.style)}</w:p>`;
}

function xmlTableCell(
  innerXml: string,
  opts: {
    widthTwips: number;
    vAlign?: 'top' | 'center' | 'bottom';
    shading?: string;
    padTop?: number;
    padBottom?: number;
    padLeft?: number;
    padRight?: number;
  },
): string {
  const mar = `<w:tcMar>
    <w:top w:w="${opts.padTop ?? 120}" w:type="dxa"/>
    <w:bottom w:w="${opts.padBottom ?? 120}" w:type="dxa"/>
    <w:left w:w="${opts.padLeft ?? 160}" w:type="dxa"/>
    <w:right w:w="${opts.padRight ?? 160}" w:type="dxa"/>
  </w:tcMar>`;
  const shd = opts.shading ? `<w:shd w:val="clear" w:color="auto" w:fill="${opts.shading}"/>` : '';
  const vAlign = `<w:vAlign w:val="${opts.vAlign ?? 'center'}"/>`;
  return `<w:tc><w:tcPr><w:tcW w:w="${opts.widthTwips}" w:type="dxa"/>${shd}${vAlign}${mar}</w:tcPr>${innerXml}</w:tc>`;
}

function packageDocx(documentXml: string, defaultFont: string): Uint8Array {
  const zip = new PizZip();

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`,
  );

  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
  );

  zip.file(
    'word/_rels/document.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`,
  );

  zip.file(
    'word/styles.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="${defaultFont}" w:hAnsi="${defaultFont}" w:eastAsia="${defaultFont}" w:cs="${defaultFont}"/>
        <w:sz w:val="24"/>
        <w:szCs w:val="24"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
</w:styles>`,
  );

  zip.file('word/document.xml', documentXml);
  return zip.generate({ type: 'uint8array', compression: 'DEFLATE' });
}

const SOLID_BORDERS = `<w:tblBorders>
  <w:top w:val="single" w:sz="6" w:space="0" w:color="333333"/>
  <w:bottom w:val="single" w:sz="6" w:space="0" w:color="333333"/>
  <w:left w:val="single" w:sz="6" w:space="0" w:color="333333"/>
  <w:right w:val="single" w:sz="6" w:space="0" w:color="333333"/>
  <w:insideH w:val="single" w:sz="4" w:space="0" w:color="333333"/>
  <w:insideV w:val="single" w:sz="4" w:space="0" w:color="333333"/>
</w:tblBorders>`;

const NO_BORDERS = `<w:tblBorders>
  <w:top w:val="none" w:sz="0" w:space="0" w:color="auto"/>
  <w:bottom w:val="none" w:sz="0" w:space="0" w:color="auto"/>
  <w:left w:val="none" w:sz="0" w:space="0" w:color="auto"/>
  <w:right w:val="none" w:sz="0" w:space="0" w:color="auto"/>
  <w:insideH w:val="none" w:sz="0" w:space="0" w:color="auto"/>
  <w:insideV w:val="none" w:sz="0" w:space="0" w:color="auto"/>
</w:tblBorders>`;

const A4_SECT_PR = `<w:sectPr>
  <w:pgSz w:w="11906" w:h="16838"/>
  <w:pgMar w:top="1200" w:right="1440" w:bottom="1200" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
</w:sectPr>`;

// ── 1. 完工單產生器 ──────────────────────────────────────────

export function buildCompletionSlipDocx(input: CompletionSlipInput): Uint8Array {
  const font = 'DFKai-SB';
  const labelW = 2200;
  const valueW = 6826;

  const row = (label: string, value: string, minHeightTwips: number, vAlign: 'top' | 'center' = 'center') => {
    const trPr = `<w:trPr><w:trHeight w:val="${minHeightTwips}" w:hRule="atLeast"/></w:trPr>`;
    const c1 = xmlTableCell(
      xmlParagraph(label, { align: 'center', spaceBefore: 40, spaceAfter: 40, style: { font, sizeHalfPt: 28, bold: true } }),
      { widthTwips: labelW, vAlign: 'center', shading: 'F4F6F8' },
    );
    const c2 = xmlTableCell(
      xmlParagraph(value, { align: 'left', spaceBefore: 40, spaceAfter: 40, line: 320, style: { font, sizeHalfPt: 28 } }),
      { widthTwips: valueW, vAlign },
    );
    return `<w:tr>${trPr}${c1}${c2}</w:tr>`;
  };

  const tableXml = `<w:tbl>
    <w:tblPr>
      <w:tblW w:w="${labelW + valueW}" w:type="dxa"/>
      <w:jc w:val="center"/>
      ${SOLID_BORDERS}
    </w:tblPr>
    <w:tblGrid><w:gridCol w:w="${labelW}"/><w:gridCol w:w="${valueW}"/></w:tblGrid>
    ${row('客戶名稱', input.clientName, 760)}
    ${row('施工日期', formatAdChineseDate(input.constructionDate), 760)}
    ${row('完工日期', formatAdChineseDate(input.completionDate), 760)}
    ${row('施工內容', input.workContent, 2400, 'top')}
    ${row('客戶簽收', '', 2600, 'top')}
  </w:tbl>`;

  const footerLines = [
    input.contractorName ? `承包商：${input.contractorName}` : '',
    input.siteManager ? `工地負責人：${input.siteManager}` : '',
    input.address ? `地址：${input.address}` : '',
    input.phone ? `電話：${input.phone}` : '',
    input.taxId ? `統一編號：${input.taxId}` : '',
  ].filter(Boolean);

  const footerXml = footerLines
    .map((line, i) =>
      xmlParagraph(line, {
        align: 'left',
        spaceBefore: i === 0 ? 480 : 60,
        spaceAfter: 60,
        style: { font, sizeHalfPt: 26 },
      }),
    )
    .join('');

  const body = [
    input.headerTitle.trim()
      ? xmlParagraph(input.headerTitle.trim(), {
          align: 'center',
          spaceBefore: 120,
          spaceAfter: 80,
          style: { font, sizeHalfPt: 44, bold: true, spacingTwips: 120 },
        })
      : '',
    xmlParagraph('完 工 單', {
      align: 'center',
      spaceBefore: 40,
      spaceAfter: 320,
      style: { font, sizeHalfPt: 48, bold: true, spacingTwips: 160 },
    }),
    tableXml,
    footerXml,
    A4_SECT_PR,
  ].join('');

  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${body}</w:body>
</w:document>`;

  return packageDocx(docXml, font);
}

// ── 2. 出貨單產生器 ──────────────────────────────────────────

export function buildDeliverySlipDocx(input: DeliverySlipInput): Uint8Array {
  const font = 'Microsoft JhengHei';
  const totalW = 9026;

  // 基本資訊區（兩欄無框線表格，讓公司名與出貨日期整齊對齊）
  const infoLeftW = 5826;
  const infoRightW = 3200;
  const infoRow = (leftText: string, rightText = '') => `<w:tr>
    ${xmlTableCell(
      xmlParagraph(leftText, { spaceBefore: 30, spaceAfter: 30, style: { font, sizeHalfPt: 22 } }),
      { widthTwips: infoLeftW, padTop: 40, padBottom: 40, padLeft: 40, padRight: 40 },
    )}
    ${xmlTableCell(
      xmlParagraph(rightText, { align: 'right', spaceBefore: 30, spaceAfter: 30, style: { font, sizeHalfPt: 22 } }),
      { widthTwips: infoRightW, padTop: 40, padBottom: 40, padLeft: 40, padRight: 40 },
    )}
  </w:tr>`;

  const infoTableXml = `<w:tbl>
    <w:tblPr>
      <w:tblW w:w="${totalW}" w:type="dxa"/>
      <w:jc w:val="center"/>
      ${NO_BORDERS}
    </w:tblPr>
    <w:tblGrid><w:gridCol w:w="${infoLeftW}"/><w:gridCol w:w="${infoRightW}"/></w:tblGrid>
    ${infoRow(`公司名：${input.clientCompany}`, `出貨日期：${formatSlashDate(input.deliveryDate)}`)}
    ${infoRow(`聯絡人：${input.contactPerson}`)}
    ${infoRow(`電話　：${input.contactPhone}`)}
    ${infoRow(`專案　：${input.projectName}`)}
    ${infoRow(`地點　：${input.location}`)}
  </w:tbl>`;

  // 品項明細表（5 欄：項目 / 名稱 / 數量 / 單位 / 備註）
  const cols = [720, 3500, 900, 900, 3006]; // sum = 9026
  const headers = ['項目', '名稱', '數量', '單位', '備註'];
  const headerRowXml = `<w:tr>
    <w:trPr><w:tblHeader/><w:trHeight w:val="460" w:hRule="atLeast"/></w:trPr>
    ${headers
      .map((h, i) =>
        xmlTableCell(
          xmlParagraph(h, { align: 'center', spaceBefore: 40, spaceAfter: 40, style: { font, sizeHalfPt: 21, bold: true } }),
          { widthTwips: cols[i], shading: 'E9EEF5', padTop: 80, padBottom: 80, padLeft: 100, padRight: 100 },
        ),
      )
      .join('')}
  </w:tr>`;

  const validItems = input.items.length > 0 ? input.items : [{ name: '', quantity: '', unit: '', note: '' }];
  const itemRowsXml = validItems
    .map((item, idx) => {
      const vals = [String(idx + 1), item.name, item.quantity, item.unit, item.note];
      const aligns: ('center' | 'left')[] = ['center', 'left', 'center', 'center', 'left'];
      return `<w:tr>
        <w:trPr><w:trHeight w:val="460" w:hRule="atLeast"/></w:trPr>
        ${vals
          .map((v, i) =>
            xmlTableCell(
              xmlParagraph(v, { align: aligns[i], spaceBefore: 40, spaceAfter: 40, line: 280, style: { font, sizeHalfPt: 20 } }),
              { widthTwips: cols[i], padTop: 80, padBottom: 80, padLeft: 100, padRight: 100 },
            ),
          )
          .join('')}
      </w:tr>`;
    })
    .join('');

  const itemsTableXml = `<w:tbl>
    <w:tblPr>
      <w:tblW w:w="${totalW}" w:type="dxa"/>
      <w:jc w:val="center"/>
      ${SOLID_BORDERS}
    </w:tblPr>
    <w:tblGrid>${cols.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>
    ${headerRowXml}
    ${itemRowsXml}
  </w:tbl>`;

  // 底部簽核區（兩欄無框線表格）
  const sigHalf = 4513;
  const sigTableXml = `<w:tbl>
    <w:tblPr>
      <w:tblW w:w="${totalW}" w:type="dxa"/>
      <w:jc w:val="center"/>
      ${NO_BORDERS}
    </w:tblPr>
    <w:tblGrid><w:gridCol w:w="${sigHalf}"/><w:gridCol w:w="${sigHalf}"/></w:tblGrid>
    <w:tr>
      <w:trPr><w:trHeight w:val="1600" w:hRule="atLeast"/></w:trPr>
      ${xmlTableCell(
        xmlParagraph(input.senderName || '出貨方確認', { align: 'left', spaceBefore: 120, spaceAfter: 40, style: { font, sizeHalfPt: 22, bold: true } }) +
          xmlParagraph('簽章：______________________', { align: 'left', spaceBefore: 720, spaceAfter: 40, style: { font, sizeHalfPt: 20, color: '555555' } }),
        { widthTwips: sigHalf, vAlign: 'top', padLeft: 40, padRight: 120 },
      )}
      ${xmlTableCell(
        xmlParagraph('客戶確認', { align: 'left', spaceBefore: 120, spaceAfter: 40, style: { font, sizeHalfPt: 22, bold: true } }) +
          xmlParagraph('簽收：______________________', { align: 'left', spaceBefore: 720, spaceAfter: 40, style: { font, sizeHalfPt: 20, color: '555555' } }),
        { widthTwips: sigHalf, vAlign: 'top', padLeft: 120, padRight: 40 },
      )}
    </w:tr>
  </w:tbl>`;

  const body = [
    input.senderName.trim()
      ? xmlParagraph(input.senderName.trim(), {
          align: 'center',
          spaceBefore: 0,
          spaceAfter: 40,
          style: { font, sizeHalfPt: 34, bold: true, color: '1E3A5F' },
        })
      : '',
    input.senderEnglishName.trim()
      ? xmlParagraph(input.senderEnglishName.trim(), {
          align: 'center',
          spaceBefore: 0,
          spaceAfter: 40,
          style: { font, sizeHalfPt: 20, color: '475569' },
        })
      : '',
    input.senderAddress.trim()
      ? xmlParagraph(input.senderAddress.trim(), {
          align: 'center',
          spaceBefore: 0,
          spaceAfter: 160,
          style: { font, sizeHalfPt: 18, color: '64748B' },
        })
      : '',
    xmlParagraph('出 貨 單', {
      align: 'center',
      spaceBefore: 80,
      spaceAfter: 200,
      style: { font, sizeHalfPt: 40, bold: true, spacingTwips: 120 },
    }),
    infoTableXml,
    xmlParagraph('', { spaceBefore: 80, spaceAfter: 80 }),
    itemsTableXml,
    input.remarks.trim()
      ? xmlParagraph('備註', { spaceBefore: 240, spaceAfter: 60, style: { font, sizeHalfPt: 21, bold: true } }) +
        xmlParagraph(input.remarks.trim(), { spaceBefore: 0, spaceAfter: 240, line: 300, style: { font, sizeHalfPt: 19, color: '334155' } })
      : xmlParagraph('', { spaceBefore: 160, spaceAfter: 160 }),
    sigTableXml,
    A4_SECT_PR,
  ].join('');

  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${body}</w:body>
</w:document>`;

  return packageDocx(docXml, font);
}

/** 瀏覽器觸發 .docx 下載 */
export function downloadDocxBytes(bytes: Uint8Array, fileName: string) {
  const blob = new Blob([bytes as unknown as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
