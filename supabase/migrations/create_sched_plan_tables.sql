-- ============================================================
-- 計畫排程（規格 P2）資料表 Migration — 草案
-- 執行位置：Supabase Dashboard → SQL Editor（請先在測試專案執行確認）
-- 前提：已執行 create_sched_review_tables.sql（sched_tasks、sched_versions…）
-- 對應程式：src/lib/review/plan*.ts、src/lib/review/plan-actions.ts
--
-- 說明
--   sched_plans  每個專案一份「計畫排程」：草稿（plan）與最後一次鎖定／另存的內容（published_plan）
--                內容是 PlanDoc JSON：專案開始日、任務列（工期、層級、限制、負責人、備註）、相依
--   sched_links  目前排程的任務相依（前置 → 後續），用 sched_tasks.source_uid 對應
--                鎖定為開案版本／另存新版本／匯入 JSON 時整份換掉
--
-- 鎖定為開案版本 → 寫 sched_versions（is_baseline）＋sched_tasks＋sched_links，開案版本不可改（既有 trigger）。
-- 鎖定後再改 → 另存新版本（sched_versions is_baseline=false，reason 必填）＋更新 sched_tasks＋sched_links，
--               已填的實際日期保留。
--
-- 權限（RLS）沿用 create_sched_review_tables.sql：讀取開放、寫入只允許 service_role（server action）。
-- 「誰可以改計畫排程」在 server action 檢查（src/lib/review/permissions.ts 的 PLAN_EDIT_POLICY，目前只有 admin）。
--
-- 這個檔案可以重複執行（IF NOT EXISTS／DROP POLICY IF EXISTS）。
-- ============================================================

-- 1. 計畫排程 ----------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sched_plans (
  project_id UUID PRIMARY KEY REFERENCES public.projects(id) ON DELETE CASCADE,
  plan JSONB NOT NULL,                     -- 草稿（PlanDoc）
  published_plan JSONB,                    -- 最後一次鎖定／另存新版本的內容；NULL＝還沒鎖定
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by TEXT
);

-- 2. 任務相依 ----------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sched_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
  pred_source_uid TEXT NOT NULL,           -- 前置任務（sched_tasks.source_uid）
  succ_source_uid TEXT NOT NULL,           -- 後續任務
  link_type TEXT NOT NULL DEFAULT 'FS' CHECK (link_type IN ('FS', 'SS', 'FF', 'SF')),
  lag_days INTEGER NOT NULL DEFAULT 0,     -- 延後（正）／提前（負），工作日
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT sched_links_no_self CHECK (pred_source_uid <> succ_source_uid),
  CONSTRAINT sched_links_unique UNIQUE (project_id, pred_source_uid, succ_source_uid)
);
CREATE INDEX IF NOT EXISTS idx_sched_links_project ON public.sched_links(project_id);

-- 3. RLS：讀取開放、寫入只允許 service_role ----------------------
ALTER TABLE public.sched_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sched_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "sched_plans_read" ON public.sched_plans;
CREATE POLICY "sched_plans_read" ON public.sched_plans FOR SELECT USING (true);
DROP POLICY IF EXISTS "sched_plans_write_service" ON public.sched_plans;
CREATE POLICY "sched_plans_write_service" ON public.sched_plans FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

DROP POLICY IF EXISTS "sched_links_read" ON public.sched_links;
CREATE POLICY "sched_links_read" ON public.sched_links FOR SELECT USING (true);
DROP POLICY IF EXISTS "sched_links_write_service" ON public.sched_links;
CREATE POLICY "sched_links_write_service" ON public.sched_links FOR ALL
  USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

-- 讓 PostgREST 重新載入 schema（Supabase 通常會自動處理）
NOTIFY pgrst, 'reload schema';
