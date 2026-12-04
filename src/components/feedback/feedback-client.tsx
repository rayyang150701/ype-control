'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Download, Loader2, MessageSquareReply, Pencil, Plus, RefreshCw, Send, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { useAdmin } from '@/components/admin-context';
import {
  FEEDBACK_CATEGORIES,
  FEEDBACK_CONTENT_MAX,
  FEEDBACK_PRIORITIES,
  FEEDBACK_STATUSES,
  FEEDBACK_TOPICS,
  categoryLabel,
  isPublishedStatus,
  priorityLabel,
  statusLabel,
  type FeedbackQuestion,
  type FeedbackResult,
  type FeedbackStatus,
  type FeedbackViewer,
} from '@/lib/feedback/constants';
import { isUnanswered } from '@/lib/feedback/permissions';
import {
  createFeedbackAction,
  deleteFeedbackAction,
  exportFeedbackAction,
  listFeedbackAction,
  publishReplyDraftsAction,
  replyFeedbackAction,
  updateOwnFeedbackAction,
} from '@/lib/feedback/actions';
import { exportFeedbackToExcel, fmtTime } from '@/lib/feedback/export-excel';
import { ReplyImportButton } from './reply-import-dialog';

const STATUS_STYLE: Record<FeedbackStatus, string> = {
  pending: 'bg-amber-50 text-amber-800 border-amber-200',
  in_progress: 'bg-blue-50 text-blue-700 border-blue-200',
  reply_draft: 'bg-orange-50 text-orange-700 border-orange-200',
  answered: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  slide_revision: 'bg-violet-50 text-violet-700 border-violet-200',
};

const selectCls =
  'h-9 rounded-md border border-input bg-background px-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60';

interface FormState {
  category: string;
  slidePage: string;
  priority: string;
  content: string;
}
const EMPTY_FORM: FormState = { category: '', slidePage: '', priority: 'normal', content: '' };

