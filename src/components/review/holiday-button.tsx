'use client';

import { useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { useAdmin } from '@/components/admin-context';
import { HolidayManagementDialog } from '@/components/schedules/holiday-management-dialog';
import { Button } from '@/components/ui/button';
import { getHolidays } from '@/lib/actions';
import { canEditHolidays, type AccessRole } from '@/lib/module-access';
import type { ReviewDataMode } from '@/lib/review/types';
import type { Holiday } from '@/types/businessTrip';

/**
 * 專案檢討的「假日管理」按鈕：和專案行程頁共用同一個 HolidayManagementDialog
 * （同一組 getHolidays／saveHolidaysBatch／deleteHoliday、同一份公司假日資料）。
 * 顯示條件和專案行程頁一樣（permissions.schedules.canManage）；只有 HOLIDAY_EDIT_ROLES 能改，
 * 其他人開到的是唯讀清單。寫入由伺服器再檢查一次。
 * 展示模式不寫資料庫：按鈕停用。
 * onChanged：假日改完後，把最新的假日清單交給呼叫端（計畫排程用來當場重算日期）。
 */
export function HolidayButton({ mode, onChanged }: { mode: ReviewDataMode; onChanged?: (holidays: Holiday[]) => void }) {
  const { permissions, isLoaded, role } = useAdmin();
  // 能開假日管理的人＝專案行程同樣條件；只有 HOLIDAY_EDIT_ROLES（admin、management）能改，其他人只看清單
  const readOnly = !canEditHolidays(role as AccessRole);
  const [open, setOpen] = useState(false);
  const [holidays, setHolidays] = useState<Holiday[]>([]);

  if (mode === 'demo') {
    return (
      // 停用的按鈕不會顯示 title，所以提示放在外層
      <span title="展示模式不能修改假日（不會寫入資料庫）" className="inline-flex">
        <Button variant="outline" size="sm" disabled aria-label="假日管理（展示模式不能修改假日）">
          <CalendarDays className="mr-1 h-4 w-4" />
          假日管理
        </Button>
      </span>
    );
  }
  if (!isLoaded || !permissions.schedules.canManage) return null;

  const reload = async () => {
    const list = await getHolidays();
    setHolidays(list);
    return list;
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        className="text-red-700"
        onClick={async () => {
          await reload();
          setOpen(true);
        }}
      >
        <CalendarDays className="mr-1 h-4 w-4" />
        假日管理
      </Button>
      {open && (
        <HolidayManagementDialog
          open={open}
          onOpenChange={setOpen}
          holidays={holidays}
          currentYear={new Date().getFullYear()}
          readOnly={readOnly}
          onHolidaysChange={async () => {
            const list = await reload();
            onChanged?.(list);
          }}
        />
      )}
    </>
  );
}
