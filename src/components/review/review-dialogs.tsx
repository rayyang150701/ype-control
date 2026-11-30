'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { ProjectSummary } from '@/lib/review/calc';
import { fmtDate } from '@/lib/review/dates';
import type { DateStr, ScheduleImportKind } from '@/lib/review/types';
import { parseScheduleImport } from '@/lib/review/validate';
import { inputCls } from './shared';

export function ImportScheduleDialog({
  open,
  onOpenChange,
  hasBaseline,
  busy,
  onImport,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  hasBaseline: boolean;
  busy: boolean;
  onImport: (kind: ScheduleImportKind, text: string) => Promise<boolean>;
}) {
  const [kind, setKind] = useState<ScheduleImportKind>(hasBaseline ? 'current' : 'baseline');
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState('');
  const check = text ? parseScheduleImport(text) : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>匯入排程 JSON</DialogTitle>
          <DialogDescription>
            格式見 <code>src/lib/review/types.ts</code> 的 ScheduleImportFile（之後由 .mpp 轉換腳本產生）。第一版日期直接用匯入值。
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          <fieldset className="space-y-1.5">
            <label className="flex items-start gap-2">
              <input type="radio" name="kind" checked={kind === 'baseline'} disabled={hasBaseline} onChange={() => setKind('baseline')} className="mt-1" />
              <span>
                <b>開案版本</b>（比較基準，每專案一份，匯入後不可覆蓋）
                {hasBaseline && <span className="ml-1 text-xs text-slate-500">— 已存在</span>}
              </span>
            </label>
            <label className="flex items-start gap-2">
              <input type="radio" name="kind" checked={kind === 'current'} onChange={() => setKind('current')} className="mt-1" />
              <span>
                <b>目前排程</b>（更新計畫日期；系統裡已填的實際日期、預計完成會保留）
              </span>
            </label>
          </fieldset>
          <input
            type="file"
            accept=".json,application/json"
            className={inputCls + ' py-1'}
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              setFileName(f.name);
              setText(await f.text());
            }}
          />
          {check && !check.ok && (
            <ul className="list-disc space-y-0.5 rounded bg-red-50 py-2 pl-6 pr-2 text-xs text-red-700">
              {check.errors.map((e) => (
                <li key={e}>{e}</li>
              ))}
            </ul>
          )}
          {check?.ok && (
            <p className="rounded bg-emerald-50 px-2 py-1.5 text-xs text-emerald-800">
              {fileName}：{check.value.tasks.length} 個任務、{check.value.links.length} 條相依，格式正確。
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            disabled={busy || !check?.ok}
            onClick={async () => {
              if (await onImport(kind, text)) {
                setText('');
                setFileName('');
                onOpenChange(false);
              }
            }}
          >
            匯入
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function SaveReviewDialog({
  open,
  onOpenChange,
  today,
  summary,
  busy,
  onSave,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  today: DateStr;
  summary: ProjectSummary;
  busy: boolean;
  onSave: (note: string) => Promise<boolean>;
}) {
  const [note, setNote] = useState('');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>存成本次檢討（{fmtDate(today)}）</DialogTitle>
          <DialogDescription>
            會存下目前各階段延遲天數、F/A、C/A 與預估完工（{fmtDate(summary.forecastFinish)}）。
            <b className="text-slate-800">存檔後不可修改</b>，下次檢討的「與上次比」以這份為準。
          </DialogDescription>
        </DialogHeader>
        <textarea className={`${inputCls} h-20 py-1`} placeholder="備註（選填，例：週四檢討）" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            disabled={busy}
            onClick={async () => {
              if (await onSave(note)) {
                setNote('');
                onOpenChange(false);
              }
            }}
          >
            確認存檔
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
