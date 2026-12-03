# 排程與專案檢討：接手說明（給下一位 AI／開發者）

> 最後更新：2026-12-02。這份是「從哪裡開始」的地圖；完整規格書（含客戶與專案細節）放在私人的專案總覽 repo，不放在這個公開 repo。
> 本 repo 是**公開**的：不要 commit 真實專案名、客戶內容、人名、金鑰或含名稱的測試資料。

## 這個功能在做什麼

取代 MS Project＋手算 Excel：在網站上排計畫、鎖定開案版本、填實際進度，自動算延誤（日曆天）並產出每週兩次的專案檢討頁。

| 網址 | 用途 |
|---|---|
| `/project-review` | 多專案總表（延遲天數排序、新增專案、假日管理） |
| `/project-review/[projectId]` | 檢討頁：甘特圖、各階段卡（延誤＝被推遲＋自身、F/A、C/A、比開案版本／上次檢討）、存成本次檢討、匯出 PDF |
| `/project-review/[projectId]/progress` | 實際進度：實際／預計日期、完成%、改任務名稱、F/A |
| `/project-review/[projectId]/plan` | 計畫排程：範本 A／B、POC、依產線複製、即時重算、鎖定開案版本、另存新版本 |
| `/project-review?demo=1` | 展示模式：13 個去識別化假專案，修改只存在瀏覽器分頁 |
| `/schedule-lab` | 排程引擎試算：逐筆對照引擎 vs MS Project |

## 程式地圖

| 位置 | 內容 |
|---|---|
| `src/lib/schedule-engine/` | 排程引擎（純函式）：日曆（含補班）、CPM、摘要彙總、版本比較。`README.md` 有規則與一致率；`__fixtures__/` 52 份去識別化 MS Project 標準答案 |
| `scripts/mpp/` | .mpp → 測試案例轉換（Python＋MPXJ，需 Java；含名稱的輸出只放 repo 外） |
| `src/lib/review/mspdi.ts` | MS Project XML（另存新檔 → XML）→ 匯入檔，在瀏覽器端轉換，PM 不需安裝任何東西 |
| `src/lib/review/` | 檢討會邏輯：`calc.ts`（延誤、F/A 歸因 `FA_COVERS`）、`reschedule.ts`（自動順延）、`plan*.ts`（計畫排程）、`templates.ts`（範本 A／B）、`data.ts`（讀資料庫）、`actions.ts`／`plan-actions.ts`（寫入 server action）、`permissions.ts`（`PLAN_EDIT_POLICY`）、`server-auth.ts` |
| `src/components/review/` | 畫面元件 |
| `src/lib/supabase/server.ts` | 伺服器端資料庫連線（見「地雷」） |
| `src/lib/session.ts` | 登入後簽發的 httpOnly 簽章 cookie；伺服器端以它判斷身分 |
| `src/lib/module-access.ts` | 角色與模組權限（`HOLIDAY_EDIT_ROLES` 等） |
| `supabase/migrations/create_sched_review_tables.sql`、`create_sched_plan_tables.sql` | 7 張 `sched_*` 表（正式資料庫都已建立） |
| `supabase/migrations/add_sched_reset.sql` | 清除單一專案排程的函式 `sched_reset_project`（**需專案負責人執行**） |

## 使用流程（2026-12-03 定案）

1. **計畫排程**：建立排程。可「匯入 MS Project XML」（MS Project／ProjectLibre 另存新檔 → XML）、套範本、複製或空白開始；調整後「鎖定為開案版本」。XML 裡已記錄的實際日期／完成%只在鎖定時寫入實際進度一次。
2. **實際進度**：填已完成任務的實際日期、完成%、預計完成日。
3. **檢討頁**：看延誤、填 F/A、C/A，存成本次檢討。

匯入入口只有計畫排程（檢討頁的「匯入排程」已移除）。要重來時，管理者可在計畫排程頁按「清除排程資料」（需先執行 `supabase/migrations/add_sched_reset.sql`）。

