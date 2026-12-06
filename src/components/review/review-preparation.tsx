'use client';

import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { buildReviewSnapshot, type ProjectReviewView } from '@/lib/review/calc';
import { movement, prepareMeeting, type MeetingDecision } from '@/lib/review/preparation';
import { CA_STATUS_LABELS, type ProjectScheduleDataset, type ReviewRecord } from '@/lib/review/types';
import { inputCls } from './shared';

const panel = 'min-w-0 space-y-3 rounded-xl border bg-white p-4';
const title = 'text-base font-bold text-slate-900';
const muted = 'text-xs text-slate-600';

function recordLabel(r: ReviewRecord) {
  return (
    r.reviewDate +
    ' · ' +
    new Date(r.createdAt).toLocaleTimeString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false }) +
    ' · ' +
    (r.createdBy || '未記錄')
  );
}

export function MeetingHistory({ records }: { records: ReviewRecord[] }) {
  const [selected, setSelected] = useState('');
  const rec = records.find((r) => r.id === selected);
  if (!records.length) return null;
  return (
    <section className={panel + ' mt-4 print:hidden'} id="meeting-history">
      <h2 className={title}>歷次檢討紀錄</h2>
      <select
        aria-label="選擇會議紀錄"
        className={inputCls}
        value={selected}
        onChange={(e) => setSelected(e.target.value)}
      >
        <option value="">選擇會議以查閱當時紀錄</option>
        {records.map((r) => (
          <option key={r.id} value={r.id}>
            {recordLabel(r)} {r.note}
          </option>
        ))}
      </select>
      {rec && (
        <article className="space-y-3 rounded border bg-slate-50 p-3">
          <h3 className="font-bold">唯讀紀錄 · {recordLabel(rec)}</h3>
          <p>
            開案完工 {rec.snapshot.project.baselineFinish ?? '未記錄'} · 當時預估{' '}
            {rec.snapshot.project.forecastFinish ?? '未記錄'} · 進度 {rec.snapshot.project.progress}%
          </p>
          {rec.note && <p>{rec.note}</p>}
          {rec.snapshot.phases.map((p) => (
            <div key={p.uid}>
              <b>{p.name}</b> · 當時預估 {p.currentFinish ?? '未記錄'}
              {p.fa.map((f) => (
                <p key={f.id}>
                  原因 · {f.taskName} · {f.description}（{f.days} 天）
                </p>
              ))}
              {p.ca.map((c) => (
                <p key={c.id}>
                  對策 · {c.description} · {c.owner || '未指派'} · {c.dueDate ?? '待補期限'} ·{' '}
                  {CA_STATUS_LABELS[c.status]}
                </p>
              ))}
            </div>
          ))}
          <h4 className="font-bold">決策紀錄</h4>
          {rec.snapshot.decisions?.map((d) => (
            <p key={d.id}>
              {d.question}（{d.status}）· {d.phase} · {d.owner} · {d.deadline} · {d.impact} {d.conclusion} {d.decidedOn}
            </p>
          ))}
          {!rec.snapshot.decisions?.length && <p>{rec.snapshot.decisions ? '本次沒有決策事項' : '此版未記錄'}</p>}
        </article>
      )}
    </section>
  );
}

