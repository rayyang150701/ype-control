-- ============================================================
-- 排程 × 實際進度 × 專案檢討會（規格 P3＋P4）資料表 Migration — 草案
-- 執行位置：Supabase Dashboard → SQL Editor（請先在測試專案執行確認）
-- 對應程式：src/lib/review/（型別、計算、server actions）
--
-- 說明
--   sched_tasks              目前排程的任務（計畫欄位＝匯入值；實際欄位＝負責人在「實際進度」填寫）
--   sched_versions           排程版本快照（is_baseline = 開案版本；之後每次匯入「目前排程」也留一份）
--   sched_delay_reasons      F/A 延誤原因（掛在任務上，檢討頁依第一層階段彙總）
--   sched_corrective_actions C/A 對策（掛在第一層階段上，可轉成 project_action_items 待辦）
--   sched_reviews            檢討紀錄快照，存檔後不可修改、不可刪除
--
-- 「原定日期」不存在 sched_tasks，一律從開案版本快照讀取 → 鎖定後不可能被改到。
-- 任務之間的相依（links）第一版存在 sched_versions.snapshot 裡；
-- 正式的 sched_links 表由排程引擎（P1/P2）那條軌道定義，避免兩邊重複建立。
--
-- 權限（RLS）草案
--   本系統目前登入狀態只存在瀏覽器（localStorage），資料庫看不到「是誰登入」，
--   所以無法用 auth.uid() 寫出「只有負責人能改」的 RLS。
--   做法沿用 schema.sql 既有模式：讀取開放、寫入只允許 service_role（伺服器端 server action），
--   「admin／專案負責人才能改」在 server action 裡檢查（src/lib/review/actions.ts）。
--   日後改成 Supabase Auth session 後，可把下方「寫入」政策換成依 auth.uid() 對應負責人。
-- ============================================================

-- 1. 目前排程任務 -------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sched_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  source_uid TEXT NOT NULL,                -- 匯入檔的任務 id（MS Project UID），跨版本比對用
  parent_source_uid TEXT,                  -- 上層任務的 source_uid
  sort INTEGER NOT NULL DEFAULT 0,
  wbs TEXT DEFAULT '',
  outline_level INTEGER NOT NULL DEFAULT 1,
  is_summary BOOLEAN NOT NULL DEFAULT FALSE,
  wbs_item_id TEXT,                        -- 選填：對應現有 Gap Analysis 工作包
  name TEXT NOT NULL,
  duration_days NUMERIC DEFAULT 0,         -- 工作日
  mode TEXT DEFAULT 'auto',                -- auto / manual（引擎接上後使用）
  constraint_type TEXT,
  constraint_date DATE,
  owner TEXT DEFAULT '',
  -- 實際欄（負責人在「實際進度」填）
  actual_start DATE,
  actual_finish DATE,
  forecast_finish DATE,                    -- 未完成任務的預計完成日
  percent NUMERIC NOT NULL DEFAULT 0 CHECK (percent >= 0 AND percent <= 100),
  delay_category TEXT,                     -- 保留（規格 6.5）；F/A 正式存在 sched_delay_reasons
  delay_note TEXT,
  -- 計算欄（第一版＝匯入值；排程引擎接上後改存引擎推算結果）
  calc_start DATE,
  calc_finish DATE,
  total_float NUMERIC,
  is_critical BOOLEAN,
  archived_at TIMESTAMPTZ,                 -- 重新匯入時已不存在的任務：標記封存而不刪除（保留其 F/A）
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT,
  CONSTRAINT sched_tasks_project_uid_unique UNIQUE (project_id, source_uid),
  CONSTRAINT sched_tasks_actual_order CHECK (actual_finish IS NULL OR actual_start IS NULL OR actual_finish >= actual_start)
);
CREATE INDEX IF NOT EXISTS idx_sched_tasks_project ON public.sched_tasks(project_id, sort);

-- 2. 排程版本快照 -------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sched_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_baseline BOOLEAN NOT NULL DEFAULT FALSE,
  reason TEXT DEFAULT '',
  snapshot JSONB NOT NULL,                 -- { format, version, tasks: [...], links: [...] }（匯入檔原樣）
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_sched_versions_project ON public.sched_versions(project_id, created_at DESC);
-- 每個專案只能有一份開案版本
CREATE UNIQUE INDEX IF NOT EXISTS uq_sched_versions_one_baseline
  ON public.sched_versions(project_id) WHERE is_baseline;

