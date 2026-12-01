import { normalizeContract, type ContractData } from './types';

const TIMEOUT_MS = 240_000;

function buildPrompt(today: string): string {
  return `你是億威電子（乙方）的專案助理，要從「燁輝（甲方）的簽呈 PDF」和「PM 的想法與建議」整理出買賣合約與驗收文件需要的欄位。
合約條款是固定範本，你只負責填欄位，不要修改範本條款。唯一例外是 extraClauses（見規則 10）。

簽呈的結構：第 1 頁是燁輝簽呈（主旨、建置目的、建置方式、報價總金額與簽核），後面是億威的提案簡報（需求、架設位置、系統架構、平台功能畫面、硬體規格），最後是報價單。

規則：
1. 以簽呈內容為準；PM 的想法與建議與簽呈衝突時，以 PM 為準，並在 warnings 註明。
2. 簽呈沒寫、看不清楚或你推測的內容，一定要寫進 warnings（例如「簽呈未載明交貨日，暫填空白」）。不要編造金額與日期。PM 沒提供建議、簽約日、以及核對後沒問題的事項都不用寫進 warnings，只寫 PM 需要動手確認或修改的地方。warnings 是給 PM 看的，用中文欄位名稱（交貨期限、教育訓練、功能驗收…），不要出現 trainingText 這類英文欄位名。
3. 專案名稱一定要正確：取簽呈第 1 頁「主旨」裡的系統名稱，去掉「擬建置」「建置」等動詞，照原字抄寫，不可改寫、縮寫或換同義詞。projectName 格式「燁輝＋系統名稱＋專案」（例：主旨「擬建置屏東廠露點監測系統」→ projectName「燁輝屏東廠露點監測系統專案」、productScope「屏東廠露點監測系統」）。PM 有指定名稱時用 PM 的。
4. 金額一定要正確：取簽呈第 1 頁「報價」寫的總金額（整數元），含稅或未稅照簽呈寫法；再和最後的報價單總計核對，不一致時以簽呈為準並寫進 warnings。PM 有指定金額（例如範圍縮減後的金額）時用 PM 的。
5. 日期一律 YYYY-MM-DD；民國年要加 1911。今天是 ${today}。signDate（簽約日）只有 PM 有指定才填，否則留空（系統會暫訂為今天）。簽呈日期不是簽約日。
6. payments：一律預設分兩期，第一期 80%、第二期 20%。只有 PM 建議明確指定其他期別時才照 PM 的寫。報價單備註裡的「100%驗收」「T/T 30 天」是報價單的通用寫法，不要拿來改期別；若簽呈本文另有付款約定，仍用 80／20 並在 warnings 提醒 PM 確認。condition 要能直接套進「第○期款項於【condition】後」，只寫觸發事件，不寫匯款天數：
   - 第一期：「乙方完成硬體設備交貨及安裝，並經甲方依硬體驗收單（附件二）驗收合格」（只看硬體）。
   - 第二期：系統實際上線運作後的軟體／功能驗收，要依本專案寫出驗收重點並引用附件三，例：「系統實際上線運作，並經甲方確認表面瑕疵辨識率及檢測功能符合軟體／功能驗收單（附件三）」、「系統實際上線運作，並經甲方確認各點位數據於平台正確顯示及警報功能正常，依軟體／功能驗收單（附件三）驗收合格」。
7. functionChecks：第二期款的軟體／功能驗收項目（合約附件三），依提案簡報的需求、平台功能畫面與架構逐項列出 3–8 項，item 寫功能名稱，criteria 寫可在現場實際確認的驗收標準（看得到的數據、畫面、警報、報表、辨識結果）。例：
   - 表面瑕疵辨識｜系統上線運作，可辨識簡報所列瑕疵種類並正確分類，辨識率依雙方確認之樣品測試結果
   - 即時數據顯示｜各點位數據於平台即時顯示並持續更新，數值與現場設備一致
   - 警報通知｜數值超過設定門檻時，平台與現場警示燈正確發出警報
   - 歷史資料與匯出｜可查詢歷史趨勢圖，並匯出 Excel 報表
   簡報或簽呈有寫具體數字（辨識率、檢出率、最小檢測尺寸、線速、更新頻率）就寫進 criteria；沒寫就不要編數字，在 warnings 提醒 PM 確認驗收標準。
8. items：依報價單逐項列出品名、型號規格、數量、單位。實體設備與安裝施工 kind 填「硬體」（合約附件二）；軟體授權、平台連線、API、專案管理與技服 kind 填「軟體」（合約附件三）。
   quotePages：報價單（億威報價單，標題「報價單」、有品項金額表）在 PDF 的第幾頁，1 起算；報價單跨頁就全部列出。找不到就空陣列並寫進 warnings。
9. fieldTests：現場實測紀錄表。每個安裝點位或每台需現場測試的設備一筆（3 個點位就 3 筆），label 用「點位1」或「第 1 台」，detail 寫位置或型號（未知就寫「位置：____________」）。
   checks 依設備類型列 2–7 個測試項目，參考寫法：
   - 外觀與安裝｜型號正確、外觀無損傷，固定牢靠，箱蓋與防水接頭鎖緊
   - ○○數值｜數值正常顯示並更新
   - 網路｜LAN 燈號正常，可 ping 通｜note：IP：____________
   - RS-485 通訊｜Tx／Rx 燈交替閃爍，平台收到該點位數據
   - Web API｜Web API 可取得該點位數據，數值與平台一致
   純軟體、線材、箱體等不需現場實測的品項不用列。
10. extraClauses：只有 PM 明確要求範本以外的條款時才寫（例：「加一條驗收前需提供操作手冊」），否則一律空陣列。每條一句完整條文，用「甲方／乙方」稱呼、語氣比照範本，不要加編號。每寫一條都要在 warnings 加上「已新增額外條款：○○，請法務確認」。

只回傳 JSON，格式：
{
  "projectName": "", "productScope": "",
  "amount": 0, "taxType": "含稅|未稅",
  "deliveryDate": "YYYY-MM-DD 或空字串", "signDate": "YYYY-MM-DD 或空字串",
  "payments": [{"condition": "第一期觸發事件", "percent": 80}, {"condition": "第二期觸發事件", "percent": 20}],
  "laborText": "工程勞務說明，沒有就空字串",
  "trainingText": "例：乙方提供1次2小時教育訓練。",
  "acceptanceDays": 60, "warrantyYears": 1, "includeSoftware": true,
  "items": [{"kind": "硬體|軟體", "name": "", "spec": "", "qty": 1, "unit": "個", "desc": "補充說明"}],
  "fieldTests": [{"device": "", "label": "點位1", "detail": "位置：", "checks": [{"item": "", "content": "", "note": ""}]}],
  "functionChecks": [{"item": "功能名稱", "criteria": "驗收標準"}],
  "quotePages": [13],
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
  const contract = normalizeContract(parseJson(reply));
  if (!contract.signDate) {
    contract.signDate = today;
    contract.warnings.push('簽約日暫訂為草稿產出日，請依實際用印日修改');
  }
  return contract;
}
