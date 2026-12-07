'use client';

import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Copy, Check, ExternalLink, History, Link2 } from 'lucide-react';

interface TrackerEventItem {
  id: string;
  logDate: string;
  stage?: string | null;
  isDone?: boolean;
  taskTitle?: string | null;
  content: string;
  authorName?: string | null;
}

interface TrackerEventsResponse {
  linked: boolean;
  linkLabel?: string | null;
  trackerBaseUrl?: string;
  trackerProject?: {
    id: string;
    name: string;
    projectCode?: string | null;
    pmName?: string | null;
    lifecycleStatus?: string;
  } | null;
  events: TrackerEventItem[];
  error?: string;
}

export function TrackerEventsPanel({ ypeProjectId, mode }: { ypeProjectId: string; mode: 'live' | 'demo' }) {
  const [open, setOpen] = useState(false);
  const [days, setDays] = useState<14 | 30>(30);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<TrackerEventsResponse | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== 'live' || !ypeProjectId) return;
    let active = true;
    setLoading(true);
    fetch(`/api/bridge/tracker-events?ypeProjectId=${encodeURIComponent(ypeProjectId)}&days=${days}`, {
      cache: 'no-store',
    })
      .then((r) => r.json())
      .then((d) => {
        if (active) setData(d);
      })
      .catch(() => {
        if (active) setData({ linked: false, events: [] });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [ypeProjectId, days, mode]);

  if (mode !== 'live') return null;
  if (!data && loading) return null;

  const trackerBase = (data?.trackerBaseUrl || 'https://emmt-pm-tracker.vercel.app').replace(/\/$/, '');

  const copyText = (ev: TrackerEventItem) => {
    const dt = ev.logDate ? ev.logDate.slice(5, 10).replace('-', '/') : '';
    const prefix = [dt, ev.stage ? `[${ev.stage}]` : '', ev.taskTitle ? `${ev.taskTitle}：` : ''].filter(Boolean).join(' ');
    const text = `${prefix} ${ev.content}`.trim();
    navigator.clipboard?.writeText(text);
    setCopiedId(ev.id);
    setTimeout(() => setCopiedId((cur) => (cur === ev.id ? null : cur)), 1800);
  };

  if (!data?.linked) {
    return (
      <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-xs text-slate-600 flex flex-wrap items-center justify-between gap-2 print:hidden">
        <span className="inline-flex items-center gap-1.5">
          <Link2 className="h-3.5 w-3.5 text-slate-400" />
          此專案尚未連結 PM Tracker 主檔，連結後可於此直接檢視近 14–30 天週會進度事件並參考帶入 F/A。
        </span>
        <a
          href={`${trackerBase}/links`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 font-semibold text-blue-700 hover:underline"
        >
          前往 PM Tracker 連結中心 <ExternalLink className="h-3 w-3" />
        </a>
      </div>
    );
  }

  const tp = data.trackerProject;
  const openEvents = (data.events || []).filter((e) => !e.isDone);

  return (
    <div className="mt-3 rounded-xl border border-indigo-200 bg-indigo-50/40 print:hidden">
      <div className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="inline-flex items-center gap-2 text-left text-xs font-semibold text-indigo-900 hover:text-indigo-700"
        >
          {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          <History className="h-3.5 w-3.5 text-indigo-600" />
          <span>PM Tracker 近期事件流（近 {days} 天共 {data.events.length} 筆，未結案 {openEvents.length} 筆）</span>
          {tp && (
            <span className="rounded bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 border border-indigo-200">
              主檔：{tp.projectCode ? `[${tp.projectCode}] ` : ''}{tp.name}
              {data.linkLabel ? ` · ${data.linkLabel}` : ''}
              {tp.pmName ? ` · PM ${tp.pmName}` : ''}
            </span>
          )}
        </button>

        <div className="flex items-center gap-2 text-xs">
          {open && (
            <div className="inline-flex rounded-md border border-indigo-200 bg-white p-0.5 text-[11px]">
              {([14, 30] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDays(d)}
                  className={`px-2 py-0.5 rounded font-medium ${
                    days === d ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  近 {d} 天
                </button>
              ))}
            </div>
          )}
          <a
            href={`${trackerBase}/active`}
            target="_blank"
            rel="noreferrer"
            title="基本資料由 PM Tracker 統一維護，點擊前往修改"
            className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-white px-2 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-50"
          >
            由 PM Tracker 維護主檔 <ExternalLink className="h-3 w-3" />
          </a>
        </div>
      </div>

      {open && (
        <div className="border-t border-indigo-200/80 bg-white px-4 py-3 rounded-b-xl">
          {loading ? (
            <div className="text-xs text-slate-400 py-3 text-center">載入 PM Tracker 近期事件中...</div>
          ) : data.events.length === 0 ? (
            <div className="text-xs text-slate-400 py-3 text-center">近 {days} 天內尚無進度紀錄</div>
          ) : (
            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
              {data.events.map((ev) => (
                <div key={ev.id} className="py-2 flex items-start justify-between gap-3 text-xs">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono font-semibold text-blue-700">
                        {ev.logDate ? ev.logDate.slice(0, 10) : '-'}
                      </span>
                      {ev.stage && (
                        <span className="px-1.5 py-0.2 rounded bg-purple-50 text-purple-700 border border-purple-200 text-[10px] font-semibold">
                          {ev.stage}
                        </span>
                      )}
                      <span
                        className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                          ev.isDone ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'
                        }`}
                      >
                        {ev.isDone ? '已結案' : '未結案'}
                      </span>
                      {ev.taskTitle && (
                        <span className="text-[11px] font-medium text-slate-500 truncate max-w-xs">
                          {ev.taskTitle}
                        </span>
                      )}
                      {ev.authorName && <span className="text-[10px] text-slate-400">({ev.authorName})</span>}
                    </div>
                    <div className={`whitespace-pre-wrap leading-relaxed ${ev.isDone ? 'text-slate-400 line-through' : 'text-slate-800'}`}>
                      {ev.content}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText(ev)}
                    className="shrink-0 inline-flex items-center gap-1 rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:border-indigo-300 hover:text-indigo-700"
                    title="複製此事件文字，方便貼入 F/A 延誤原因或 C/A 對策"
                  >
                    {copiedId === ev.id ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-600" /> 已複製
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" /> 複製帶入
                      </>
                    )}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
