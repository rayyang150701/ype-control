import { describe, expect, it } from 'vitest';
import PizZip from 'pizzip';
import {
  buildCompletionFileName,
  buildCompletionSlipDocx,
  buildDeliveryFileName,
  buildDeliverySlipDocx,
  escapeXml,
  formatAdChineseDate,
  formatSlashDate,
} from './docx-generators';

describe('常用工具 Word 產生器', () => {
  it('日期格式化與 XML 跳脫正確', () => {
    expect(formatAdChineseDate('2026-11-18')).toBe('西元2026年11月18日');
    expect(formatSlashDate('2026-11-19')).toBe('2026/11/19');
    expect(escapeXml('A & B <C> "D"')).toBe('A &amp; B &lt;C&gt; &quot;D&quot;');
  });

  it('完工單可產出結構完整的 .docx 並保留全部欄位與換行', () => {
    const bytes = buildCompletionSlipDocx({
      headerTitle: '範例科技',
      clientName: '甲客戶股份有限公司',
      constructionDate: '2026-09-03',
      completionDate: '2026-11-18',
      workContent: '感測系統安裝 & 測試完工\n驗收比例 100%',
      contractorName: '範例科技股份有限公司',
      siteManager: '王小明',
      address: '台中市示範路 100 號',
      phone: '04-0000-0000',
      taxId: '12345678',
    });

    const zip = new PizZip(bytes);
    expect(zip.file('[Content_Types].xml')).not.toBeNull();
    expect(zip.file('word/styles.xml')).not.toBeNull();
    const xml = zip.file('word/document.xml')!.asText();
    expect(xml).toContain('完 工 單');
    expect(xml).toContain('甲客戶股份有限公司');
    expect(xml).toContain('西元2026年09月03日');
    expect(xml).toContain('西元2026年11月18日');
    expect(xml).toContain('感測系統安裝 &amp; 測試完工');
    expect(xml).toContain('<w:br/>');
    expect(xml).toContain('統一編號：12345678');

    expect(
      buildCompletionFileName({
        headerTitle: '範例科技',
        clientName: '甲客戶',
        constructionDate: '2026-09-03',
        completionDate: '2026-11-18',
        workContent: '示範專案/第一期',
        contractorName: '',
        siteManager: '',
        address: '',
        phone: '',
        taxId: '',
      }),
    ).toBe('20261118 完工單(示範專案_第一期).docx');
  });

  it('出貨單可產出含多筆明細表與備註的 .docx', () => {
    const bytes = buildDeliverySlipDocx({
      senderName: '範例科技股份有限公司',
      senderEnglishName: 'Sample Tech Corp.',
      senderAddress: '台中市示範路 100 號',
      clientCompany: '甲客戶股份有限公司',
      deliveryDate: '2026-11-19',
      contactPerson: '陳聯絡人',
      contactPhone: '07-0000-0000 #101',
      projectName: '示範監測系統建置案',
      location: '南區廠',
      items: [
        { name: '工業攝影機組', quantity: '2', unit: '套', note: '型號: CAM-100' },
        { name: '網路交換器', quantity: '1', unit: '組', note: '支援 PoE+' },
      ],
      remarks: '1. 產品保固一年（人為因素及耗材除外）。',
    });

    const zip = new PizZip(bytes);
    const xml = zip.file('word/document.xml')!.asText();
    expect(xml).toContain('出 貨 單');
    expect(xml).toContain('出貨日期：2026/11/19');
    expect(xml).toContain('工業攝影機組');
    expect(xml).toContain('網路交換器');
    expect(xml).toContain('產品保固一年');
    expect(xml).toContain('客戶確認');

    expect(
      buildDeliveryFileName({
        senderName: '',
        senderEnglishName: '',
        senderAddress: '',
        clientCompany: '甲客戶',
        deliveryDate: '2026-11-19',
        contactPerson: '',
        contactPhone: '',
        projectName: '示範系統',
        location: '',
        items: [],
        remarks: '',
      }),
    ).toBe('20261119 出貨單-示範系統.docx');
  });
});