function QuestionFields({ value, onChange, disabled }: { value: FormState; onChange: (v: FormState) => void; disabled?: boolean }) {
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <label className="space-y-1 text-xs font-semibold text-slate-700">
          <span>問題分類 *</span>
          <select className={`${selectCls} w-full`} value={value.category} disabled={disabled} onChange={(e) => onChange({ ...value, category: e.target.value })}>
            <option value="">請選擇</option>
            {FEEDBACK_CATEGORIES.map((c) => (
              <option key={c.value} value={c.value}>{c.label}</option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-xs font-semibold text-slate-700">
          <span>簡報頁碼</span>
          <Input value={value.slidePage} maxLength={50} placeholder="例：12 或 12-14" disabled={disabled} onChange={(e) => onChange({ ...value, slidePage: e.target.value })} />
        </label>
        <label className="space-y-1 text-xs font-semibold text-slate-700">
          <span>急迫性 *</span>
          <select className={`${selectCls} w-full`} value={value.priority} disabled={disabled} onChange={(e) => onChange({ ...value, priority: e.target.value })}>
            {FEEDBACK_PRIORITIES.map((p) => (
              <option key={p.value} value={p.value}>{p.label}</option>
            ))}
          </select>
        </label>
      </div>
      <label className="block space-y-1 text-xs font-semibold text-slate-700">
        <span>問題內容 *</span>
        <Textarea
          rows={4}
          maxLength={FEEDBACK_CONTENT_MAX}
          value={value.content}
          disabled={disabled}
          placeholder="請具體描述您的問題，例如對哪一項計價、規則或假設有疑問"
          onChange={(e) => onChange({ ...value, content: e.target.value })}
        />
      </label>
    </div>
  );
}

export function FeedbackClient({ topic }: { topic: string }) {
  const { toast } = useToast();
  const { logout } = useAdmin();
  const cfg = FEEDBACK_TOPICS[topic];

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ message: string; needLogin?: boolean } | null>(null);
  const [questions, setQuestions] = useState<FeedbackQuestion[]>([]);
  const [viewer, setViewer] = useState<FeedbackViewer | null>(null);

  const [catFilter, setCatFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [mineOnly, setMineOnly] = useState(false);

  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [busy, setBusy] = useState<string | null>(null); // 'create' | 'export' | question id

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<FormState>(EMPTY_FORM);
  const [replyingId, setReplyingId] = useState<string | null>(null);
  const [replyDraft, setReplyDraft] = useState<{ reply: string; status: FeedbackStatus }>({ reply: '', status: 'pending' });

  const load = useCallback(async () => {
    setLoading(true);
    const res = await listFeedbackAction(topic).catch((e) => ({ success: false as const, message: e?.message || '讀取失敗' }));
    if (res.success) {
      setQuestions(res.data.questions);
      setViewer(res.data.viewer);
      setLoadError(null);
    } else {
      setLoadError({ message: res.message, needLogin: 'needLogin' in res ? res.needLogin : undefined });
    }
    setLoading(false);
  }, [topic]);

  useEffect(() => {
    load();
  }, [load]);

  /** 共用：處理 server action 結果（失敗 toast；需要重新登入時提示） */
  const handle = <T,>(res: FeedbackResult<T>, onOk: (data: T) => void) => {
    if (res.success) {
      onOk(res.data);
      if (res.message) toast({ title: res.message });
      return true;
    }
    toast({ title: '無法完成', description: res.message, variant: 'destructive' });
    if (res.needLogin) setLoadError({ message: res.message, needLogin: true });
    return false;
  };

  const upsertLocal = (q: FeedbackQuestion) =>
    setQuestions((prev) => (prev.some((x) => x.id === q.id) ? prev.map((x) => (x.id === q.id ? q : x)) : [...prev, q]));

  const submitNew = async () => {
    setBusy('create');
    try {
      const res = await createFeedbackAction(topic, form);
      if (handle(res, upsertLocal)) {
        setForm(EMPTY_FORM);
        setShowForm(false);
      }
    } finally {
      setBusy(null);
    }
  };

  const saveEdit = async (id: string) => {
    setBusy(id);
    try {
      const res = await updateOwnFeedbackAction(id, editForm);
      if (handle(res, upsertLocal)) setEditingId(null);
      else load(); // 可能已被回覆 → 重新整理
    } finally {
      setBusy(null);
    }
  };

  const remove = async (q: FeedbackQuestion) => {
    if (!window.confirm(`確定要刪除問題 #${q.seq}？刪除後無法復原。`)) return;
    setBusy(q.id);
    try {
      const res = await deleteFeedbackAction(q.id);
      if (!handle(res, () => setQuestions((prev) => prev.filter((x) => x.id !== q.id)))) load();
    } finally {
      setBusy(null);
    }
  };

  const saveReply = async (id: string) => {
    setBusy(id);
    try {
      const res = await replyFeedbackAction(id, replyDraft);
      if (handle(res, upsertLocal)) setReplyingId(null);
    } finally {
      setBusy(null);
    }
  };

  const doExport = async () => {
    setBusy('export');
    try {
      const res = await exportFeedbackAction(topic);
      handle(res, (rows) => exportFeedbackToExcel(rows, `問題回饋_${topic}`));
    } finally {
      setBusy(null);
    }
  };

  const publishDrafts = async () => {
    const n = questions.filter((q) => q.status === 'reply_draft' && q.reply.trim()).length;
    if (!window.confirm(`確定要發布 ${n} 題回覆草稿？發布後狀態改為「已回覆」，TPM 就看得到回覆內容。`)) return;
    setBusy('publish');
    try {
      const res = await publishReplyDraftsAction(topic);
      if (handle(res, () => {})) load();
    } finally {
      setBusy(null);
    }
  };

  const draftCount = useMemo(() => questions.filter((q) => q.status === 'reply_draft' && q.reply.trim()).length, [questions]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: questions.length };
    for (const s of FEEDBACK_STATUSES) c[s.value] = 0;
    for (const q of questions) c[q.status] = (c[q.status] || 0) + 1;
    return c;
  }, [questions]);

  const shown = useMemo(
    () =>
      questions.filter(
        (q) =>
          (catFilter === 'all' || q.category === catFilter) &&
          (statusFilter === 'all' || q.status === statusFilter) &&
          (!mineOnly || q.createdBy === viewer?.uid),
      ),
    [questions, catFilter, statusFilter, mineOnly, viewer],
  );

  if (!cfg) {
    return <div className="max-w-3xl mx-auto text-center text-slate-500 py-16">找不到這個問題回饋主題。</div>;
  }

  return (
    <div className="max-w-6xl mx-auto space-y-5">
      {/* 頁首 */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-slate-900">💬 {cfg.title}</h1>
            {cfg.subtitle && <p className="text-sm text-slate-500 mt-1">{cfg.subtitle}</p>}
          </div>
          <div className="flex flex-wrap gap-2 shrink-0 sm:justify-end">
            <Button variant="outline" size="sm" onClick={load} disabled={loading}>
              <RefreshCw className={`h-4 w-4 mr-1 ${loading ? 'animate-spin' : ''}`} />重新整理
            </Button>
            {viewer?.canReply && (
              <Button variant="outline" size="sm" onClick={doExport} disabled={busy === 'export' || !questions.length}>
                {busy === 'export' ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Download className="h-4 w-4 mr-1" />}
                匯出 Excel
              </Button>
            )}
            {viewer?.canReply && <ReplyImportButton topic={topic} onDone={load} />}
            {viewer?.canReply && draftCount > 0 && (
              <Button size="sm" onClick={publishDrafts} disabled={busy === 'publish'}>
                {busy === 'publish' ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Send className="h-4 w-4 mr-1" />}
                發布草稿（{draftCount}）
              </Button>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm font-semibold text-amber-900">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {cfg.notice}
        </div>
      </div>

      {loadError && (
        <div className="rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <span>{loadError.message}</span>
          {loadError.needLogin && (
            <Button size="sm" variant="destructive" onClick={logout}>重新登入</Button>
          )}
        </div>
      )}

      {/* 統計 */}
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2.5">
        {[{ value: 'all', label: '全部' }, ...FEEDBACK_STATUSES].map((s) => (
          <button
            key={s.value}
            type="button"
            onClick={() => setStatusFilter(s.value)}
            className={`rounded-lg border px-3 py-2.5 text-left transition-all ${
              statusFilter === s.value ? 'border-blue-400 bg-blue-50 ring-1 ring-blue-300' : 'border-slate-200 bg-white hover:bg-slate-50'
            }`}
          >
            <div className="text-xs text-slate-500">{s.label}</div>
            <div className="text-2xl font-bold text-slate-900 tabular-nums">{counts[s.value] ?? 0}</div>
          </button>
        ))}
      </div>

      {/* 新增問題 */}
      {viewer?.canAsk && (
        <div className="rounded-xl border border-slate-200 bg-white shadow-sm">
          {!showForm ? (
            <div className="p-4 flex items-center justify-between gap-3">
              <span className="text-sm text-slate-600">提問人：<b className="text-slate-900">{viewer.name}</b>（自動帶入登入帳號）</span>
              <Button size="sm" onClick={() => setShowForm(true)}>
                <Plus className="h-4 w-4 mr-1" />新增問題
              </Button>
            </div>
          ) : (
            <div className="p-4 space-y-3">
              <div className="text-sm font-bold text-slate-800">新增問題 <span className="font-normal text-slate-500">（提問人：{viewer.name}）</span></div>
              <QuestionFields value={form} onChange={setForm} disabled={busy === 'create'} />
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="sm" onClick={() => setShowForm(false)} disabled={busy === 'create'}>取消</Button>
                <Button size="sm" onClick={submitNew} disabled={busy === 'create' || !form.category || !form.content.trim()}>
                  {busy === 'create' && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}送出問題
                </Button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 篩選 */}
      <div className="flex flex-wrap items-center gap-2.5 text-sm">
        <select className={selectCls} value={catFilter} onChange={(e) => setCatFilter(e.target.value)} aria-label="依分類篩選">
          <option value="all">全部分類</option>
          {FEEDBACK_CATEGORIES.map((c) => (
            <option key={c.value} value={c.value}>{c.label}</option>
          ))}
        </select>
        <select className={selectCls} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} aria-label="依狀態篩選">
          <option value="all">全部狀態</option>
          {FEEDBACK_STATUSES.map((s) => (
            <option key={s.value} value={s.value}>{s.label}</option>
          ))}
        </select>
        <label className="flex items-center gap-1.5 text-slate-600 cursor-pointer">
          <input type="checkbox" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} />只看我的問題
        </label>
        <span className="text-slate-500 ml-auto">顯示 {shown.length} / {questions.length} 題</span>
      </div>

      {/* 清單 */}
      {loading && !questions.length ? (
        <div className="py-16 flex justify-center text-slate-500"><Loader2 className="h-6 w-6 animate-spin" /></div>
      ) : !shown.length ? (
        <div className="py-16 text-center text-slate-500 text-sm rounded-xl border border-dashed border-slate-300 bg-white">
          {questions.length ? '沒有符合篩選條件的問題' : '目前還沒有問題，歡迎提出第一個問題'}
        </div>
      ) : (
        <div className="space-y-3">
          {shown.map((q) => {
            const mine = !!viewer && q.createdBy === viewer.uid;
            // 提問已截止時伺服器回傳 canAsk＝false → 不顯示修改／刪除（伺服器端也會拒絕）
            const editable = mine && !!viewer?.canAsk && isUnanswered(q);
            const deletable = editable || !!viewer?.canDeleteAny;
            const isBusy = busy === q.id;
            return (
              <div key={q.id} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-bold text-slate-900 text-sm">#{q.seq}</span>
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 font-semibold text-slate-700">{categoryLabel(q.category)}</span>
                  {q.slidePage && <span className="text-slate-500">頁碼 {q.slidePage}</span>}
                  <span className={`rounded-md px-2 py-0.5 font-semibold ${q.priority === 'pre_meeting' ? 'bg-red-50 text-red-700 border border-red-200' : 'text-slate-500'}`}>
                    {priorityLabel(q.priority)}
                  </span>
                  <span className={`rounded-md border px-2 py-0.5 font-semibold ${STATUS_STYLE[q.status]}`}>{statusLabel(q.status)}</span>
                  <span className="ml-auto text-slate-500">
                    {q.createdByName}{mine && '（我）'}・{fmtTime(q.createdAt)}
                  </span>
                </div>

                {editingId === q.id ? (
                  <div className="space-y-3">
                    <QuestionFields value={editForm} onChange={setEditForm} disabled={isBusy} />
                    <div className="flex justify-end gap-2">
                      <Button variant="ghost" size="sm" onClick={() => setEditingId(null)} disabled={isBusy}>取消</Button>
                      <Button size="sm" onClick={() => saveEdit(q.id)} disabled={isBusy || !editForm.category || !editForm.content.trim()}>
                        {isBusy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}儲存
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-slate-800 whitespace-pre-wrap break-words">{q.content}</p>
                )}

                {/* 億威回覆 */}
                {replyingId === q.id ? (
                  <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-3 space-y-2.5">
                    <Textarea rows={4} value={replyDraft.reply} disabled={isBusy} placeholder="億威回覆內容" onChange={(e) => setReplyDraft({ ...replyDraft, reply: e.target.value })} />
                    <div className="flex flex-wrap items-center justify-end gap-2">
                      <span className="text-xs text-slate-600">狀態</span>
                      <select className={selectCls} value={replyDraft.status} disabled={isBusy} onChange={(e) => setReplyDraft({ ...replyDraft, status: e.target.value as FeedbackStatus })}>
                        {FEEDBACK_STATUSES.map((s) => (
                          <option key={s.value} value={s.value}>{s.label}</option>
                        ))}
                      </select>
                      <Button variant="ghost" size="sm" onClick={() => setReplyingId(null)} disabled={isBusy}>取消</Button>
                      <Button size="sm" onClick={() => saveReply(q.id)} disabled={isBusy}>
                        {isBusy && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}儲存回覆
                      </Button>
                    </div>
                  </div>
                ) : q.reply ? (
                  isPublishedStatus(q.status) ? (
                  <div className="rounded-lg border-l-4 border-emerald-400 bg-emerald-50/60 px-3.5 py-2.5 space-y-1">
                    <div className="text-xs font-semibold text-emerald-800">
                      億威回覆{q.repliedByName && `・${q.repliedByName}`}{q.repliedAt && `・${fmtTime(q.repliedAt)}`}
                    </div>
                    <p className="text-sm text-slate-800 whitespace-pre-wrap break-words">{q.reply}</p>
                  </div>
                  ) : (
                  // 只有 admin／億威 PM 會拿到未發布的回覆（伺服器端已對 TPM 過濾）
                  <div className="rounded-lg border-l-4 border-dashed border-orange-400 bg-orange-50/60 px-3.5 py-2.5 space-y-1">
                    <div className="text-xs font-semibold text-orange-800 flex flex-wrap items-center gap-1.5">
                      <span className="rounded bg-orange-200/70 px-1.5 py-0.5">草稿，TPM 尚看不到</span>
                      億威回覆{q.repliedByName && `・${q.repliedByName}`}{q.repliedAt && `・${fmtTime(q.repliedAt)}`}
                    </div>
                    <p className="text-sm text-slate-800 whitespace-pre-wrap break-words">{q.reply}</p>
                  </div>
                  )
                ) : null}

                {editingId !== q.id && replyingId !== q.id && (editable || deletable || viewer?.canReply) && (
                  <div className="flex flex-wrap justify-end gap-1.5">
                    {editable && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => {
                          setEditingId(q.id);
                          setEditForm({ category: q.category, slidePage: q.slidePage, priority: q.priority, content: q.content });
                        }}
                      >
                        <Pencil className="h-3.5 w-3.5 mr-1" />修改
                      </Button>
                    )}
                    {deletable && (
                      <Button variant="ghost" size="sm" className="text-red-600 hover:text-red-700" disabled={isBusy} onClick={() => remove(q)}>
                        <Trash2 className="h-3.5 w-3.5 mr-1" />刪除
                      </Button>
                    )}
                    {viewer?.canReply && (
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={isBusy}
                        onClick={() => {
                          setReplyingId(q.id);
                          setReplyDraft({ reply: q.reply, status: q.status });
                        }}
                      >
                        <MessageSquareReply className="h-3.5 w-3.5 mr-1" />{q.reply ? '修改回覆／狀態' : '回覆'}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