## 已定案的規則（改之前先問專案負責人）

- 延誤一律**日曆天**；工期、前置延後以**工作日**計（週一～五，扣公司假日，「補班」類別當上班）。
- **F/A 只說明「自身延誤」**；被前面任務推遲的天數不用 F/A（`calc.ts` 的 `FA_COVERS = 'own'`）。
- 開案版本鎖定後不可改；改計畫要「另存新版本＋原因」，延誤仍以開案版本為準。
- 計畫排程目前**只有 admin 能編輯**（`PLAN_EDIT_POLICY = 'admin-only'`；開放給負責 PM 改成 `'responsible-pm'`）。
- 假日管理只限 admin 與億威 PM 修改（`HOLIDAY_EDIT_ROLES`）；全公司共用一份假日。
- 新增專案只限 admin 與億威 PM，與專案待辦共用同一個對話框與 `projects` 主檔。
- 所有寫入一律在**伺服器端**以簽章 cookie＋`users` 表角色檢查，並寫 audit log；不採信前端傳來的身分。
- 客戶（monitor）可檢視含 F/A，不能寫入。

## 地雷（踩過的坑）

1. **不要在共用連線上登入**：`createClient()` 是全站共用的 service role singleton。在它上面呼叫 `auth.signInWithPassword()` 會把使用者身分存進共用連線，之後全站寫入被 RLS 擋下（PR #8）。驗證密碼一律用 `createAuthCheckClient()`。
2. **資料庫請求不可被快取**：Next.js 14 會快取伺服器端 fetch（Vercel Data Cache 跨部署保留），曾讓正式網站讀到幾天前的資料（PR #20）。`server.ts` 的兩個 client 都帶 `cache: 'no-store'` 的 fetch，新增 client 也要照做。
3. **正式資料庫的結構變更（SQL）由專案負責人自己在 Supabase 執行**，AI 不可對正式資料庫執行 migration。
4. 展示模式不可寫入資料庫。
5. `deleteUser` 用 `Promise.allSettled` 吞錯誤，失敗也回報成功（待修）。

## 怎麼驗證

```
npm ci
npm test            # vitest：引擎標準答案＋檢討會＋權限
npm run typecheck
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54399 NEXT_PUBLIC_SUPABASE_ANON_KEY=dummy SUPABASE_SERVICE_ROLE_KEY=dummy npm run build
node src/lib/review/__fixtures__/check-sample.cjs   # 樣本 A：驗證 304 天、安裝 69 天
```
（沒有 Supabase 設定時，既有頁面在 build 預先產生階段會失敗，所以用指向本機不存在位址的假設定。）

## 歷程（PR）

#1 排程引擎與標準答案測試 → #2 專案檢討會（P3＋P4）、登入簽章 cookie → #3 改任務名稱、檢討頁 F/A → #5 計畫排程（P2）→ #6 總表新增專案＋新增專案伺服器端權限 → #7 移除 Gap Analysis（資料保留）→ #8 登入共用連線修正 → #19 專案檢討假日管理 → #20 資料庫請求不快取。

## 還沒做（依優先順序）

1. 第一個真實專案的計畫排程已排草稿，待負責人調整、鎖定後實際開一次檢討會（正式資料上的存檔、自動順延、延誤數字尚未驗證）。
2. 舊專案 .mpp 批次匯入（先產「檔案 ↔ 系統專案」對照表給負責人勾選，再寫入）。
3. ~~MS Project／ProjectLibre XML 上傳匯入~~（已完成：匯入排程可直接選 .xml）。
4. 計畫排程測試沒問題後開放給負責 PM（`PLAN_EDIT_POLICY`）。
5. 成員管理：`deleteUser` 照實回報錯誤；待編輯人員（手動打名字自動建立）的批次清理／合併。
6. 2028 年假日尚未建立（政府公布後到假日管理補上）。
7. 「重新設定比較基準」（合約正式改時程時）——尚未決定要不要做。
8. 想法池：待辦改掛計畫排程任務、完成時帶入實際進度。
