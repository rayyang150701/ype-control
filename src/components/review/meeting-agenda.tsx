'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { CorrectiveActionInput } from '@/lib/review/types';
import { inputCls } from './shared';

export interface AgendaTopic {
  source: string;
  fact: string;
  question: string;
  missing: string;
}

export function MeetingAgenda({
  projectId,
  live,
  sample,
  phases,
  save,
}: {
  projectId: string;
  live: boolean;
  sample: AgendaTopic[];
  phases: { id: string; name: string }[];
  save: (input: CorrectiveActionInput) => Promise<boolean>;
}) {
  const [topics, setTopics] = useState<AgendaTopic[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [draft, setDraft] = useState<CorrectiveActionInput | null>(null);
  const [adopted, setAdopted] = useState<string[]>([]);
  const [source, setSource] = useState('');
  async function generate() {
    setLoading(true);
    setMessage('');
    try {
      let items = sample;
      if (live) {
        const res = await fetch('/api/ai/review-analysis', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ projectId, agenda: true }),
        });
        const result = await res.json();
        if (!res.ok || !result.success) throw new Error(result.error || '議程產生失敗');
        items = result.agenda;
      }
      setTopics(items);
      if (!items.length) setMessage('目前沒有可回查的議題。');
    } catch (e) {
      setMessage(e instanceof Error ? e.message : '議程產生失敗');
    } finally {
      setLoading(false);
    }
  }
  return (
    <section className="my-4 space-y-3 rounded-xl border bg-white p-4 print:hidden">
      <h3 className="font-bold">AI PM 議程草稿</h3>
      <p className="text-xs text-slate-600">
        {live ? '依最近已存決策與目前排程產生，請核對來源。' : '展示模式使用範例追問，不呼叫 AI。'}
      </p>
      <Button size="sm" disabled={loading || !!draft} onClick={generate}>
        {loading ? '處理中…' : live ? '產生議程草稿' : '試用範例議程'}
      </Button>
      {message && <p role="status">{message}</p>}
      {topics.map((t, i) => (
        <div key={t.source + i} className="space-y-1 border-t py-2 text-sm">
          <strong>{t.fact}</strong>
          <p>{t.question}</p>
          {t.missing && <p>待確認 · {t.missing}</p>}
          <a href={'#' + t.source} className="mr-4 text-blue-700 underline">
            查看依據
          </a>
          <button
            disabled={!!draft || loading || adopted.includes(t.source) || !phases.length}
            className="text-blue-700 disabled:text-gray-500"
            onClick={() => {
              setSource(t.source);
              setDraft({
                phaseTaskId: phases[0].id,
                description: t.question,
                owner: '',
                dueDate: null,
                status: 'open',
              });
            }}
          >
            {adopted.includes(t.source) ? '已採用' : '採用為對策草稿'}
          </button>
        </div>
      ))}
      {draft && (
        <form
          className="grid gap-2 sm:grid-cols-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setLoading(true);
            try {
              if (await save(draft)) {
                setAdopted([...adopted, source]);
                setDraft(null);
              }
            } finally {
              setLoading(false);
            }
          }}
        >
          <label>
            階段
            <select
              className={inputCls}
              value={draft.phaseTaskId}
              onChange={(e) => setDraft({ ...draft, phaseTaskId: e.target.value })}
            >
              {phases.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            對策
            <input
              className={inputCls}
              required
              value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            />
          </label>
          <label>
            負責人
            <input
              className={inputCls}
              required
              value={draft.owner}
              onChange={(e) => setDraft({ ...draft, owner: e.target.value })}
            />
          </label>
          <label>
            期限
            <input
              className={inputCls}
              required
              type="date"
              value={draft.dueDate ?? ''}
              onChange={(e) => setDraft({ ...draft, dueDate: e.target.value })}
            />
          </label>
          <Button disabled={loading}>確認建立對策</Button>
          <Button disabled={loading} type="button" variant="outline" onClick={() => setDraft(null)}>
            取消
          </Button>
        </form>
      )}
    </section>
  );
}
