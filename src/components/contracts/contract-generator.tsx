'use client';

import { useMemo, useState } from 'react';
import { createClient } from '@supabase/supabase-js';
import { AlertTriangle, Download, FileText, Loader2, Plus, Sparkles, Trash2, Upload } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useAdmin } from '@/components/admin-context';
import { useToast } from '@/hooks/use-toast';
import {
  emptyContract,
  money,
  paymentAmounts,
  validateContract,
  type AcceptItem,
  type ContractData,
  type FieldTest,
} from '@/lib/contracts/types';

const BUCKET = 'contract-drafts';
type Phase = 'idle' | 'uploading' | 'reading' | 'generating';
interface OutputFile { label: string; format: 'docx' | 'pdf'; fileName?: string; url?: string; error?: string }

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

const cell = 'w-full rounded border border-slate-200 bg-white px-2 py-1 text-sm focus:border-blue-400 focus:outline-none';
const label = 'mb-1 block text-xs font-semibold text-slate-600';

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json?.error || `伺服器回應 ${res.status}`);
  return json;
}

export function ContractGenerator() {
  const { role, isLoaded } = useAdmin();
  const { toast } = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [pmNotes, setPmNotes] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const [data, setData] = useState<ContractData | null>(null);
  const [withPdf, setWithPdf] = useState(true);
  const [outputs, setOutputs] = useState<OutputFile[]>([]);

  const problems = useMemo(() => (data ? validateContract(data) : []), [data]);
  const busy = phase !== 'idle';

  if (!isLoaded) return null;
  if (role !== 'admin' && role !== 'management') {
    return <div className="p-10 text-center text-slate-500">此功能僅開放億威 PM 與管理者使用。</div>;
  }

  const set = <K extends keyof ContractData>(key: K, value: ContractData[K]) =>
    setData((d) => (d ? { ...d, [key]: value } : d));

  async function runExtract() {
    if (!file) return toast({ title: '請先選擇簽呈 PDF', variant: 'destructive' });
    setOutputs([]);
    try {
      setPhase('uploading');
      const { path, token } = await postJson('/api/contracts/upload-url', { fileName: file.name, size: file.size });
      const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!);
      const { error } = await supabase.storage.from(BUCKET).uploadToSignedUrl(path, token, file, { contentType: 'application/pdf' });
      if (error) throw new Error(`上傳失敗：${error.message}`);
      setPhase('reading');
      const res = await postJson('/api/contracts/extract', { path, fileName: file.name, pmNotes });
      setData(res.data);
      toast({ title: 'AI 已整理完成', description: '請逐項確認後再產生文件' });
    } catch (e: any) {
      toast({ title: '整理失敗', description: e.message, variant: 'destructive' });
    } finally {
      setPhase('idle');
    }
  }

  async function runGenerate() {
    if (!data) return;
    setPhase('generating');
    setOutputs([]);
    try {
      const res = await postJson('/api/contracts/generate', { data, withPdf });
      setOutputs(res.files);
    } catch (e: any) {
      toast({ title: '產生失敗', description: e.message, variant: 'destructive' });
    } finally {
      setPhase('idle');
    }
  }

  // ---------- 清單編輯 ----------
  const updateItem = (i: number, patch: Partial<AcceptItem>) =>
    set('items', data!.items.map((it, j) => (j === i ? { ...it, ...patch } : it)));
  const updateTest = (i: number, patch: Partial<FieldTest>) =>
    set('fieldTests', data!.fieldTests.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const amounts = data ? paymentAmounts(data.amount, data.payments) : [];
  const percentSum = data?.payments.reduce((a, p) => a + p.percent, 0) ?? 0;

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 sm:p-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-800">📝 合約草稿產生器</h1>
        <p className="mt-1 text-sm text-slate-500">
          上傳簽呈 → AI 整理欄位 → PM 確認修改 → 依範本產出「買賣合約書」與「驗收紀錄表」（Word／PDF）。合約條款固定來自範本，AI 只填欄位。
        </p>
      </div>

      {/* 步驟 1 */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="mb-4 font-bold text-slate-700">① 上傳簽呈與 PM 建議</h2>
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <span className={label}>簽呈 PDF（掃描檔也可以，30MB 內）</span>
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border-2 border-dashed border-slate-300 p-4 text-sm text-slate-600 hover:border-blue-400">
              <Upload className="h-4 w-4" />
              <span className="truncate">{file ? file.name : '點此選擇檔案'}</span>
              <input type="file" accept="application/pdf" className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
            </label>
          </div>
          <div>
            <span className={label}>PM 的想法與建議（選填，與簽呈衝突時以此為準）</span>
            <Textarea
              rows={4}
              value={pmNotes}
              onChange={(e) => setPmNotes(e.target.value)}
              placeholder="例：只做烤三背板；付款 80/20（安裝完成 80%、驗收合格 20%）；交期 116/3/31；教育訓練 2 次各 3 小時"
            />
          </div>
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <Button onClick={runExtract} disabled={busy || !file}>
            {phase === 'uploading' || phase === 'reading' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Sparkles className="mr-2 h-4 w-4" />}
            {phase === 'uploading' ? '上傳中…' : phase === 'reading' ? 'AI 讀取簽呈中（約 30–90 秒）…' : 'AI 整理'}
          </Button>
          {!data && (
            <Button variant="outline" onClick={() => setData(emptyContract())} disabled={busy}>
              不用簽呈，手動填寫
            </Button>
          )}
        </div>
      </section>

      {data && (
        <>
          {data.warnings.length > 0 && (
            <section className="rounded-xl border border-amber-300 bg-amber-50 p-4">
              <h3 className="mb-2 flex items-center gap-2 font-bold text-amber-800">
                <AlertTriangle className="h-4 w-4" /> AI 標記需要確認的事項
              </h3>
              <ul className="list-disc space-y-1 pl-5 text-sm text-amber-900">
                {data.warnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            </section>
          )}

          {/* 步驟 2：合約欄位 */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="mb-4 font-bold text-slate-700">② 確認合約欄位</h2>
            <div className="grid gap-4 md:grid-cols-3">
              <div className="md:col-span-2">
                <span className={label}>專案名稱（合約標題）</span>
                <Input value={data.projectName} onChange={(e) => set('projectName', e.target.value)} />
              </div>
              <div>
                <span className={label}>產品範圍（免責條款：本產品僅提供甲方○○之功能）</span>
                <Input value={data.productScope} onChange={(e) => set('productScope', e.target.value)} />
              </div>
              <div>
                <span className={label}>合約總價（元）</span>
                <Input type="number" value={data.amount || ''} onChange={(e) => set('amount', Math.max(0, Math.round(Number(e.target.value) || 0)))} />
                <span className="text-xs text-slate-500">{data.amount ? `${money(data.amount)}(${data.taxType})` : ''}</span>
              </div>
              <div>
                <span className={label}>稅別</span>
                <select className={cell} value={data.taxType} onChange={(e) => set('taxType', e.target.value as ContractData['taxType'])}>
                  <option>含稅</option>
                  <option>未稅</option>
                </select>
              </div>
              <div>
                <span className={label}>交貨期限</span>
                <Input type="date" value={data.deliveryDate} onChange={(e) => set('deliveryDate', e.target.value)} />
              </div>
              <div>
                <span className={label}>簽約日（可留空，日後手寫）</span>
                <Input type="date" value={data.signDate} onChange={(e) => set('signDate', e.target.value)} />
              </div>
              <div>
                <span className={label}>驗收期限（交付或安裝完成後幾日內）</span>
                <Input type="number" value={data.acceptanceDays} onChange={(e) => set('acceptanceDays', Number(e.target.value) || 60)} />
              </div>
              <div>
                <span className={label}>硬體保固（年）</span>
                <Input type="number" value={data.warrantyYears} onChange={(e) => set('warrantyYears', Number(e.target.value) || 1)} />
              </div>
              <div className="md:col-span-2">
                <span className={label}>教育訓練</span>
                <Input value={data.trainingText} onChange={(e) => set('trainingText', e.target.value)} />
              </div>
              <label className="flex items-end gap-2 pb-2 text-sm text-slate-700">
                <input type="checkbox" checked={data.includeSoftware} onChange={(e) => set('includeSoftware', e.target.checked)} />
                加入軟體保固條款
              </label>
              <div className="md:col-span-3">
                <span className={label}>工程勞務（留空則合約不出現此項）</span>
                <Textarea rows={2} value={data.laborText} onChange={(e) => set('laborText', e.target.value)} />
              </div>
            </div>

            <h3 className="mb-2 mt-6 text-sm font-bold text-slate-700">
              付款期別 <span className={percentSum === 100 ? 'text-emerald-600' : 'text-red-600'}>（合計 {percentSum}%）</span>
            </h3>
            <div className="space-y-2">
              {data.payments.map((p, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="w-14 text-slate-500">第 {i + 1} 期</span>
                  <span className="text-slate-500">於</span>
                  <input className={`${cell} min-w-[16rem] flex-1`} value={p.condition}
                    onChange={(e) => set('payments', data.payments.map((x, j) => (j === i ? { ...x, condition: e.target.value } : x)))} />
                  <span className="text-slate-500">後付</span>
                  <input type="number" className={`${cell} w-20`} value={p.percent}
                    onChange={(e) => set('payments', data.payments.map((x, j) => (j === i ? { ...x, percent: Number(e.target.value) || 0 } : x)))} />
                  <span className="w-36 text-slate-500">% = {money(amounts[i] || 0)}</span>
                  <Button variant="ghost" size="icon" disabled={data.payments.length === 1}
                    onClick={() => set('payments', data.payments.filter((_, j) => j !== i))}>
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              <Button variant="outline" size="sm" onClick={() => set('payments', [...data.payments, { condition: '', percent: 0 }])}>
                <Plus className="mr-1 h-4 w-4" /> 新增一期
              </Button>
            </div>
          </section>

          {/* 步驟 3：驗收品項 */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="mb-1 font-bold text-slate-700">③ 驗收品項（合約附件二＋驗收單）</h2>
            <p className="mb-3 text-xs text-slate-500">「補充說明」只出現在驗收單的說明欄。</p>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-sm">
                <thead>
                  <tr className="text-left text-xs text-slate-500">
                    <th className="w-20 p-1">類別</th><th className="p-1">品名</th><th className="p-1">型號／規格</th>
                    <th className="w-20 p-1">數量</th><th className="w-16 p-1">單位</th><th className="p-1">補充說明</th><th className="w-10" />
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((it, i) => (
                    <tr key={i} className="align-top">
                      <td className="p-1">
                        <select className={cell} value={it.kind} onChange={(e) => updateItem(i, { kind: e.target.value as AcceptItem['kind'] })}>
                          <option>硬體</option><option>軟體</option>
                        </select>
                      </td>
                      <td className="p-1"><input className={cell} value={it.name} onChange={(e) => updateItem(i, { name: e.target.value })} /></td>
                      <td className="p-1"><textarea rows={1} className={cell} value={it.spec} onChange={(e) => updateItem(i, { spec: e.target.value })} /></td>
                      <td className="p-1"><input type="number" className={cell} value={it.qty} onChange={(e) => updateItem(i, { qty: Number(e.target.value) || 0 })} /></td>
                      <td className="p-1"><input className={cell} value={it.unit} onChange={(e) => updateItem(i, { unit: e.target.value })} /></td>
                      <td className="p-1"><textarea rows={1} className={cell} value={it.desc} onChange={(e) => updateItem(i, { desc: e.target.value })} /></td>
                      <td className="p-1">
                        <Button variant="ghost" size="icon" onClick={() => set('items', data.items.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Button variant="outline" size="sm" className="mt-2"
              onClick={() => set('items', [...data.items, { kind: '硬體', name: '', spec: '', qty: 1, unit: '個', desc: '' }])}>
              <Plus className="mr-1 h-4 w-4" /> 新增品項
            </Button>
          </section>

          {/* 步驟 4：現場實測 */}
          <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="mb-1 font-bold text-slate-700">④ 現場實測紀錄表（每個點位／每台設備一頁區塊）</h2>
            <p className="mb-3 text-xs text-slate-500">「正常／異常」勾選欄會自動加上，這裡只需編輯測試項目與內容。</p>
            <div className="space-y-4">
              {data.fieldTests.map((t, i) => (
                <div key={i} className="rounded-lg border border-slate-200 p-3">
                  <div className="mb-2 grid gap-2 md:grid-cols-[2fr_1fr_2fr_auto]">
                    <input className={cell} placeholder="設備" value={t.device} onChange={(e) => updateTest(i, { device: e.target.value })} />
                    <input className={cell} placeholder="點位1／第 1 台" value={t.label} onChange={(e) => updateTest(i, { label: e.target.value })} />
                    <input className={cell} placeholder="位置或型號" value={t.detail} onChange={(e) => updateTest(i, { detail: e.target.value })} />
                    <div className="flex gap-1">
                      <Button variant="outline" size="sm" title="複製成下一個點位"
                        onClick={() => set('fieldTests', [...data.fieldTests.slice(0, i + 1), structuredClone(t), ...data.fieldTests.slice(i + 1)])}>
                        複製
                      </Button>
                      <Button variant="ghost" size="icon" onClick={() => set('fieldTests', data.fieldTests.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></Button>
                    </div>
                  </div>
                  {t.checks.map((c, k) => (
                    <div key={k} className="mb-1 grid gap-2 md:grid-cols-[1fr_3fr_1fr_auto]">
                      <input className={cell} placeholder="測試項目" value={c.item}
                        onChange={(e) => updateTest(i, { checks: t.checks.map((x, m) => (m === k ? { ...x, item: e.target.value } : x)) })} />
                      <input className={cell} placeholder="測試內容" value={c.content}
                        onChange={(e) => updateTest(i, { checks: t.checks.map((x, m) => (m === k ? { ...x, content: e.target.value } : x)) })} />
                      <input className={cell} placeholder="備註預填" value={c.note}
                        onChange={(e) => updateTest(i, { checks: t.checks.map((x, m) => (m === k ? { ...x, note: e.target.value } : x)) })} />
                      <Button variant="ghost" size="icon" onClick={() => updateTest(i, { checks: t.checks.filter((_, m) => m !== k) })}><Trash2 className="h-4 w-4" /></Button>
                    </div>
                  ))}
                  <Button variant="ghost" size="sm" onClick={() => updateTest(i, { checks: [...t.checks, { item: '', content: '', note: '' }] })}>
                    <Plus className="mr-1 h-4 w-4" /> 測試項目
                  </Button>
                </div>
              ))}
            </div>
            <Button variant="outline" size="sm" className="mt-2"
              onClick={() => set('fieldTests', [...data.fieldTests, { device: '', label: `點位${data.fieldTests.length + 1}`, detail: '位置：', checks: [{ item: '外觀與安裝', content: '型號正確、外觀無損傷，固定牢靠', note: '' }] }])}>
              <Plus className="mr-1 h-4 w-4" /> 新增點位／設備
            </Button>
          </section>

          {/* 步驟 5：產出 */}
          <section className="rounded-xl border border-blue-200 bg-blue-50/40 p-5 shadow-sm">
            <h2 className="mb-3 font-bold text-slate-700">⑤ 產生文件</h2>
            {problems.length > 0 && (
              <ul className="mb-3 list-disc pl-5 text-sm text-red-600">{problems.map((p) => <li key={p}>{p}</li>)}</ul>
            )}
            <div className="flex flex-wrap items-center gap-4">
              <Button onClick={runGenerate} disabled={busy || problems.length > 0}>
                {phase === 'generating' ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FileText className="mr-2 h-4 w-4" />}
                {phase === 'generating' ? '產生中…' : '產生合約草稿＋驗收紀錄表'}
              </Button>
              <label className="flex items-center gap-2 text-sm text-slate-700">
                <input type="checkbox" checked={withPdf} onChange={(e) => setWithPdf(e.target.checked)} />
                同時轉 PDF（經 Google 文件轉檔，排版可能與 Word 略有差異）
              </label>
            </div>
            {outputs.length > 0 && (
              <div className="mt-4 grid gap-2 sm:grid-cols-2">
                {outputs.map((f) => (
                  f.url ? (
                    <button key={f.label + f.format} type="button"
                      onClick={() => saveFile(f.url!, f.fileName || `${f.label}.${f.format}`).catch((e) => toast({ title: e.message, variant: 'destructive' }))}
                      className="flex items-center gap-2 rounded-lg border border-slate-200 bg-white p-3 text-left text-sm font-semibold text-blue-700 hover:bg-blue-50">
                      <Download className="h-4 w-4 shrink-0" /> {f.label}（{f.format.toUpperCase()}）
                    </button>
                  ) : (
                    <div key={f.label + f.format} className="rounded-lg border border-red-200 bg-white p-3 text-sm text-red-600">
                      {f.label}（{f.format.toUpperCase()}）：{f.error}
                    </div>
                  )
                ))}
                <p className="text-xs text-slate-500 sm:col-span-2">下載連結 1 小時內有效。草稿請送法務／主管確認後再用印。</p>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
