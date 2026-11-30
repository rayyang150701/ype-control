'use client';

import { AlertTriangle } from 'lucide-react';
import type { User } from '@/types';

export interface PmOption {
  value: string;
  label: string;
  hint?: string;
}

/**
 * 負責 PM 下拉：只能選系統帳號（存的仍是帳號顯示名稱，既有畫面與篩選不受影響）。
 * 這個名字是「專案檢討會」判斷誰能編輯的依據，所以不再開放自由輸入。
 *
 * 既有專案的負責人若不是系統帳號，保留原值並提示改選，不會被自動清空。
 */
export function ResponsiblePmSelect({
  value,
  onChange,
  options,
  users,
}: {
  value: string;
  onChange: (v: string) => void;
  options: PmOption[];
  users: User[];
}) {
  const current = (value || '').trim();
  const byName = new Map(
    users.filter((u) => u.status !== 'pending').map((u) => [(u.displayName || u.email || '').trim().toLowerCase(), u]),
  );
  const list = [...options];
  const inList = !current || list.some((o) => o.value === current);
  const matchedUser = current ? byName.get(current.toLowerCase()) : undefined;
  if (!inList) {
    list.unshift(
      matchedUser
        ? { value: current, label: current, hint: matchedUser.department ? `部門: ${matchedUser.department}` : undefined }
        : { value: current, label: `${current}（不是系統帳號）` },
    );
  }
  const notAccount = !!current && !inList && !matchedUser;

  return (
    <div>
      <select
        value={current}
        onChange={(e) => onChange(e.target.value)}
        className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label="負責 PM"
      >
        <option value="">（未指定）</option>
        {list.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
            {o.hint ? `　${o.hint}` : ''}
          </option>
        ))}
      </select>
      {notAccount && (
        <p className="mt-1 flex items-start gap-1 text-[11px] text-amber-700">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
          「{current}」不是系統帳號，請改選一位 PM，否則他無法在專案檢討會編輯此專案。
        </p>
      )}
    </div>
  );
}
