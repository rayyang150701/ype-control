import { normalizeContract, type ContractData } from './types';

const TIMEOUT_MS = 240_000;

function buildPrompt(today: string): string {
  return `你是億威電子（乙方）的專案助理，要從「燁輝（甲方）的簽呈 PDF」和「PM 的想法與建議」整理出買賣合約與驗收文件需要的欄位。
合約條款是固定範本，你只負責填欄位，不要修改範本條款。唯一例外是 extraClauses（見規則 9）。

規則：
1. 以簽呈內容為準；PM 的想法與建議與簽呈衝突時，以 PM 為準，並在 warnings 註明。
2. 簽呈沒寫、看不清楚或你推測的內容，一定要寫進 warnings（例如「簽呈未載明交貨日，暫填空白」）。不要編造金額與日期。PM 沒提供建議不用寫進 warnings。warnings 是給 PM 看的，用中文欄位名稱（交貨期限、教育訓練、現場實測…），不要出現 trainingText 這類英文欄位名。
3. 金額取簽呈核准的採購金額（整數元），並判斷是含稅還是未稅。
4. 日期一律 YYYY-MM-DD；民國年要加 1911。今天是 ${today}。signDate（簽約日）只有 PM 有指定才填，簽呈日期不是簽約日，否則留空。
5. items：合約附件的軟硬體驗收清單，逐項列出品名、型號規格、數量、單位；軟體功能（平台連線、API、軟體授權）kind 填「軟體」。
6. fieldTests：現場實測紀錄表。每個安裝點位或每台需現場測試的設備一筆（3 個點位就 3 筆），label 用「點位1」或「第 1 台」，detail 寫位置或型號（未知就寫「位置：____________」）。
   checks 依設備類型列 2–7 個測試項目，參考寫法：
   - 外觀與安裝｜型號正確、外觀無損傷，固定牢靠，箱蓋與防水接頭鎖緊
   - ○○數值｜數值正常顯示並更新
   - 網路｜LAN 燈號正常，可 ping 通｜note：IP：____________
   - RS-485 通訊｜Tx／Rx 燈交替閃爍，平台收到該點位數據
   - Web API｜Web API 可取得該點位數據，數值與平台一致
   純軟體、線材、箱體等不需現場實測的品項不用列。
7. payments：付款期別與比例，比例合計 100。condition 要能直接套進「第○期款項於【condition】後」，只寫觸發事件（例：工程安裝施工完成、工程經甲方驗收合格），不要寫匯款天數。簽呈或 PM 沒提就用一期 100%，條件「乙方交付標的物經甲方確認及驗收完成及人員教育訓練完成」。
8. projectName 用於合約標題（例：燁輝屏東廠露點監測系統專案）；productScope 用於「本產品僅提供甲方○○之功能」（例：屏東廠露點監測系統）。
9. extraClauses：只有 PM 明確要求範本以外的條款時才寫（例：「加一條驗收前需提供操作手冊」），否則一律空陣列。每條一句完整條文，用「甲方／乙方」稱呼、語氣比照範本，不要加編號。每寫一條都要在 warnings 加上「已新增額外條款：○○，請法務確認」。

只回傳 JSON，格式：
{
  "projectName": "", "productScope": "",
  "amount": 0, "taxType": "含稅|未稅",
  "deliveryDate": "YYYY-MM-DD 或空字串", "signDate": "YYYY-MM-DD 或空字串",
  "payments": [{"condition": "", "percent": 100}],
  "laborText": "工程勞務說明，沒有就空字串",
  "trainingText": "例：乙方提供1次2小時教育訓練。",
  "acceptanceDays": 60, "warrantyYears": 1, "includeSoftware": true,
  "items": [{"kind": "硬體|軟體", "name": "", "spec": "", "qty": 1, "unit": "個", "desc": "補充說明"}],
  "fieldTests": [{"device": "", "label": "點位1", "detail": "位置：", "checks": [{"item": "", "content": "", "note": ""}]}],
  "extraClauses": [],
  "warnings": ["需要 PM 確認的事項"]
}`;
}

class ProviderError extends Error {
  constructor(public provider: string, public status: number) {
    super(
      status === 401 || status === 403
        ? `${provider} API 金鑰無效或沒有權限（${status}），請檢查伺服器的 ${provider === 'OpenAI' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY'} 設定`
        : status === 429
        ? `${provider} 額度不足或請求太頻繁（429），請稍後再試`
        : `${provider} 服務回應錯誤（${status}），請稍後再試`,
    );
  }
}

function parseJson(reply: string) {
  try {
    return JSON.parse(reply.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
  } catch {
    throw new Error('AI 回傳格式不正確，請再試一次');
  }
}

async function callOpenAI(key: string, system: string, user: string, pdf: Buffer, fileName: string, signal: AbortSignal) {
  const envModel = process.env.OPENAI_MODEL?.trim();
  const model = process.env.CONTRACT_AI_MODEL?.trim() || (!envModel || envModel === 'gpt-5.6-luna' ? 'gpt-6-luna' : envModel);
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: system },
        {
          role: 'user',
          content: [
            { type: 'file', file: { filename: fileName, file_data: `data:application/pdf;base64,${pdf.toString('base64')}` } },
            { type: 'text', text: user },
          ],
        },
      ],
    }),
  });
  if (!res.ok) {
    // 不把 OpenAI 原始訊息回傳到畫面：401 的訊息會帶出部分金鑰
    console.error('[contracts] OpenAI', res.status, (await res.text()).slice(0, 300));
    throw new ProviderError('OpenAI', res.status);
  }
  return (await res.json())?.choices?.[0]?.message?.content || '';
}

async function callGemini(key: string, system: string, user: string, pdf: Buffer, signal: AbortSignal) {
  const model = process.env.CONTRACT_GEMINI_MODEL?.trim() || process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash';
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      system_instruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ inline_data: { mime_type: 'application/pdf', data: pdf.toString('base64') } }, { text: user }] }],
      generationConfig: { temperature: 0.1, responseMimeType: 'application/json' },
    }),
  });
  if (!res.ok) {
    console.error('[contracts] Gemini', res.status, (await res.text()).slice(0, 300));
    throw new ProviderError('Gemini', res.status);
  }
  return (await res.json())?.candidates?.[0]?.content?.parts?.[0]?.text || '';
}

/** 讀簽呈 PDF + PM 建議，回傳整理好的合約欄位 */
export async function extractContract(pdf: Buffer, fileName: string, pmNotes: string, today: string): Promise<ContractData> {
  const system = buildPrompt(today);
  const user = `簽呈檔名：${fileName}\n\nPM 的想法與建議：\n${pmNotes || '（無）'}`;
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const openaiKey = process.env.OPENAI_API_KEY?.trim();
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  if (!openaiKey && !geminiKey) throw new Error('尚未設定 OPENAI_API_KEY 或 GEMINI_API_KEY');
  let reply: string;
  try {
    reply = openaiKey
      ? await callOpenAI(openaiKey, system, user, pdf, fileName, signal)
      : await callGemini(geminiKey!, system, user, pdf, signal);
  } catch (err) {
    // OpenAI 金鑰失效或額度用完時，有 Gemini 金鑰就改用 Gemini
    if (!(openaiKey && geminiKey && err instanceof ProviderError && [401, 403, 429].includes(err.status))) throw err;
    try {
      reply = await callGemini(geminiKey, system, user, pdf, signal);
    } catch (e2: any) {
      throw new Error(`${err.message}；改用 Gemini 也失敗：${e2.message}`);
    }
  }
  return normalizeContract(parseJson(reply));
}
