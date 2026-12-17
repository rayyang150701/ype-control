'use client';

import { useState } from 'react';
import { createClient } from '@supabase/supabase-js';
import { AlertTriangle, Download, FileText, Loader2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useAdmin } from '@/components/admin-context';
import { useToast } from '@/hooks/use-toast';

const BUCKET = 'contract-drafts';
type Phase = 'idle' | 'uploading' | 'drafting';

interface DraftFile { label: string; fileName: string; url: string }
interface DraftResult {
  files: DraftFile[];
  summary: {
    projectName: string; amount: string; deliveryDate: string; signDate: string; payments: string[];
    hardwareItems: number; functionChecks: number; quotePages: number; fieldTests: number; extraClauses: number;
  };
  warnings: string[];
}

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error || `伺服器回應 ${res.status}`);
  return json;
}

// 先抓成 blob 再存檔，才能用中文檔名（跨網域連結的 download 屬性會被瀏覽器忽略）
async function saveFile(url: string, fileName: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(res.status === 400 ? '下載連結已過期，請重新產生' : `下載失敗 ${res.status}`);
  const href = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = href;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 10_000);
}

export function ContractGenerator({ embedded = false }: { embedded?: boolean } = {}) {
  const { permissions, isLoaded } = useAdmin();
  const { toast } = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [pmNotes, setPmNotes] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const [result, setResult] = useState<DraftResult | null>(null);

  if (!isLoaded) return null;
  if (!permissions.contracts.canView) {
    return <div className="p-10 text-center text-slate-500">「合約生成工具」目前僅開放管理者與指定帳號使用。</div>;
  }

  async function makeDraft() {
    if (!file) return toast({ title: '請先選擇簽呈 PDF', variant: 'destructive' });
    setResult(null);
    try {
      setPhase('uploading');
      const { path, token } = await postJson('/api/contracts/upload-url', { fileName: file.name, size: file.size });
      const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
      const { error } = await supabase.storage.from(BUCKET).uploadToSignedUrl(path, token, file, { contentType: 'application/pdf' });
      if (error) throw new Error(`上傳失敗：${error.message}`);
      setPhase('drafting');
      setResult(await postJson('/api/contracts/draft', { path, fileName: file.name, pmNotes }));
    } catch (e: any) {
      toast({ title: '產生草稿失敗', description: e.message, variant: 'destructive' });
    } finally {
      setPhase('idle');
    }
  }

  const busy = phase !== 'idle';
  const s = result?.summary;

  return (
    <div className={embedded ? 'max-w-4xl space-y-6' : 'mx-auto max-w-4xl space-y-6 p-4 sm:p-6'}>
      <div>
        <h2 className="text-xl font-bold text-slate-800">📝 合約生成工具</h2>
        <p className="mt-1 text-sm text-slate-500">
          上傳簽呈，AI 依制式合約範本產出「買賣合約書」（附件一報價單、附件二硬體驗收表、附件三軟體／功能驗收表）與兩份驗收單 Word 草稿，細節請 PM 在 Word 裡確認修改。
        </p>
      </div>

      <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div>
          <span className="mb-1 block text-xs font-semibold text-slate-600">簽呈 PDF（掃描檔也可以，30MB 內）</span>
          <label className="flex cursor-pointer items-center gap-2 rounded-lg border-2 border-dashed border-slate-300 p-4 text-sm text-slate-600 hover:border-blue-400">
            <Upload className="h-4 w-4 shrink-0" />
            <span className="truncate">{file ? file.name : '點此選擇檔案'}</span>
            <input type="file" accept="application/pdf" className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
          </label>
        </div>
        <div>
          <span className="mb-1 block text-xs font-semibold text-slate-600">PM 的想法與建議（選填，與簽呈衝突時以此為準；需要額外條款也寫在這裡）</span>
          <Textarea
            rows={4}
            value={pmNotes}
            onChange={(e) => setPmNotes(e.target.value)}
            placeholder="預設分兩期：硬體驗收 80%、上線功能驗收 20%。例：交期 116/3/31；第二期驗收辨識率需達 95%；教育訓練 2 次各 3 小時；加一條「驗收前乙方需提供操作手冊」"
          />
        </div>
        <Button onClick={makeDraft} disabled={busy || !file}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FileText className="mr-2 h-4 w-4" />}
          {phase === 'uploading' ? '上傳中…' : phase === 'drafting' ? 'AI 讀簽呈、產生草稿中（約 30–90 秒）…' : '產生 Word 草稿'}
        </Button>
      </section>

      {result && s && (
        <section className="space-y-4 rounded-xl border border-blue-200 bg-blue-50/40 p-5 shadow-sm">
          <div className="grid gap-3 sm:grid-cols-3">
            {result.files.map((f) => (
              <button key={f.label} type="button"
                onClick={() => saveFile(f.url, f.fileName).catch((e) => toast({ title: e.message, variant: 'destructive' }))}
                className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-3 text-left text-sm font-semibold text-blue-700 hover:bg-blue-50">
                <Download className="h-4 w-4 shrink-0" /> 下載{f.label}（Word）
              </button>
            ))}
          </div>

          <div className="space-y-1 text-sm text-slate-600">
            <div>
              <span className="font-semibold text-slate-800">{s.projectName}</span>｜{s.amount}｜交期 {s.deliveryDate}｜簽約日 {s.signDate}
            </div>
            {s.payments.map((p) => <div key={p}>{p}</div>)}
            <div>
              附件一報價單 {s.quotePages ? `${s.quotePages} 頁` : '未放入'}｜附件二硬體 {s.hardwareItems} 項｜附件三功能驗收 {s.functionChecks} 項｜現場實測 {s.fieldTests} 處
              {s.extraClauses > 0 && `｜額外條款 ${s.extraClauses} 條`}
            </div>
          </div>

          {result.warnings.length > 0 && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 p-4">
              <h3 className="mb-2 flex items-center gap-2 text-sm font-bold text-amber-800">
                <AlertTriangle className="h-4 w-4" /> 請 PM 在草稿中確認
              </h3>
              <ul className="list-disc space-y-1 pl-5 text-sm text-amber-900">
                {result.warnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            </div>
          )}
          <p className="text-xs text-slate-500">下載連結 1 小時內有效。草稿請送主管／法務確認後再用印。</p>
        </section>
      )}
    </div>
  );
}