-- 3. F/A 延誤原因 -------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sched_delay_reasons (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  task_id UUID NOT NULL REFERENCES public.sched_tasks(id) ON DELETE CASCADE,
  -- 分類沿用 src/lib/phase-constants.ts 的 DELAY_REASON_CATEGORIES
  category TEXT NOT NULL CHECK (category IN ('客戶端', '廠商/供應商', '內部作業', '需求變更', '外部環境', '其他')),
  description TEXT NOT NULL,
  days INTEGER NOT NULL DEFAULT 0 CHECK (days >= 0),   -- 日曆天
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sched_delay_reasons_project ON public.sched_delay_reasons(project_id);
CREATE INDEX IF NOT EXISTS idx_sched_delay_reasons_task ON public.sched_delay_reasons(task_id);

-- 4. C/A 對策 ----------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sched_corrective_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  phase_task_id UUID NOT NULL REFERENCES public.sched_tasks(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  owner TEXT DEFAULT '',
  due_date DATE,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done', 'cancelled')),
  action_item_id UUID REFERENCES public.project_action_items(id) ON DELETE SET NULL,  -- 轉成待辦後的連結
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_sched_ca_project ON public.sched_corrective_actions(project_id);

-- 5. 檢討紀錄（不可修改）-----------------------------------------
CREATE TABLE IF NOT EXISTS public.sched_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  review_date DATE NOT NULL,
  note TEXT DEFAULT '',
  snapshot JSONB NOT NULL,                 -- 各階段延遲、F/A、C/A、預估完工、任務日期
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_sched_reviews_project ON public.sched_reviews(project_id, created_at DESC);

-- 檢討紀錄與開案版本：存檔後不可修改／刪除（連 service_role 也擋；專案整個刪除時的 CASCADE 例外）
CREATE OR REPLACE FUNCTION public.sched_block_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM public.projects WHERE id = OLD.project_id) THEN
    RETURN OLD; -- 專案已刪除 → 允許連帶刪除
  END IF;
  IF TG_TABLE_NAME = 'sched_versions' AND TG_OP = 'DELETE' AND NOT OLD.is_baseline THEN
    RETURN OLD; -- 非開案版本的匯入紀錄可清除
  END IF;
  RAISE EXCEPTION '% 存檔後不可修改或刪除', TG_TABLE_NAME;
END;
$$;

DROP TRIGGER IF EXISTS trg_sched_reviews_immutable ON public.sched_reviews;
CREATE TRIGGER trg_sched_reviews_immutable
  BEFORE UPDATE OR DELETE ON public.sched_reviews
  FOR EACH ROW EXECUTE FUNCTION public.sched_block_mutation();

DROP TRIGGER IF EXISTS trg_sched_versions_immutable ON public.sched_versions;
CREATE TRIGGER trg_sched_versions_immutable
  BEFORE UPDATE OR DELETE ON public.sched_versions
  FOR EACH ROW EXECUTE FUNCTION public.sched_block_mutation();

-- 6. RLS 草案（沿用 schema.sql 模式：公開讀、service_role 寫）---------
ALTER TABLE public.sched_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sched_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sched_delay_reasons ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sched_corrective_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sched_reviews ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow public read sched_tasks" ON public.sched_tasks FOR SELECT USING (true);
CREATE POLICY "Allow public read sched_versions" ON public.sched_versions FOR SELECT USING (true);
CREATE POLICY "Allow public read sched_delay_reasons" ON public.sched_delay_reasons FOR SELECT USING (true);
CREATE POLICY "Allow public read sched_corrective_actions" ON public.sched_corrective_actions FOR SELECT USING (true);
CREATE POLICY "Allow public read sched_reviews" ON public.sched_reviews FOR SELECT USING (true);

CREATE POLICY "Allow service role all sched_tasks" ON public.sched_tasks FOR ALL USING (auth.role() = 'service_role');
CREATE POLICY "Allow service role all sched_versions" ON public.sched_versions FOR ALL USING (auth.role() = 'service_role');
CREATE POLICY "Allow service role all sched_delay_reasons" ON public.sched_delay_reasons FOR ALL USING (auth.role() = 'service_role');
CREATE POLICY "Allow service role all sched_corrective_actions" ON public.sched_corrective_actions FOR ALL USING (auth.role() = 'service_role');
-- sched_reviews 只開 INSERT 與 SELECT 給 service_role（UPDATE/DELETE 另由 trigger 擋）
CREATE POLICY "Allow service role insert sched_reviews" ON public.sched_reviews FOR INSERT WITH CHECK (auth.role() = 'service_role');

-- 讓 PostgREST 重新載入 schema（Supabase 通常會自動處理）
NOTIFY pgrst, 'reload schema';
