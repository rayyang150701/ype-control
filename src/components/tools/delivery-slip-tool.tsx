'use client';

import { useEffect, useState } from 'react';
import { Building2, Download, PackageCheck, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { useAdmin } from '@/components/admin-context';
import {
  buildDeliveryFileName,
  buildDeliverySlipDocx,
  downloadDocxBytes,
  formatSlashDate,
  type DeliveryItem,
  type DeliverySlipInput,
} from '@/lib/tools/docx-generators';

const SENDER_STORAGE_KEY = 'ype_tools_delivery_sender_v1';

interface SenderProfile {
  senderName: string;
  senderEnglishName: string;
  senderAddress: string;
  defaultRemarks: string;
}

const DEFAULT_REMARKS =
  '1. 產品保固：驗收日起算保固一年。保固期內若有任何組件因設計、製造或材質不良而損毀時，本公司負更換及整修責任及相關費用（人為因素及耗材除外）。';

const EMPTY_SENDER: SenderProfile = {
  senderName: '',
  senderEnglishName: '',
  senderAddress: '',
  defaultRemarks: DEFAULT_REMARKS,
};

const EMPTY_ITEM: DeliveryItem = { name: '', quantity: '1', unit: '組', note: '' };

function todayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function DeliverySlipTool() {
  const { permissions, isLoaded } = useAdmin();
  const { toast } = useToast();

  const [clientCompany, setClientCompany] = useState('');
  const [deliveryDate, setDeliveryDate] = useState(todayIso);
  const [contactPerson, setContactPerson] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [projectName, setProjectName] = useState('');
  const [location, setLocation] = useState('');
  const [items, setItems] = useState<DeliveryItem[]>([{ ...EMPTY_ITEM }]);
  const [remarks, setRemarks] = useState(DEFAULT_REMARKS);
  const [sender, setSender] = useState<SenderProfile>(EMPTY_SENDER);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(SENDER_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<SenderProfile>;
        const merged = { ...EMPTY_SENDER, ...parsed };
        setSender(merged);
        if (parsed.defaultRemarks !== undefined) setRemarks(parsed.defaultRemarks);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const updateSender = (field: keyof SenderProfile, value: string) => {
    setSender((prev) => {
      const next = { ...prev, [field]: value };
      try {
        localStorage.setItem(SENDER_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  if (!isLoaded) return null;
  if (!permissions.commonTools.canView) {
    return <div className="p-10 text-center text-slate-500">「出貨單工具」目前僅開放內部團隊帳號使用。</div>;
  }

  const updateItem = (index: number, field: keyof DeliveryItem, value: string) => {
    setItems((prev) => prev.map((it, i) => (i === index ? { ...it, [field]: value } : it)));
  };

  const addItem = () => {
    setItems((prev) => [...prev, { ...EMPTY_ITEM }]);
  };

  const removeItem = (index: number) => {
    setItems((prev) => (prev.length <= 1 ? [{ ...EMPTY_ITEM }] : prev.filter((_, i) => i !== index)));
  };

  const formInput: DeliverySlipInput = {
    senderName: sender.senderName,
    senderEnglishName: sender.senderEnglishName,
    senderAddress: sender.senderAddress,
    clientCompany,
    deliveryDate,
    contactPerson,
    contactPhone,
    projectName,
    location,
    items,
    remarks,
  };

  const handleDownload = () => {
    if (!clientCompany.trim()) {
      toast({ title: '請填寫客戶公司名', variant: 'destructive' });
      return;
    }
    if (!deliveryDate) {
      toast({ title: '請選擇出貨日期', variant: 'destructive' });
      return;
    }
    const nonEmptyItems = items.filter((it) => it.name.trim());
    if (nonEmptyItems.length === 0) {
      toast({ title: '請至少填寫一筆出貨品項名稱', variant: 'destructive' });
      return;
    }

    try {
      const payload: DeliverySlipInput = { ...formInput, items: nonEmptyItems };
      const bytes = buildDeliverySlipDocx(payload);
      const fileName = buildDeliveryFileName(payload);
      downloadDocxBytes(bytes, fileName);
      toast({ title: '已產出出貨單', description: `已開始下載 ${fileName}` });
    } catch (err: any) {
      toast({ title: '產出失敗', description: err?.message || '請檢查欄位內容後重試', variant: 'destructive' });
    }
  };

  const handleReset = () => {
    setClientCompany('');
    setDeliveryDate(todayIso());
    setContactPerson('');
    setContactPhone('');
    setProjectName('');
    setLocation('');
    setItems([{ ...EMPTY_ITEM }]);
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* 左側：表單輸入 */}
      <div className="space-y-5 lg:col-span-6">
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
              <PackageCheck className="h-4 w-4 text-blue-600" />
              <span>出貨單基本資訊</span>
            </h2>
            <Button variant="ghost" size="sm" onClick={handleReset} className="h-8 text-xs text-slate-500">
              <RotateCcw className="mr-1 h-3.5 w-3.5" />
              清空本單資料
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                公司名（客戶） <span className="text-red-500">*</span>
              </label>
              <Input
                value={clientCompany}
                onChange={(e) => setClientCompany(e.target.value)}
                placeholder="例如：○○企業股份有限公司"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                出貨日期 <span className="text-red-500">*</span>
              </label>
              <Input type="date" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">聯絡人</label>
              <Input
                value={contactPerson}
                onChange={(e) => setContactPerson(e.target.value)}
                placeholder="例如：部門＋姓名"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">電話</label>
              <Input
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                placeholder="例如：07-0000000 分機 123"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">專案</label>
              <Input
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                placeholder="例如：○○系統建置案"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">地點</label>
              <Input
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                placeholder="例如：○○廠"
              />
            </div>
          </div>
        </section>

        {/* 出貨品項明細 */}
        <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900">
              出貨品項明細 <span className="text-red-500">*</span>
            </h2>
            <Button type="button" variant="outline" size="sm" onClick={addItem} className="h-8 gap-1 text-xs">
              <Plus className="h-3.5 w-3.5" />
              新增品項
            </Button>
          </div>

          <div className="space-y-2.5">
            {items.map((item, idx) => (
              <div key={idx} className="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-600">項目 #{idx + 1}</span>
                  <button
                    type="button"
                    onClick={() => removeItem(idx)}
                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-slate-400 hover:bg-red-50 hover:text-red-600"
                    title="刪除此列"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    刪除
                  </button>
                </div>
                <div className="grid grid-cols-12 gap-2">
                  <div className="col-span-12 sm:col-span-6">
                    <Input
                      value={item.name}
                      onChange={(e) => updateItem(idx, 'name', e.target.value)}
                      placeholder="品項名稱"
                      className="h-8 bg-white text-sm"
                    />
                  </div>
                  <div className="col-span-6 sm:col-span-3">
                    <Input
                      value={item.quantity}
                      onChange={(e) => updateItem(idx, 'quantity', e.target.value)}
                      placeholder="數量"
                      className="h-8 bg-white text-sm"
                    />
                  </div>
                  <div className="col-span-6 sm:col-span-3">
                    <Input
                      value={item.unit}
                      onChange={(e) => updateItem(idx, 'unit', e.target.value)}
                      placeholder="單位（套/組/台）"
                      className="h-8 bg-white text-sm"
                    />
                  </div>
                  <div className="col-span-12">
                    <Input
                      value={item.note}
                      onChange={(e) => updateItem(idx, 'note', e.target.value)}
                      placeholder="備註／型號規格（選填）"
                      className="h-8 bg-white text-sm"
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* 備註與出貨方資訊 */}
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div>
            <label className="mb-1 block text-xs font-semibold text-slate-700">備註／保固條款</label>
            <Textarea
              rows={3}
              value={remarks}
              onChange={(e) => {
                setRemarks(e.target.value);
                updateSender('defaultRemarks', e.target.value);
              }}
              placeholder="輸入保固或其他出貨備註條款"
            />
          </div>

          <div className="border-t border-slate-100 pt-3">
            <h3 className="mb-1 flex items-center gap-1.5 text-sm font-bold text-slate-800">
              <Building2 className="h-4 w-4 text-slate-500" />
              <span>出貨方公司抬頭（自動記住於本機）</span>
            </h3>
            <p className="mb-3 text-xs text-slate-500">填寫一次後會自動儲存在您的瀏覽器，下次開啟直接帶入。</p>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <Input
                value={sender.senderName}
                onChange={(e) => updateSender('senderName', e.target.value)}
                placeholder="出貨方中文公司名稱"
              />
              <Input
                value={sender.senderEnglishName}
                onChange={(e) => updateSender('senderEnglishName', e.target.value)}
                placeholder="英文公司名稱（選填）"
              />
              <Input
                className="sm:col-span-2"
                value={sender.senderAddress}
                onChange={(e) => updateSender('senderAddress', e.target.value)}
                placeholder="出貨方公司地址"
              />
            </div>
          </div>
        </section>

        <Button onClick={handleDownload} className="w-full gap-2 py-5 text-base font-semibold">
          <Download className="h-5 w-5" />
          <span>產生並下載出貨單 (.docx)</span>
        </Button>
      </div>

      {/* 右側：即時擬真預覽 */}
      <div className="lg:col-span-6">
        <div className="rounded-xl border border-slate-200 bg-slate-100/80 p-4 sm:p-6">
          <div className="mb-3 flex items-center justify-between text-xs text-slate-500">
            <span className="font-semibold text-slate-700">即時版面預覽（實際下載為標準 A4 Word 檔）</span>
            <span className="truncate font-mono text-[11px]">{buildDeliveryFileName(formInput)}</span>
          </div>

          <div className="mx-auto max-w-[680px] rounded-md border border-slate-300 bg-white p-6 shadow-md sm:p-10">
            <div className="text-center">
              {sender.senderName && <div className="text-lg font-bold text-slate-900">{sender.senderName}</div>}
              {sender.senderEnglishName && <div className="text-xs text-slate-500">{sender.senderEnglishName}</div>}
              {sender.senderAddress && <div className="text-[11px] text-slate-400">{sender.senderAddress}</div>}
              <div className="mt-3 mb-5 text-2xl font-bold tracking-[0.4em] text-slate-900">出貨單</div>
            </div>

            <div className="mb-4 space-y-1 text-xs text-slate-800 sm:text-sm">
              <div className="flex flex-wrap justify-between gap-2">
                <span>公司名：{clientCompany || '—'}</span>
                <span>出貨日期：{formatSlashDate(deliveryDate) || '—'}</span>
              </div>
              <div>聯絡人：{contactPerson || '—'}</div>
              <div>電話　：{contactPhone || '—'}</div>
              <div>專案　：{projectName || '—'}</div>
              <div>地點　：{location || '—'}</div>
            </div>

            <table className="w-full border-collapse border border-slate-700 text-xs text-slate-800 sm:text-sm">
              <thead>
                <tr className="bg-slate-100 text-center font-bold">
                  <th className="w-12 border border-slate-700 px-2 py-1.5">項目</th>
                  <th className="border border-slate-700 px-2 py-1.5">名稱</th>
                  <th className="w-14 border border-slate-700 px-2 py-1.5">數量</th>
                  <th className="w-14 border border-slate-700 px-2 py-1.5">單位</th>
                  <th className="w-36 border border-slate-700 px-2 py-1.5">備註</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it, idx) => (
                  <tr key={idx}>
                    <td className="border border-slate-700 px-2 py-1.5 text-center">{idx + 1}</td>
                    <td className="border border-slate-700 px-2 py-1.5">{it.name || <span className="text-slate-300">（品項名稱）</span>}</td>
                    <td className="border border-slate-700 px-2 py-1.5 text-center">{it.quantity}</td>
                    <td className="border border-slate-700 px-2 py-1.5 text-center">{it.unit}</td>
                    <td className="border border-slate-700 px-2 py-1.5">{it.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {remarks.trim() && (
              <div className="mt-5 text-xs text-slate-700">
                <div className="font-bold text-slate-900">備註</div>
                <div className="mt-1 whitespace-pre-wrap leading-relaxed">{remarks}</div>
              </div>
            )}

            <div className="mt-8 grid grid-cols-2 gap-6 border-t border-slate-100 pt-4 text-xs font-semibold text-slate-800 sm:text-sm">
              <div>
                <div>{sender.senderName || '出貨方確認'}</div>
                <div className="mt-10 border-b border-slate-400 pb-1 text-xs font-normal text-slate-400">簽章</div>
              </div>
              <div>
                <div>客戶確認</div>
                <div className="mt-10 border-b border-slate-400 pb-1 text-xs font-normal text-slate-400">簽收</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
