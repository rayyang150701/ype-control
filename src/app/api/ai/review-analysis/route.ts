import { NextRequest, NextResponse } from 'next/server';
import { authorizeAdminAi } from '@/lib/module-access-server';
import { loadDatasetFromDb } from '@/lib/review/data';
import { agendaSources } from '@/lib/review/preparation';
import { buildReviewSnapshot, computeProjectReview } from '@/lib/review/calc';
import { buildReviewAiContext } from '@/lib/review/critical-path';
import { todayInTaipei } from '@/lib/review/dates';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

const TIMEOUT_MS = 50_000;

const SYSTEM = `你是專案時程分析顧問，用繁體中文回答。使用者提供一個專案的檢討資料（JSON）：
- criticalPath：目前追溯到的一條延誤鏈，可能有其他並行路徑（由前到後），pushedDays＝被前置任務推遲的天數，ownDelayDays＝自身延誤天數。
- phases：各階段延誤、被推遲天數、自身延誤、尚未說明天數、F/A 延誤原因（parallel=true 表示並行、未影響完工）。
- topOwnDelays：自身延誤最多的任務。延誤一律為日曆天。
請根據資料（不要編造資料裡沒有的事實）輸出 JSON：
{
  "summary": "兩到三句總結：專案目前延誤多少、完工日、最主要的卡點",
  "criticalPath": [{"item": "WBS 任務名稱", "note": "它在關鍵路徑上的角色、延誤多少、是被推遲還是自身延誤"}],
  "bottlenecks": [{"phase": "階段", "item": "任務", "days": 天數, "why": "造成延誤的原因（引用 F/A；沒有 F/A 就寫『尚未填寫原因』）"}],
  "actions": ["具體建議：要追哪個任務、找誰、先做什麼，最多 5 點"],
  "dataGaps": ["資料不足或需要更新的地方，例如哪些任務尚未填 F/A 或預計完成日"]
}`;

async function callModel(system: string, text: string): Promise<string> {
  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  const signal = AbortSignal.timeout(TIMEOUT_MS);

  if (openaiKey) {
    const envModel = process.env.OPENAI_MODEL?.trim();
    const res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${openaiKey}` },
      body: JSON.stringify({
        // 與 /api/ai/chat 相同的模型解析規則
        model: !envModel || envModel === 'gpt-5.6-luna' ? 'gpt-6-luna' : envModel,
        response_format: { type: 'json_object' },
        messages: [{ role: 'system', content: system }, { role: 'user', content: text }],
      }),
    });
    if (!res.ok) throw new Error(`OpenAI 回應 ${res.status}`);
    return (await res.json())?.choices?.[0]?.message?.content || '';
  }
  if (geminiKey) {
    const model = process.env.GEMINI_MODEL?.trim() || 'gemini-1.5-flash';
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': geminiKey },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text }] }],
        generationConfig: { temperature: 0.2, responseMimeType: 'application/json' },
      }),
    });
    if (!res.ok) throw new Error(`Gemini 回應 ${res.status}`);
    return (await res.json())?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  }
  throw new Error('尚未設定 OPENAI_API_KEY 或 GEMINI_API_KEY');
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const arr = (v: unknown) => (Array.isArray(v) ? v : []);

export async function POST(request: NextRequest) {
  const access = await authorizeAdminAi();
  if (!access.ok) {
    return NextResponse.json({ success: false, error: access.message }, { status: access.status });
  }
  const body = await request.json().catch(() => null);
  const projectId = typeof body?.projectId === 'string' ? body.projectId : '';
  if (!projectId) return NextResponse.json({ success: false, error: '缺少專案' }, { status: 400 });

  const ds = await loadDatasetFromDb(projectId);
  if (!ds || !ds.tasks.length) return NextResponse.json({ success: false, error: '這個專案還沒有排程資料' }, { status: 400 });

  const today = todayInTaipei();
  const view = computeProjectReview(ds, today);
  const context = buildReviewAiContext(view, ds, today);

  try {
    if (body.agenda === true) {
      const sources = agendaSources(ds,buildReviewSnapshot(ds,today,view),today);
      const prompt = '依參考資料整理最多三個本次檢討議題。輸出 JSON {agenda:[{source,question,missing}]}，每項引用一個提供的 source，question 是具體追問，missing 是待確認資訊。只解讀資料，不推測責任或承諾追回天數。相依分析只追溯一條鏈。';
      const result = JSON.parse((await callModel(prompt,JSON.stringify({sources,phases:context.phases,reschedule:view.reschedule.status}))).replace(/^```(?:json)?\s*|\s*```$/g,''));
      const bySource = new Map(sources.map(s=>[s.source,s.fact]));
      const seen = new Set<string>();
      const agenda = arr(result?.agenda).flatMap((t:any)=>{
        const source=str(t?.source), fact=bySource.get(source), question=str(t?.question);
        if (!fact || !question || seen.has(source)) return [];
        seen.add(source);
        return [{source,fact,question,missing:str(t?.missing)}];
      }).slice(0,3);
      return NextResponse.json({success:true,agenda});
    }
    const raw = await callModel(SYSTEM, JSON.stringify(context));
    const parsed = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ''));
    const analysis = {
      summary: str(parsed?.summary),
      criticalPath: arr(parsed?.criticalPath).map((x: any) => ({ item: str(x?.item), note: str(x?.note) })).filter((x) => x.item),
      bottlenecks: arr(parsed?.bottlenecks)
        .map((x: any) => ({ phase: str(x?.phase), item: str(x?.item), days: Number(x?.days) || 0, why: str(x?.why) }))
        .filter((x) => x.item || x.phase),
      actions: arr(parsed?.actions).map(str).filter(Boolean).slice(0, 5),
      dataGaps: arr(parsed?.dataGaps).map(str).filter(Boolean),
    };
    return NextResponse.json({ success: true, analysis, criticalPath: context.criticalPath });
  } catch (e: any) {
    return NextResponse.json(
      { success: false, error: `AI 分析失敗：${e?.message || e}`, criticalPath: context.criticalPath },
      { status: 502 },
    );
  }
}
