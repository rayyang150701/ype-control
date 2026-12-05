import { diffDays, isDateStr } from './dates';
import { CA_STATUS_LABELS, type ProjectScheduleDataset, type ReviewSnapshot } from './types';

export interface MeetingDecision {
  id: string;
  question: string;
  phase: string;
  owner: string;
  deadline: string;
  impact: string;
  status: '待決' | '已決' | '撤回';
  conclusion: string;
  decidedOn: string;
  caId: string;
}

export interface MeetingInput {
  requestId: string;
  previousId: string | null;
  decisions: MeetingDecision[];
}

export function validateMeeting(input: MeetingInput, ds: ProjectScheduleDataset): string | null {
  if (
    !input ||
    typeof input.requestId !== 'string' ||
    !/^[a-f0-9-]{36}$/i.test(input.requestId) ||
    !Array.isArray(input.decisions) ||
    input.decisions.length > 200
  )
    return '檢討資料格式錯誤';
  if ((ds.reviews[0]?.id ?? null) !== input.previousId) return '已有更新的檢討紀錄，請重新載入後核對';
  const ids = new Set<string>();
  for (const d of input.decisions) {
    if (
      !d ||
      [d.id, d.question, d.phase, d.owner, d.deadline, d.impact, d.conclusion, d.decidedOn, d.caId].some(
        (v) => typeof v !== 'string' || v.length > 600,
      ) ||
      !d.id ||
      ids.has(d.id) ||
      !d.question.trim() ||
      !d.owner.trim() ||
      !d.impact.trim() ||
      !isDateStr(d.deadline) ||
      !['待決', '已決', '撤回'].includes(d.status) ||
      (d.status === '已決' && (!d.conclusion.trim() || !isDateStr(d.decidedOn)))
    ) {
      return '請確認決策問題、角色、期限、影響及已決結論均完整';
    }
    if (
      d.caId &&
      !ds.correctiveActions.some((c) => c.id === d.caId) &&
      !ds.reviews[0]?.snapshot.decisions?.some((old) => old.id === d.id && old.caId === d.caId)
    )
      return '連結的對策不屬於本案';
    ids.add(d.id);
  }
  return null;
}

export function prepareMeeting(ds: ProjectScheduleDataset, current: ReviewSnapshot, today: string) {
  const previous = ds.reviews[0]?.snapshot;
  const oldCa = new Map(previous?.phases.flatMap((p) => p.ca.map((c) => [c.id, c] as const)));
  const nowCa = new Map(ds.correctiveActions.map((c) => [c.id, c]));
  const commitments = Array.from(new Set([...oldCa.keys(), ...nowCa.keys()]))
    .map((id) => {
      const old = oldCa.get(id);
      const now = nowCa.get(id);
      const item = now ?? old!;
      const due = now?.linkedDue === undefined ? now?.dueDate : now.linkedDue;
      const closed = now?.status === 'done' || now?.status === 'cancelled';
      const status = !now
        ? '待核對'
        : closed
          ? CA_STATUS_LABELS[now.status]
          : !due
            ? '待補期限'
            : due < today
              ? '逾期'
              : due === today
                ? '今日到期'
                : CA_STATUS_LABELS[now.status];
      const rank = status === '逾期' ? 0 : status === '今日到期' ? 1 : closed ? 3 : 2;
      return { id, item, old, now, due, status, rank };
    })
    .sort((a, b) => a.rank - b.rank || (a.due ?? '9999').localeCompare(b.due ?? '9999'));
  const oldPhases = new Map(previous?.phases.map((p) => [p.uid, p]));
  const nowPhases = new Map(current.phases.map((p) => [p.uid, p]));
  const dates = [
    {
      id: 'project',
      name: '全案完工',
      baseline: current.project.baselineFinish,
      last: previous?.project.forecastFinish,
      now: current.project.forecastFinish,
      change: '',
    },
    ...Array.from(new Set([...nowPhases.keys(), ...oldPhases.keys()])).map((id) => {
      const p = nowPhases.get(id),
        old = oldPhases.get(id);
      return {
        id,
        name: (p ?? old!).name,
        baseline: p?.baselineFinish,
        last: old?.currentFinish,
        now: p?.currentFinish,
        change: !p ? '已移除' : previous && !old ? '本次新增' : '',
      };
    }),
  ];
  return { commitments, dates };
}

export function movement(from?: string | null, to?: string | null) {
  if (!from || !to) return '無法比較';
  const n = diffDays(from, to);
  return n === 0 ? '不變' : n > 0 ? '延後 ' + n + ' 天' : '提前 ' + -n + ' 天';
}

export function agendaSources(ds: ProjectScheduleDataset, snapshot: ReviewSnapshot, today: string) {
  const { commitments, dates } = prepareMeeting(ds, snapshot, today);
  return [
    ...commitments
      .filter((c) => c.rank < 3)
      .map((c) => ({
        source: 'commitment-' + c.id,
        fact:
          c.item.description +
          ' · ' +
          c.status +
          ' · 負責人 ' +
          (c.item.owner || '未指派') +
          ' · 期限 ' +
          (c.due ?? '待補'),
      })),
    ...dates.map((d) => ({
      source: 'date-' + d.id,
      fact:
        d.name + ' · 上次 ' + (d.last ?? '無資料') + ' · 本次 ' + (d.now ?? '無資料') + ' · ' + movement(d.last, d.now),
    })),
    ...(ds.reviews[0]?.snapshot.decisions ?? [])
      .filter((d) => d.status === '待決')
      .map((d) => ({
        source: 'decision-' + d.id,
        fact: d.question + ' · ' + d.owner + ' · ' + d.deadline + ' · ' + d.impact,
      })),
  ];
}
