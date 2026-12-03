'use client';

import { useMemo, useState } from 'react';
import { Bot, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { ProjectReviewView } from '@/lib/review/calc';
import { criticalChain } from '@/lib/review/critical-path';
import { fmtDate } from '@/lib/review/dates';
import type { ProjectScheduleDataset } from '@/lib/review/types';

interface Analysis {
  summary: string;
  criticalPath: { item: string; note: string }[];
  bottlenecks: { phase: string; item: string; days: number; why: string }[];
  actions: string[];
  dataGaps: string[];
}

/** 檢討頁「AI 分析」：先顯示系統算出的關鍵路徑，再請 AI 解讀卡點與建議（僅管理者） */
export function AiReviewButton({ view, ds, live }: { view: ProjectReviewView; ds: ProjectScheduleDataset; live: boolean }) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const chain = useMemo(() => criticalChain(view, ds), [view, ds]);

  const ask = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/ai/review-analysis', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: ds.project.id }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) throw new Error(data?.error || `伺服器回應 ${res.status}`);
      setAnalysis(data.analysis);
    } catch (e: any) {
      setError(e?.message || String(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="border-indigo-300 bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
        onClick={() => setOpen(true)}
      >
        <Bot className="mr-1 h-4 w-4" />
        AI 分析
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[88vh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>關鍵路徑與延誤卡點</DialogTitle>
            <DialogDescription>
              關鍵路徑由系統依相依與目前日期算出（決定專案完工日的任務鏈）；AI 依此與 F/A 解讀主要卡點並給建議。
            </DialogDescription>
          </DialogHeader>

          <section>
            <h3 className="mb-1 text-sm font-bold text-slate-800">
              關鍵路徑（{chain.length} 項，完工 {fmtDate(view.summary.forecastFinish)}）
            </h3>
            {chain.length === 0 ? (
              <p className="text-sm text-slate-500">沒有足夠的相依資料可以算出關鍵路徑。</p>
            ) : (
              <ol className="space-y-1 text-sm">
                {chain.map((c, i) => (
                  <li key={i} className="flex flex-wrap items-baseline gap-x-2 rounded bg-slate-50 px-2 py-1">
                    <span className="text-xs text-slate-400">{i + 1}.</span>
                    <span className="text-xs text-slate-400">{c.wbs}</span>
                    <span className="font-semibold text-slate-800">{c.name}</span>
                    <span className="text-xs text-slate-500">
                      {fmtDate(c.start)} – {fmtDate(c.finish)}
                      {c.done ? '（已完成）' : ''}
                    </span>
                    {(c.delayDays ?? 0) > 0 && (
                      <span className="text-xs font-semibold">
                        <span className="text-red-600">延誤 +{c.delayDays}</span>
                        {c.pushedDays > 0 && <span className="text-orange-500">（推遲 {c.pushedDays}）</span>}
                        {c.ownDelayDays > 0 && <span className="text-red-700">（自身 {c.ownDelayDays}）</span>}
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section className="mt-3 border-t border-slate-100 pt-3">
            {!analysis && (
              <div className="flex items-center gap-3">
                <Button size="sm" onClick={ask} disabled={loading || !live}>
                  {loading ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Bot className="mr-1 h-4 w-4" />}
                  {loading ? 'AI 分析中…' : '請 AI 分析卡點與建議'}
                </Button>
                {!live && <span className="text-xs text-slate-500">展示模式不呼叫 AI。</span>}
              </div>
            )}
            {error && <p className="mt-2 rounded bg-red-50 px-2 py-1 text-sm text-red-700">{error}</p>}
            {analysis && (
              <div className="space-y-3 text-sm text-slate-800">
                {analysis.summary && <p className="rounded bg-indigo-50 px-3 py-2 leading-relaxed">{analysis.summary}</p>}
                {analysis.bottlenecks.length > 0 && (
                  <div>
                    <h4 className="mb-1 font-bold">主要卡點</h4>
                    <ul className="space-y-1">
                      {analysis.bottlenecks.map((b, i) => (
                        <li key={i} className="rounded border border-slate-200 px-2 py-1">
                          <span className="text-xs text-slate-500">{b.phase}</span> <b>{b.item}</b>
                          {b.days > 0 && <span className="ml-1 font-semibold text-red-600">+{b.days} 天</span>}
                          <div className="text-slate-600">{b.why}</div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {analysis.criticalPath.length > 0 && (
                  <div>
                    <h4 className="mb-1 font-bold">關鍵路徑解讀</h4>
                    <ul className="list-disc space-y-0.5 pl-5">
                      {analysis.criticalPath.map((c, i) => (
                        <li key={i}>
                          <b>{c.item}</b>：{c.note}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {analysis.actions.length > 0 && (
                  <div>
                    <h4 className="mb-1 font-bold">建議行動</h4>
                    <ol className="list-decimal space-y-0.5 pl-5">
                      {analysis.actions.map((a, i) => (
                        <li key={i}>{a}</li>
                      ))}
                    </ol>
                  </div>
                )}
                {analysis.dataGaps.length > 0 && (
                  <div>
                    <h4 className="mb-1 font-bold text-amber-800">資料待補</h4>
                    <ul className="list-disc space-y-0.5 pl-5 text-amber-900">
                      {analysis.dataGaps.map((g, i) => (
                        <li key={i}>{g}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="flex items-center justify-between border-t border-slate-100 pt-2">
                  <span className="text-xs text-slate-400">AI 解讀僅供參考，以系統計算與現場確認為準。</span>
                  <Button size="sm" variant="outline" onClick={ask} disabled={loading}>
                    {loading ? '分析中…' : '重新分析'}
                  </Button>
                </div>
              </div>
            )}
          </section>
        </DialogContent>
      </Dialog>
    </>
  );
}
