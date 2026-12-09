'use client';

import { useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, History } from 'lucide-react';
import { fmtDate } from '@/lib/review/dates';
import type { SchedVersion } from '@/lib/review/types';
import { summarizeVersionHistory } from '@/lib/review/version-diff';

interface Props {
  versions: readonly SchedVersion[];
}

/**
 * 計畫排程改版歷程：顯示目前共改了幾版，展開可檢視每一版的日期、操作人、改版原因，
 * 以及自動比對上一版的新增／移除／工期與完工日異動明細。
 */
export function VersionHistoryPanel({ versions }: Props) {
  const [open, setOpen] = useState(false);
  const entries = useMemo(() => summarizeVersionHistory(versions).reverse(), [versions]);

  if (!entries.length) return null;

  return (
    <div className="mt-2 rounded-lg border border-slate-200 bg-white print:hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between px-3 py-2 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50"
        aria-expanded={open}
      >
        <span className="flex items-center gap-1.5">
          {open ? <ChevronDown className="h-4 w-4 text-slate-500" /> : <ChevronRight className="h-4 w-4 text-slate-500" />}
          <History className="h-3.5 w-3.5 text-blue-600" />
          版本改版紀錄（目前共 <span className="font-mono font-bold text-slate-900">{entries.length}</span> 版
          {entries.length > 1 ? `，另存改版 ${entries.length - 1} 次` : '，尚未另存改版'}）
        </span>
        <span className="text-[11px] font-normal text-slate-400">{open ? '收合' : '展開看改了什麼'}</span>
      </button>

      {open && (
        <div className="divide-y divide-slate-100 border-t border-slate-200 px-3 py-2 text-xs">
          {entries.map((e) => (
            <div key={e.version.id} className="py-2.5 first:pt-1 last:pb-1">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-bold ${
                    e.version.isBaseline ? 'bg-emerald-100 text-emerald-900' : 'bg-blue-100 text-blue-900'
                  }`}
                >
                  {e.label}
                </span>
                <span className="font-mono text-slate-600">{fmtDate(e.version.createdAt.slice(0, 10))}</span>
                {e.version.createdBy && <span className="text-slate-500">操作人：{e.version.createdBy}</span>}
                <span className="font-mono text-slate-600">
                  預計完工 {fmtDate(e.projectFinish)}
                  {e.finishDeltaDays !== null && e.finishDeltaDays !== 0 && (
                    <span className={`ml-1 font-bold ${e.finishDeltaDays > 0 ? 'text-red-600' : 'text-emerald-600'}`}>
                      （較前版 {e.finishDeltaDays > 0 ? `+${e.finishDeltaDays}` : e.finishDeltaDays} 天）
                    </span>
                  )}
                </span>
                <span className="text-slate-400">共 {e.taskCount} 項任務</span>
              </div>

              {e.version.reason && (
                <div className="mt-1 text-slate-700">
                  <span className="font-semibold text-slate-500">改版原因：</span>
                  {e.version.reason}
                </div>
              )}

              {e.versionNo > 1 && (
                <div className="mt-1.5 space-y-1 rounded bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
                  {e.addedTasks.length === 0 &&
                  e.removedTasks.length === 0 &&
                  e.changedTasks.length === 0 &&
                  e.linkAddedCount === 0 &&
                  e.linkRemovedCount === 0 ? (
                    <div className="text-slate-400">與前一版任務內容無差異</div>
                  ) : (
                    <>
                      <div className="flex flex-wrap gap-x-3 gap-y-0.5 font-semibold">
                        {e.addedTasks.length > 0 && <span className="text-emerald-700">+ 新增 {e.addedTasks.length} 項任務</span>}
                        {e.removedTasks.length > 0 && <span className="text-red-600">− 移除 {e.removedTasks.length} 項任務</span>}
                        {e.changedTasks.length > 0 && <span className="text-blue-700">✎ 異動 {e.changedTasks.length} 項任務</span>}
                        {(e.linkAddedCount > 0 || e.linkRemovedCount > 0) && (
                          <span className="text-slate-600">
                            相依線 +{e.linkAddedCount} / −{e.linkRemovedCount}
                          </span>
                        )}
                      </div>
                      {e.addedTasks.length > 0 && (
                        <div className="text-emerald-800">
                          新增：{e.addedTasks.slice(0, 6).map((t) => `${t.wbs} ${t.name}`).join('、')}
                          {e.addedTasks.length > 6 && ` 等 ${e.addedTasks.length} 項`}
                        </div>
                      )}
                      {e.removedTasks.length > 0 && (
                        <div className="text-red-700">
                          移除：{e.removedTasks.slice(0, 6).map((t) => `${t.wbs} ${t.name}`).join('、')}
                          {e.removedTasks.length > 6 && ` 等 ${e.removedTasks.length} 項`}
                        </div>
                      )}
                      {e.changedTasks.length > 0 && (
                        <ul className="space-y-0.5 text-slate-700">
                          {e.changedTasks.slice(0, 8).map((c) => (
                            <li key={c.uid}>
                              • <span className="font-mono text-slate-500">{c.wbs}</span> {c.name}：{c.changes.join('、')}
                            </li>
                          ))}
                          {e.changedTasks.length > 8 && (
                            <li className="text-slate-400">…其餘尚有 {e.changedTasks.length - 8} 項異動</li>
                          )}
                        </ul>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
