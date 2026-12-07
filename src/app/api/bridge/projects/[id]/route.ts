import { NextRequest, NextResponse } from 'next/server';
import { verifyBridgeToken } from '@/lib/bridge-auth';
import { createClient } from '@/lib/supabase/server';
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

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const token = req.headers.get('x-bridge-token');
  const claims = verifyBridgeToken(token);
  if (!claims) {
    return NextResponse.json({ error: '未授權的橋接存取' }, { status: 401 });
  }

  try {
    const id = params.id;
    const body = await req.json();
    const supabase = createClient();

    const { data: existing, error: fetchErr } = await supabase
      .from('projects')
      .select('id, name, case_number, status, is_on_hold, egiga_contact, on_hold_notes')
      .eq('id', id)
      .maybeSingle();

    if (fetchErr || !existing) {
      return NextResponse.json({ error: '找不到對應的檢討會專案' }, { status: 404 });
    }

    const meta = parseMeta(existing.on_hold_notes);
    const patch: Record<string, any> = {};

    if (body.syncName === true && body.name && String(body.name).trim()) {
      patch.name = String(body.name).trim();
    }
    if (body.caseNumber !== undefined && String(body.caseNumber).trim()) {
      patch.case_number = String(body.caseNumber).trim();
    }
    if (body.responsiblePm !== undefined) {
      meta.responsiblePm = String(body.responsiblePm || '').trim();
      patch.egiga_contact = meta.responsiblePm;
    }
    if (body.clientName !== undefined && String(body.clientName).trim()) {
      meta.clientName = String(body.clientName).trim();
    }
    if (body.trackerProjectId !== undefined) {
      meta.trackerProjectId = body.trackerProjectId || undefined;
    }
    if (body.internalStatus !== undefined) {
      // in_progress | on_hold | completed | terminated
      const st = String(body.internalStatus);
      meta.internalStatus = st;
      if (st === 'on_hold') {
        patch.is_on_hold = true;
        patch.status = 'active';
      } else if (st === 'completed') {
        patch.is_on_hold = false;
        patch.status = 'completed';
      } else if (st === 'terminated') {
        patch.is_on_hold = false;
        patch.status = 'terminated';
      } else {
        patch.is_on_hold = false;
        patch.status = 'active';
      }
    }

    patch.on_hold_notes = JSON.stringify(meta);

    const { data: updated, error: updErr } = await supabase
      .from('projects')
      .update(patch)
      .eq('id', id)
      .select('id, name, case_number, status, is_on_hold')
      .single();

    if (updErr) throw updErr;

    await recordAuditLog({
      operator: { name: String(claims.actorName || 'PM Tracker 橋接'), email: String(claims.actorEmail || '') },
      actionType: 'PROJECT_UPDATE',
      actionLabel: '由 PM Tracker 同步主檔',
      projectId: id,
      projectName: `[${updated.case_number}] ${updated.name}`,
      targetId: id,
      targetName: updated.name,
      summary: `PM Tracker 主檔同步更新（狀態：${meta.internalStatus || updated.status}）`,
    }).catch(() => undefined);

    return NextResponse.json({ ok: true, project: updated });
  } catch (err: any) {
    return NextResponse.json({ error: err?.message || '同步更新檢討會專案失敗' }, { status: 500 });
  }
}
