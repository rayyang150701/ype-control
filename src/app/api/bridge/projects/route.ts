import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { verifyBridgeToken } from '@/lib/bridge-auth';
import { createClient } from '@/lib/supabase/server';
import { getAllProjectsForInternal } from '@/lib/actions';
import { loadDatasetsFromDb } from '@/lib/review/data';
import { computeProjectReview } from '@/lib/review/calc';
import { recordAuditLog } from '@/lib/audit';

export const dynamic = 'force-dynamic';

function parseMeta(raw: string | null | undefined): Record<string, any> {
  if (!raw) return {};
  try {
    const t = raw.trim();
    if (t.startsWith('{') && t.endsWith('}')) return JSON.parse(t);
  } catch {
    // ignore
  }
  return { onHoldNotes: raw };
}

function todayTaipei(): string {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

export async function GET(req: NextRequest) {
  const token = req.headers.get('x-bridge-token');
  if (!verifyBridgeToken(token)) {
    return NextResponse.json({ error: '未授權的橋接存取' }, { status: 401 });
  }

  try {
    const projects = await getAllProjectsForInternal();
    const reviewInfos = projects.map((p) => ({
      id: p.id,
      name: p.name,
      caseNumber: p.caseNumber || '',
      responsiblePm: p.responsiblePm || '',
      clientName: p.clientName || '',
    }));

    const datasets = await loadDatasetsFromDb(reviewInfos).catch(() => []);
    const dsById = new Map(datasets.map((d) => [d.project.id, d]));
    const today = todayTaipei();

    const items = projects.map((p) => {
      const ds = dsById.get(p.id);
      let hasSchedule = false;
      let hasBaseline = false;
      let progress = 0;
      let delayDays: number | null = null;
      let baselineFinish: string | null = null;
      let forecastFinish: string | null = null;
      let latePhase: { name: string; delayDays: number } | null = null;
      let phases: string[] = [];

      if (ds && ds.tasks.length > 0) {
        const view = computeProjectReview(ds, today);
        hasSchedule = view.summary.hasSchedule;
        hasBaseline = view.summary.hasBaseline;
        progress = view.summary.progress;
        delayDays = view.summary.delayDays;
        baselineFinish = view.summary.baselineFinish;
        forecastFinish = view.summary.forecastFinish;
        latePhase = view.summary.latePhase;
        phases = view.phases
          .map((ph) => ph.row.task.name?.trim())
          .filter((name): name is string => Boolean(name));
      }

      return {
        id: p.id,
        caseNumber: p.caseNumber || '',
        name: p.name,
        status: p.status || 'active',
        internalStatus: p.internalStatus || 'in_progress',
        isOnHold: Boolean(p.isOnHold),
        category: (p as any).category || '已開案',
        clientName: p.clientName || '',
        responsiblePm: p.responsiblePm || '',
        hasSchedule,
        hasBaseline,
        progress,
        delayDays,
        baselineFinish,
        forecastFinish,
        latePhase,
        phases,
        reviewUrl: `/project-review/${p.id}`,
      };
    });

    return NextResponse.json({ projects: items, fetchedAt: new Date().toISOString() });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || '讀取檢討會專案失敗' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const token = req.headers.get('x-bridge-token');
  const claims = verifyBridgeToken(token);
  if (!claims) {
    return NextResponse.json({ error: '未授權的橋接存取' }, { status: 401 });
  }

  try {
    const body = await req.json();
    const rawName = String(body.name || '').trim();
    if (!rawName) {
      return NextResponse.json({ error: '專案名稱不可為空' }, { status: 400 });
    }
    const linkLabel = body.linkLabel ? String(body.linkLabel).trim() : '';
    const finalName = linkLabel && !rawName.includes(linkLabel) ? `${rawName}（${linkLabel}）` : rawName;
    const trackerProjectId = body.trackerProjectId ? String(body.trackerProjectId).trim() : '';
    const clientName = String(body.clientName || '燁輝').trim();
    const responsiblePm = String(body.responsiblePm || '').trim();
    const kickoffDate = body.kickoffDate ? String(body.kickoffDate).slice(0, 10) : todayTaipei();
    const expectedCompletionDate = body.expectedCompletionDate ? String(body.expectedCompletionDate).slice(0, 10) : null;

    const supabase = createClient();

    // 1. 冪等檢查：若相同 trackerProjectId + 同名已存在則直接回傳
    if (trackerProjectId) {
      const { data: existingRows } = await supabase
        .from('projects')
        .select('id, name, case_number, on_hold_notes')
        .eq('name', finalName)
        .limit(5);
      for (const row of existingRows || []) {
        const meta = parseMeta(row.on_hold_notes);
        if (meta.trackerProjectId === trackerProjectId) {
          return NextResponse.json({
            id: row.id,
            name: row.name,
            caseNumber: row.case_number,
            idempotent: true,
          });
        }
      }
    }

    // 2. 處理案號（避免撞到唯一案號保護，1 對多自動加上標籤或序號後綴）
    let caseNum = body.caseNumber ? String(body.caseNumber).trim() : '';
    if (!caseNum) {
      caseNum = `PRJ-${Date.now().toString().slice(-4)}`;
    } else if (linkLabel) {
      // 檢查該案號是否已存在於 public.projects
      const { data: sameCase } = await supabase
        .from('projects')
        .select('id')
        .eq('case_number', caseNum)
        .limit(1);
      if (sameCase && sameCase.length > 0) {
        caseNum = `${caseNum}-${linkLabel}`;
      }
    } else {
      const { data: sameCase } = await supabase
        .from('projects')
        .select('id')
        .eq('case_number', caseNum)
        .limit(1);
      if (sameCase && sameCase.length > 0) {
        caseNum = `${caseNum}-${Date.now().toString().slice(-3)}`;
      }
    }

    const meta = {
      isInternal: true,
      category: '已開案',
      internalStatus: 'in_progress',
      sourceType: clientName.includes('燁輝') ? '燁輝列管專案' : '億威內部自建專案',
      clientName,
      responsiblePm,
      kickoffDate,
      expectedCompletionDate,
      trackerProjectId: trackerProjectId || undefined,
      linkLabel: linkLabel || undefined,
    };

    const { data: created, error } = await supabase
      .from('projects')
      .insert({
        firebase_id: crypto.randomUUID(),
        name: finalName,
        case_number: caseNum,
        status: 'active',
        project_purpose: '由 PM Tracker 自動同步建立',
        egiga_contact: responsiblePm,
        is_on_hold: false,
        on_hold_notes: JSON.stringify(meta),
        created_at: new Date().toISOString(),
      })
      .select('id, name, case_number, status')
      .single();

    if (error) throw error;

    await recordAuditLog({
      operator: { name: String(claims.actorName || 'PM Tracker 橋接'), email: String(claims.actorEmail || '') },
      actionType: 'PROJECT_CREATE',
      actionLabel: '由 PM Tracker 同步建案',
      projectId: created.id,
      projectName: `[${created.case_number}] ${created.name}`,
      targetId: created.id,
      targetName: created.name,
      summary: `由 PM Tracker 同步建立已開案「${created.name}」（案號 ${created.case_number}）`,
    }).catch(() => undefined);

    return NextResponse.json(
      {
        id: created.id,
        name: created.name,
        caseNumber: created.case_number,
        reviewUrl: `/project-review/${created.id}`,
      },
      { status: 201 },
    );
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || '同步建立專案失敗' }, { status: 500 });
  }
}
