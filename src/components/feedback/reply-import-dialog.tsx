'use client';

import React, { useRef, useState } from 'react';
import { FileUp, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { statusLabel } from '@/lib/feedback/constants';
import type { ReplyImportPlan, ReplyImportRow } from '@/lib/feedback/import';
import { applyReplyImportAction, previewReplyImportAction } from '@/lib/feedback/actions';
import { readReplyImportFile } from '@/lib/feedback/export-excel';

/**
 * 匯入回覆（admin／億威 PM）：選 Excel → 伺服器比對後顯示預覽 → 確認才寫入。
 * 權限與比對都在伺服器端（previewReplyImportAction／applyReplyImportAction）。
 */
export function ReplyImportButton({ topic, onDone }: { topic: string; onDone: () => void }) {
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [fileName, setFileName] = useState('');
  const [rows, setRows] = useState<ReplyImportRow[] | null>(null);
  const [plan, setPlan] = useState<ReplyImportPlan | null>(null);

  const close = () => {
    setRows(null);
    setPlan(null);
  };

  const pick = async (file: File | undefined) => {
    if (fileRef.current) fileRef.current.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const parsed = await readReplyImportFile(file);
      if ('error' in parsed) {
        toast({ title: '無法匯入', description: parsed.error, variant: 'destructive' });
        return;
      }
      const res = await previewReplyImportAction(topic, parsed.rows);
      if (!res.success) {
        toast({ title: '無法匯入', description: res.message, variant: 'destructive' });
        return;
      }
      setFileName(file.name);
      setRows(parsed.rows);
      setPlan(res.data);
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!rows) return;
    setBusy(true);
    try {
      const res = await applyReplyImportAction(topic, rows);
      if (!res.success) {
        toast({ title: '匯入失敗', description: res.message, variant: 'destructive' });
        return;
      }
      toast({ title: res.message || '已匯入', description: '匯入的回覆若是「回覆草稿」，TPM 還看不到，確認後請按「發布草稿」。' });
      close();
      onDone();
    } finally {
      setBusy(false);
    }
  };

  const list = (title: string, items: string[], tone: string) =>
    items.length ? (
      <div className={`rounded-lg border px-3 py-2 text-xs ${tone}`}>
        <div className="font-semibold mb-1">{title}（{items.length}）</div>
        <ul className="list-disc pl-4 space-y-0.5 max-h-32 overflow-auto">
          {items.map((t, i) => (
            <li key={i}>{t}</li>
          ))}
        </ul>
      </div>
    ) : null;

  return (
    <>
      <input ref={fileRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => pick(e.target.files?.[0])} />
      <Button variant="outline" size="sm" disabled={busy} onClick={() => fileRef.current?.click()}>
        {busy && !plan ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <FileUp className="h-4 w-4 mr-1" />}
        匯入回覆
      </Button>

      <Dialog open={!!plan} onOpenChange={(o) => !o && !busy && close()}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>匯入回覆預覽</DialogTitle>
            <DialogDescription>{fileName}：確認後才會寫入。沒填狀態的題目會設為「回覆草稿」（TPM 看不到）。</DialogDescription>
          </DialogHeader>
          {plan && (
            <div className="space-y-2.5 text-sm">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <Stat label="將更新" value={plan.updates.length} strong />
                <Stat label="內容相同不更新" value={plan.unchanged} />
                <Stat label="對不到編號" value={plan.unmatched.length} warn={plan.unmatched.length > 0} />
                <Stat label="狀態不合法" value={plan.invalidStatus.length} warn={plan.invalidStatus.length > 0} />
              </div>
              {list(
                '將更新',
                plan.updates.map(
                  (u) =>
                    `#${u.seq}：${[u.replyChanged && (u.source === 'suggested' ? '回覆（採用建議回覆）' : '回覆'), u.statusChanged && `狀態→${statusLabel(u.status)}`]
                      .filter(Boolean)
                      .join('、')}`,
                ),
                'border-blue-200 bg-blue-50 text-blue-900',
              )}
              {list('對不到的編號（不寫入）', plan.unmatched.map((u) => `第 ${u.rowNumber} 列：${u.key}`), 'border-red-200 bg-red-50 text-red-800')}
              {list(
                '狀態不合法（整列不寫入）',
                plan.invalidStatus.map((u) => `第 ${u.rowNumber} 列 #${u.seq ?? '?'}：「${u.value}」`),
                'border-red-200 bg-red-50 text-red-800',
              )}
              {list('重複的題目（只採用第一列）', plan.duplicates.map((u) => `第 ${u.rowNumber} 列 #${u.seq}`), 'border-amber-200 bg-amber-50 text-amber-900')}
              {list('略過', plan.skipped.map((u) => `第 ${u.rowNumber} 列 #${u.seq}：${u.reason}`), 'border-slate-200 bg-slate-50 text-slate-700')}
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={close} disabled={busy}>取消</Button>
            <Button onClick={confirm} disabled={busy || !plan?.updates.length}>
              {busy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}確認匯入 {plan?.updates.length ?? 0} 題
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function Stat({ label, value, strong, warn }: { label: string; value: number; strong?: boolean; warn?: boolean }) {
  return (
    <div className={`rounded-lg border px-3 py-2 ${warn ? 'border-red-200 bg-red-50' : 'border-slate-200 bg-white'}`}>
      <div className="text-xs text-slate-500">{label}</div>
      <div className={`text-xl tabular-nums ${strong ? 'font-bold text-blue-700' : 'font-semibold text-slate-800'}`}>{value}</div>
    </div>
  );
}