export function ReviewPreparation({
  ds,
  view,
  today,
  decisions,
  onChange,
  editable,
}: {
  ds: ProjectScheduleDataset;
  view: ProjectReviewView;
  today: string;
  decisions: MeetingDecision[];
  onChange: (decisions: MeetingDecision[]) => void;
  editable: boolean;
}) {
  const { commitments, dates } = useMemo(
    () => prepareMeeting(ds, buildReviewSnapshot(ds, today, view), today),
    [ds, today, view],
  );
  const [editing, setEditing] = useState<string | null>(null);
  function update(d: MeetingDecision, patch: Partial<MeetingDecision>) {
    onChange(decisions.map((item) => (item.id === d.id ? { ...item, ...patch } : item)));
  }
  function add() {
    const id = crypto.randomUUID();
    onChange([
      ...decisions,
      {
        id,
        question: '',
        phase: '全案',
        owner: '',
        deadline: '',
        impact: '',
        status: '待決',
        conclusion: '',
        decidedOn: '',
        caId: '',
      },
    ]);
    setEditing(id);
  }
  return (
    <section className="my-4 space-y-4 text-sm print:hidden" aria-label="本次準備">
      <div>
        <h2 className="text-xl font-bold">本次檢討準備</h2>
        <p className={muted}>
          檢討日 {today} · {ds.reviews[0] ? '比較基準 ' + recordLabel(ds.reviews[0]) : '首次檢討，請建立首次紀錄'}
        </p>
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <section className={panel}>
          <h3 className={title}>上次承諾與目前對策</h3>
          {commitments.length === 0 && <p>本案尚無對策。</p>}
          {commitments.map(({ id, item, old, now, due, status }) => (
            <div id={'commitment-' + id} key={id} className="space-y-1 border-t pt-2">
              <strong>{item.description}</strong> · <span>{status}</span>
              <p>
                {item.owner || '未指派'} · 上次期限 {old ? (old.dueDate ?? '未填') : '本次新增'} · 目前期限{' '}
                {due ?? '未確認'}
              </p>
              {now?.actionItemId && <p className={muted}>狀態來源：專案待辦</p>}
              {now?.linkedDue !== undefined && now.linkedDue !== now.dueDate && (
                <p className="text-amber-800">
                  期限待核對：對策 {now.dueDate ?? '未填'}，待辦 {now.linkedDue ?? '未填'}
                </p>
              )}
              {now && (
                <a className="text-blue-700 underline" href={'#phase-' + now.phaseTaskId}>
                  查看所屬階段
                </a>
              )}
            </div>
          ))}
        </section>
        <section className={panel}>
          <h3 className={title}>交期變化</h3>
          <p className={muted}>
            {view.reschedule.status === 'engine' ? '依任務相依重算' : '僅依已填日期，後續任務未自動順延'} · 日曆天
          </p>
          {dates.map((d) => (
            <div id={'date-' + d.id} key={d.id} className="space-y-1 border-t pt-2">
              <strong>{d.name}</strong> {d.change} · {ds.reviews.length ? movement(d.last, d.now) : '首次檢討'}
              <p>
                上次 {d.last ?? '—'} → 本次 {d.now ?? '—'}
              </p>
              <p className={muted}>
                開案 {d.baseline ?? '—'} · {movement(d.baseline, d.now)}
              </p>
            </div>
          ))}
        </section>
      </div>
      <section className={panel}>
        <div className="flex items-center justify-between gap-4">
          <h3 className={title}>今日待決策</h3>
          {editable && (
            <Button type="button" size="sm" variant="outline" onClick={add}>
              新增決策
            </Button>
          )}
        </div>
        <p className={muted}>按「存成本次檢討」保存本場決策。</p>
        {!decisions.length && <p>目前沒有待決事項。</p>}
        {decisions.map((d) => (
          <article id={'decision-' + d.id} key={d.id} className="rounded-lg border p-3">
            <div className="flex items-center justify-between">
              <strong>
                {d.question || '新決策'} · {d.status}
              </strong>
              {editable && (
                <button className="text-blue-700" onClick={() => setEditing(editing === d.id ? null : d.id)}>
                  {editing === d.id ? '收合' : '編輯'}
                </button>
              )}
            </div>
            <p className={muted}>
              {d.phase} · {d.owner || '待指派'} · {d.deadline || '待補期限'} · {d.impact} {d.conclusion}
            </p>
            {editing === d.id && editable && (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                {(
                  [
                    ['question', '決策問題'],
                    ['owner', '決策角色'],
                    ['deadline', '最晚決定日'],
                    ['impact', '未決影響'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key}>
                    {label}
                    <input
                      className={inputCls}
                      maxLength={600}
                      type={key === 'deadline' ? 'date' : 'text'}
                      value={d[key]}
                      onChange={(e) => update(d, { [key]: e.target.value })}
                    />
                  </label>
                ))}
                <label>
                  相關階段
                  <select className={inputCls} value={d.phase} onChange={(e) => update(d, { phase: e.target.value })}>
                    {Array.from(new Set(['全案', d.phase, ...view.phases.map((p) => p.row.task.name)])).map((n) => (
                      <option key={n}>{n}</option>
                    ))}
                  </select>
                </label>
                <label>
                  狀態
                  <select
                    className={inputCls}
                    value={d.status}
                    onChange={(e) =>
                      update(d, {
                        status: e.target.value as MeetingDecision['status'],
                        decidedOn: e.target.value === '已決' ? today : '',
                      })
                    }
                  >
                    {['待決', '已決', '撤回'].map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </label>
                {d.status === '已決' && (
                  <>
                    <label>
                      結論
                      <input
                        className={inputCls}
                        maxLength={600}
                        value={d.conclusion}
                        onChange={(e) => update(d, { conclusion: e.target.value })}
                      />
                    </label>
                    <label>
                      決定日期
                      <input
                        type="date"
                        className={inputCls}
                        value={d.decidedOn}
                        onChange={(e) => update(d, { decidedOn: e.target.value })}
                      />
                    </label>
                  </>
                )}
                <label>
                  連結既有對策
                  <select className={inputCls} value={d.caId} onChange={(e) => update(d, { caId: e.target.value })}>
                    <option value="">未連結</option>
                    {ds.correctiveActions.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.description}
                      </option>
                    ))}
                  </select>
                </label>
                {!ds.reviews[0]?.snapshot.decisions?.some((old) => old.id === d.id) && (
                  <button
                    className="text-left text-red-700"
                    onClick={() => onChange(decisions.filter((x) => x.id !== d.id))}
                  >
                    移除本場草稿
                  </button>
                )}
              </div>
            )}
          </article>
        ))}
      </section>
    </section>
  );
}
