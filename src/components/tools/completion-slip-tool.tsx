'use client';

import { useEffect, useState } from 'react';
import { Download, RotateCcw, Building2, CheckSquare } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { useAdmin } from '@/components/admin-context';
import {
  buildCompletionFileName,
  buildCompletionSlipDocx,
  downloadDocxBytes,
  formatAdChineseDate,
  type CompletionSlipInput,
} from '@/lib/tools/docx-generators';

const VENDOR_STORAGE_KEY = 'ype_tools_completion_vendor_v1';

interface VendorProfile {
  headerTitle: string;
  contractorName: string;
  siteManager: string;
  address: string;
  phone: string;
  taxId: string;
}

const EMPTY_VENDOR: VendorProfile = {
  headerTitle: '',
  contractorName: '',
  siteManager: '',
  address: '',
  phone: '',
  taxId: '',
};

function todayIso(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function CompletionSlipTool() {
  const { permissions, isLoaded } = useAdmin();
  const { toast } = useToast();

  const [clientName, setClientName] = useState('');
  const [constructionDate, setConstructionDate] = useState(todayIso);
  const [completionDate, setCompletionDate] = useState(todayIso);
  const [workContent, setWorkContent] = useState('');
  const [vendor, setVendor] = useState<VendorProfile>(EMPTY_VENDOR);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(VENDOR_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<VendorProfile>;
        setVendor({ ...EMPTY_VENDOR, ...parsed });
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const updateVendor = (field: keyof VendorProfile, value: string) => {
    setVendor((prev) => {
      const next = { ...prev, [field]: value };
      try {
        localStorage.setItem(VENDOR_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  };

  if (!isLoaded) return null;
  if (!permissions.commonTools.canView) {
    return <div className="p-10 text-center text-slate-500">「完工單工具」目前僅開放內部團隊帳號使用。</div>;
  }

  const formInput: CompletionSlipInput = {
    headerTitle: vendor.headerTitle,
    clientName,
    constructionDate,
    completionDate,
    workContent,
    contractorName: vendor.contractorName,
    siteManager: vendor.siteManager,
    address: vendor.address,
    phone: vendor.phone,
    taxId: vendor.taxId,
  };

  const handleDownload = () => {
    if (!clientName.trim()) {
      toast({ title: '請填寫客戶名稱', variant: 'destructive' });
      return;
    }
    if (!constructionDate || !completionDate) {
      toast({ title: '請選擇施工日期與完工日期', variant: 'destructive' });
      return;
    }
    if (!workContent.trim()) {
      toast({ title: '請填寫施工內容', variant: 'destructive' });
      return;
    }

    try {
      const bytes = buildCompletionSlipDocx(formInput);
      const fileName = buildCompletionFileName(formInput);
      downloadDocxBytes(bytes, fileName);
      toast({ title: '已產出完工單', description: `已開始下載 ${fileName}` });
    } catch (err: any) {
      toast({ title: '產出失敗', description: err?.message || '請檢查欄位內容後重試', variant: 'destructive' });
    }
  };

  const handleResetProjectFields = () => {
    setClientName('');
    setConstructionDate(todayIso());
    setCompletionDate(todayIso());
    setWorkContent('');
  };

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
      {/* 左側：表單輸入 */}
      <div className="space-y-5 lg:col-span-5">
        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
              <CheckSquare className="h-4 w-4 text-blue-600" />
              <span>完工單必要欄位</span>
            </h2>
            <Button variant="ghost" size="sm" onClick={handleResetProjectFields} className="h-8 text-xs text-slate-500">
              <RotateCcw className="mr-1 h-3.5 w-3.5" />
              清空本案欄位
            </Button>
          </div>

          <div className="space-y-3">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                客戶名稱 <span className="text-red-500">*</span>
              </label>
              <Input
                value={clientName}
                onChange={(e) => setClientName(e.target.value)}
                placeholder="例如：○○企業股份有限公司"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  施工日期 <span className="text-red-500">*</span>
                </label>
                <Input type="date" value={constructionDate} onChange={(e) => setConstructionDate(e.target.value)} />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  完工日期 <span className="text-red-500">*</span>
                </label>
                <Input type="date" value={completionDate} onChange={(e) => setCompletionDate(e.target.value)} />
              </div>
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                施工內容 <span className="text-red-500">*</span>
              </label>
              <Textarea
                rows={4}
                value={workContent}
                onChange={(e) => setWorkContent(e.target.value)}
                placeholder="例如：○○廠感測監測系統安裝與測試完工 (100%)"
              />
            </div>
          </div>
        </section>

        <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div>
            <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
              <Building2 className="h-4 w-4 text-slate-600" />
              <span>承包商資訊（自動記住於本機）</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              填寫一次後會自動儲存在您的瀏覽器，下次開啟免重複輸入。
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">表頭抬頭（選填）</label>
              <Input
                value={vendor.headerTitle}
                onChange={(e) => updateVendor('headerTitle', e.target.value)}
                placeholder="例如：公司簡稱"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">工地負責人</label>
              <Input
                value={vendor.siteManager}
                onChange={(e) => updateVendor('siteManager', e.target.value)}
                placeholder="請輸入負責人姓名"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-semibold text-slate-700">承包商名稱</label>
              <Input
                value={vendor.contractorName}
                onChange={(e) => updateVendor('contractorName', e.target.value)}
                placeholder="請輸入承包商全銜"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-semibold text-slate-700">地址</label>
              <Input
                value={vendor.address}
                onChange={(e) => updateVendor('address', e.target.value)}
                placeholder="請輸入公司地址"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">電話</label>
              <Input
                value={vendor.phone}
                onChange={(e) => updateVendor('phone', e.target.value)}
                placeholder="例如：04-0000-0000"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">統一編號</label>
              <Input
                value={vendor.taxId}
                onChange={(e) => updateVendor('taxId', e.target.value)}
                placeholder="8 碼統編"
              />
            </div>
          </div>
        </section>

        <Button onClick={handleDownload} className="w-full gap-2 py-5 text-base font-semibold">
          <Download className="h-5 w-5" />
          <span>產生並下載完工單 (.docx)</span>
        </Button>
      </div>

      {/* 右側：即時擬真預覽 */}
      <div className="lg:col-span-7">
        <div className="rounded-xl border border-slate-200 bg-slate-100/80 p-4 sm:p-6">
          <div className="mb-3 flex items-center justify-between text-xs text-slate-500">
            <span className="font-semibold text-slate-700">即時版面預覽（實際下載為標準 A4 Word 檔）</span>
            <span className="truncate font-mono text-[11px]">{buildCompletionFileName(formInput)}</span>
          </div>

          <div
            className="mx-auto max-w-[680px] rounded-md border border-slate-300 bg-white p-8 shadow-md sm:p-12"
            style={{ fontFamily: '"DFKai-SB", "BiauKai", "PMingLiU", serif' }}
          >
            {vendor.headerTitle.trim() && (
              <div className="text-center text-2xl font-bold tracking-[0.45em] text-slate-900">
                {vendor.headerTitle.trim()}
              </div>
            )}
            <div className="mt-1 mb-6 text-center text-3xl font-bold tracking-[0.55em] text-slate-900">完工單</div>

            <table className="w-full border-collapse border border-slate-800 text-base text-slate-900">
              <tbody>
                <tr>
                  <td className="w-32 border border-slate-800 bg-slate-50 px-3 py-3 text-center font-bold">客戶名稱</td>
                  <td className="border border-slate-800 px-4 py-3">{clientName || <span className="text-slate-300">（請輸入客戶名稱）</span>}</td>
                </tr>
                <tr>
                  <td className="border border-slate-800 bg-slate-50 px-3 py-3 text-center font-bold">施工日期</td>
                  <td className="border border-slate-800 px-4 py-3">{formatAdChineseDate(constructionDate) || '—'}</td>
                </tr>
                <tr>
                  <td className="border border-slate-800 bg-slate-50 px-3 py-3 text-center font-bold">完工日期</td>
                  <td className="border border-slate-800 px-4 py-3">{formatAdChineseDate(completionDate) || '—'}</td>
                </tr>
                <tr>
                  <td className="border border-slate-800 bg-slate-50 px-3 py-3 text-center font-bold">施工內容</td>
                  <td className="h-32 border border-slate-800 px-4 py-3 align-top whitespace-pre-wrap">
                    {workContent || <span className="text-slate-300">（請輸入施工內容）</span>}
                  </td>
                </tr>
                <tr>
                  <td className="border border-slate-800 bg-slate-50 px-3 py-3 text-center font-bold">客戶簽收</td>
                  <td className="h-36 border border-slate-800 px-4 py-3 align-top text-xs text-slate-300">（簽名／蓋章欄）</td>
                </tr>
              </tbody>
            </table>

            <div className="mt-8 space-y-1.5 text-sm text-slate-800">
              {vendor.contractorName && <div>承包商：{vendor.contractorName}</div>}
              {vendor.siteManager && <div>工地負責人：{vendor.siteManager}</div>}
              {vendor.address && <div>地址：{vendor.address}</div>}
              {vendor.phone && <div>電話：{vendor.phone}</div>}
              {vendor.taxId && <div>統一編號：{vendor.taxId}</div>}
              {!vendor.contractorName && !vendor.siteManager && !vendor.address && !vendor.phone && !vendor.taxId && (
                <div className="text-xs text-slate-400">（於左側填入承包商資訊後將顯示於此，並自動記住）</div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
