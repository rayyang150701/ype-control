-- ============================================================
-- 專案檢討：清除單一專案的排程資料（管理者用）
-- 執行位置：Supabase Dashboard → SQL Editor（由專案負責人執行；可重複執行）
--
-- 用途：排程匯入錯誤、或要改用新流程（計畫排程匯入 MS Project XML）重建時，
--       清除該專案的計畫排程、開案版本、任務、相依、F/A、C/A 與檢討紀錄。
--       專案主檔（projects）與專案待辦不受影響。
--
-- 開案版本與檢討紀錄原本「存檔後不可修改或刪除」（trigger sched_block_mutation）。
-- 這裡只在 sched_reset_project() 執行期間、且只針對指定的專案放行刪除；
-- 其他任何情況仍維持原本的保護。函式只開放 service_role 呼叫（網站伺服器端），
-- 網站端另外限定只有「管理者」能按，並寫入修改履歷。
-- ============================================================

CREATE OR REPLACE FUNCTION public.sched_block_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM public.projects WHERE id = OLD.project_id) THEN
    RETURN OLD; -- 專案已刪除 → 允許連帶刪除
  END IF;
  IF TG_TABLE_NAME = 'sched_versions' AND TG_OP = 'DELETE' AND NOT OLD.is_baseline THEN
    RETURN OLD; -- 非開案版本的匯入紀錄可清除
  END IF;
  IF TG_OP = 'DELETE' AND current_setting('app.sched_reset_project', true) = OLD.project_id::text THEN
    RETURN OLD; -- 由 sched_reset_project() 清除指定專案
  END IF;
  RAISE EXCEPTION '% 存檔後不可修改或刪除', TG_TABLE_NAME;
END;
$$;

CREATE OR REPLACE FUNCTION public.sched_reset_project(p_project_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n_tasks INT;
  n_versions INT;
  n_reviews INT;
BEGIN
  IF p_project_id IS NULL THEN
    RAISE EXCEPTION 'project id is required';
  END IF;

  -- 只在這個交易內、只對這個專案放行
  PERFORM set_config('app.sched_reset_project', p_project_id::text, true);

  SELECT count(*) INTO n_tasks FROM public.sched_tasks WHERE project_id = p_project_id;
  SELECT count(*) INTO n_versions FROM public.sched_versions WHERE project_id = p_project_id;
  SELECT count(*) INTO n_reviews FROM public.sched_reviews WHERE project_id = p_project_id;

  DELETE FROM public.sched_reviews WHERE project_id = p_project_id;
  DELETE FROM public.sched_corrective_actions WHERE project_id = p_project_id;
  DELETE FROM public.sched_delay_reasons WHERE project_id = p_project_id;
  DELETE FROM public.sched_links WHERE project_id = p_project_id;
  DELETE FROM public.sched_tasks WHERE project_id = p_project_id;
  DELETE FROM public.sched_versions WHERE project_id = p_project_id;
  DELETE FROM public.sched_plans WHERE project_id = p_project_id;

  PERFORM set_config('app.sched_reset_project', '', true);

  RETURN jsonb_build_object('tasks', n_tasks, 'versions', n_versions, 'reviews', n_reviews);
END;
$$;

REVOKE ALL ON FUNCTION public.sched_reset_project(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.sched_reset_project(UUID) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sched_reset_project(UUID) TO service_role;
