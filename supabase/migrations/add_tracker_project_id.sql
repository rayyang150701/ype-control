-- Phase 2 選用索引欄位（供 Ray 於 Supabase Dashboard 審閱後親自執行）
-- 注意：跨系統橋接以 pm_tracker."ProjectLink" 為主鍵對應，並同步寫入 on_hold_notes JSON；
-- 此 SQL 為選用效能索引，不執行也不影響 Phase 2 完整運作。

ALTER TABLE public.projects
  ADD COLUMN IF NOT EXISTS tracker_project_id TEXT;

CREATE INDEX IF NOT EXISTS idx_projects_tracker_project_id
  ON public.projects (tracker_project_id);
