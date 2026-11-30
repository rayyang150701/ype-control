'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useAdmin } from '@/components/admin-context';
import { useToast } from '@/hooks/use-toast';
import { canEditReviewProject, type ReviewRole } from '@/lib/review/permissions';
import type { ProjectScheduleDataset, ReviewActionResult, ReviewDataMode } from '@/lib/review/types';

const demoKey = (projectId: string) => `ype-review-demo:${projectId}`;

/** 展示模式：讀這個分頁先前改過的樣本資料 */
export function readDemoOverride(projectId: string): ProjectScheduleDataset | null {
  try {
    const s = sessionStorage.getItem(demoKey(projectId));
    return s ? (JSON.parse(s) as ProjectScheduleDataset) : null;
  } catch {
    return null;
  }
}

export function clearDemoOverrides() {
  try {
    Object.keys(sessionStorage)
      .filter((k) => k.startsWith('ype-review-demo:'))
      .forEach((k) => sessionStorage.removeItem(k));
  } catch {}
}

/**
 * 單一專案的資料狀態＋修改。
 * live：呼叫 server action（伺服器以登入 cookie 確認身分並檢查權限），成功後用伺服器回傳的最新資料。
 * demo：套用 demo-mutations（同一套檢查），存在 sessionStorage。
 */
export function useReviewDataset(initial: ProjectScheduleDataset, mode: ReviewDataMode) {
  const { currentUser, role, isLoaded, setIsLoginDialogOpen } = useAdmin();
  const { toast } = useToast();
  const [ds, setDs] = useState(initial);
  const [busy, setBusy] = useState(false);
  const dsRef = useRef(ds);
  dsRef.current = ds;

  useEffect(() => {
    if (mode !== 'demo') return;
    const saved = readDemoOverride(initial.project.id);
    if (saved) setDs(saved);
  }, [mode, initial.project.id]);

  useEffect(() => {
    if (mode === 'live') setDs(initial);
  }, [mode, initial]);

  const commit = useCallback(
    (next: ProjectScheduleDataset) => {
      setDs(next);
      if (mode === 'demo') {
        try {
          sessionStorage.setItem(demoKey(next.project.id), JSON.stringify(next));
        } catch {}
      }
    },
    [mode],
  );

  const canEdit =
    mode === 'demo'
      ? true
      : isLoaded &&
        canEditReviewProject(role as ReviewRole, ds.project.responsiblePm, {
          displayName: currentUser?.displayName,
          email: currentUser?.email,
          username: currentUser?.username,
        });

  const run = useCallback(
    async (
      live: () => Promise<ReviewActionResult>,
      demo: (current: ProjectScheduleDataset) => ReviewActionResult,
    ): Promise<boolean> => {
      setBusy(true);
      try {
        const res = mode === 'demo' ? demo(dsRef.current) : await live();
        if (res.success) {
          commit(res.data);
          toast({ title: res.message || '已儲存' });
          return true;
        }
        toast({ variant: 'destructive', title: '無法儲存', description: res.message });
        if (res.needLogin) setIsLoginDialogOpen(true); // 伺服器端沒有有效登入憑證 → 請重新登入
        return false;
      } catch (e: any) {
        toast({ variant: 'destructive', title: '發生錯誤', description: e?.message || String(e) });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [mode, commit, toast, setIsLoginDialogOpen],
  );

  return { ds, busy, canEdit, run, mode };
}
