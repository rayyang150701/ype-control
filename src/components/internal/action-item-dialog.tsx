'use client';

import { useState, useEffect, useMemo, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue, SelectGroup, SelectLabel, SelectSeparator } from '@/components/ui/select';
import { Building2, Pin, CalendarPlus, Video, ExternalLink, UserPlus } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { SearchableCombobox } from '@/components/ui/searchable-combobox';
import { AttachmentsUploader } from './attachments-uploader';
import { createActionItem, updateActionItem, createPocProject, getClients, setWbsItemCompleted } from '@/lib/actions';
import { useAdmin } from '@/components/admin-context';
import { TPM_PERSONNEL_NAMES } from '@/lib/tpm-helper';
import { DELAY_REASON_CATEGORIES, MAJOR_PHASES } from '@/lib/phase-constants';
import type { ProjectActionItem, FullProject, ActionItemPhase, ActionItemStatus, User, Client, ActionItemAttachment } from '@/types';

interface ActionItemDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  item?: ProjectActionItem | null;
  defaultProjectId?: string;
  projects: FullProject[];
  users?: User[];
  clients?: Client[];
  actionItems?: ProjectActionItem[];
  onWbsCompletedChange?: (projectId: string, wbsItemId: string, completedAt: string | null) => void;
  onSuccess: (
    savedItem?: ProjectActionItem,
    createdUserDraft?: User,
    options?: { isBackgroundSync?: boolean }
  ) => void;
}

const PHASES: ActionItemPhase[] = [
  '1.1 設計階段',
  '1.1.1 評估',
  '1.1.2 報價',
  '1.1.3 簽呈',
  '1.2 施工階段',
  '1.3 驗證階段',
  '1.4 驗收階段',
  '1.4.1 教育訓練',
  '1.4.2 驗收結案',
];

const getLocalTodayDateStr = () => {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

export function ActionItemDialog({
  open,
  onOpenChange,
  item,
  defaultProjectId,
  projects,
  users = [],
  clients: initialClients = [],
  actionItems = [],
  onWbsCompletedChange,
  onSuccess,
}: ActionItemDialogProps) {
  const router = useRouter();
  const { currentUser, isAdmin } = useAdmin();
  // 「建立全新專案」只有 admin／management（伺服器端 createPocProject 同一規則；2026-11-30 Ray 決定）
  const canCreateProject = isAdmin;
  const { toast } = useToast();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isUploadingAttachments, setIsUploadingAttachments] = useState(false);
  const [clientList, setClientList] = useState<Client[]>(initialClients);
  const [localUsers, setLocalUsers] = useState<User[]>(users);

  useEffect(() => {
    if (users && users.length > 0) {
      setLocalUsers(users);
    }
  }, [users]);

  // 若父層沒傳或需要更新 clients，主動載入客戶清單
  useEffect(() => {
    if (initialClients && initialClients.length > 0) {
      setClientList(initialClients);
    }
  }, [initialClients]);

  useEffect(() => {
    if (open && clientList.length === 0) {
      getClients().then((res) => {
        if (res && res.length > 0) setClientList(res);
      });
    }
  }, [open, clientList.length]);

  const [projectId, setProjectId] = useState(item?.projectId || defaultProjectId || '');
  const [isCreatingNewProject, setIsCreatingNewProject] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectCaseNumber, setNewProjectCaseNumber] = useState('');
  const [newProjectCategory, setNewProjectCategory] = useState<'評估案' | '已開案'>('評估案');
  const [newProjectEvaluationDate, setNewProjectEvaluationDate] = useState<string>(() => getLocalTodayDateStr());

  const [title, setTitle] = useState(item?.title || '');
  const [meetingUrl, setMeetingUrl] = useState(item?.meetingUrl || '');
  const [isPinned, setIsPinned] = useState(item?.isPinned || false);
  const [phase, setPhase] = useState<ActionItemPhase>(item?.phase || '1.2 施工階段');
  const [status, setStatus] = useState<ActionItemStatus>(item?.status || 'pending');
  const [owner, setOwner] = useState(item?.owner || '');
  const [waitingOn, setWaitingOn] = useState(item?.waitingOn || '');
  const [startedAt, setStartedAt] = useState(item?.startedAt ? item.startedAt.slice(0, 10) : '');
  const [dueDate, setDueDate] = useState(item?.dueDate ? item.dueDate.slice(0, 10) : '');
  const [wbsItemId, setWbsItemId] = useState<string>(item?.wbsItemId || '');
  const [delayReason, setDelayReason] = useState('');
  const [delayCategory, setDelayCategory] = useState('');
  const [wbsClosed, setWbsClosed] = useState(false);
  const [completedAt, setCompletedAt] = useState(item?.completedAt ? item.completedAt.slice(0, 10) : '');
  const [lastUpdatedDate, setLastUpdatedDate] = useState<string>(() => getLocalTodayDateStr());
  const [notes, setNotes] = useState((item?.notes || '').replace(/<!--ATTACHMENTS:[\s\S]*?-->/g, '').trim());
  const [lessonLearnt, setLessonLearnt] = useState(item?.lessonLearnt || '');
  const [attachments, setAttachments] = useState<ActionItemAttachment[]>(item?.attachments || []);
  const currentProjectWbs = (projects.find((p) => p.id === projectId)?.wbsItems) || [];
  const oldDueStr = item?.dueDate ? item.dueDate.slice(0, 10) : '';
  const isDueDateChanged = !!item && !!dueDate && dueDate !== oldDueStr;
  const isDueDateDelayed = isDueDateChanged && !!oldDueStr && dueDate > oldDueStr;
  const selectedWbs = currentProjectWbs.find((w) => w.id === wbsItemId) || null;

  // 切換子階段時，同步其「已結束」狀態
  useEffect(() => {
    setWbsClosed(!!selectedWbs?.completedAt);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wbsItemId, open]);

  // 選擇子階段時，自動帶入對應的四大階段
  const handleSelectWbs = (value: string) => {
    if (value === 'none') {
      setWbsItemId('');
      return;
    }
    setWbsItemId(value);
    const w = currentProjectWbs.find((x) => x.id === value);
    const ph = w ? MAJOR_PHASES.find((x) => x.key === w.phaseKey) : null;
    if (ph) setPhase(ph.fullName as ActionItemPhase);
  };

  const syncWbsClosed = async (pid: string) => {
    if (!wbsItemId || !selectedWbs) return;
    const prevClosed = selectedWbs.completedAt ? String(selectedWbs.completedAt).slice(0, 10) : null;

    if (!wbsClosed) {
      if (!prevClosed) return;
      const r = await setWbsItemCompleted(pid, wbsItemId, false);
      if (r.success) onWbsCompletedChange?.(pid, wbsItemId, null);
      return;
    }

    // 子階段的實際完成日 = 其下待辦中最晚的實際完成日（含目前這筆）；都沒有才用今天
    const dates: string[] = [];
    actionItems
      .filter((a) => a.wbsItemId === wbsItemId && a.id !== item?.id && a.status === 'completed' && a.completedAt)
      .forEach((a) => dates.push(String(a.completedAt).slice(0, 10)));
    if (status === 'completed') {
      const mine = completedAt || getLocalTodayDateStr();
      dates.push(mine);
    }
    const derived = dates.length > 0 ? dates.sort().slice(-1)[0] : null;
    if (!derived && prevClosed) return; // 沒有可依據的日期，保留原本的結束日
    const target = derived || getLocalTodayDateStr();
    if (prevClosed === target) return;
    const r = await setWbsItemCompleted(pid, wbsItemId, true, target);
    if (r.success) onWbsCompletedChange?.(pid, wbsItemId, r.completedAt ?? null);
  };
  const attachmentsRef = useRef<ActionItemAttachment[]>(item?.attachments || []);
  const initializedSessionRef = useRef<string | null>(null);

  const handleAttachmentsChange = (nextList: ActionItemAttachment[]) => {
    attachmentsRef.current = nextList;
    setAttachments(nextList);
  };

  // 專屬雲端資料夾：一個專案只對應一個資料夾 (不論底下有幾個待辦)
  // - 既有專案：以專案 ID 為識別碼，專案改名後仍會沿用同一個資料夾
  // - 尚在建立中的新專案：暫以「案號_名稱」尋找/建立，之後以專案 ID 認領同一個資料夾
  const uploadFolderContext = (() => {
    if (isCreatingNewProject) {
      const n = newProjectName.trim();
      if (!n) return undefined;
      const c = newProjectCaseNumber.trim();
      return { name: c ? `${c}_${n}` : n };
    }
    const p = projects.find((x) => x.id === projectId);
    if (!p) return undefined;
    return {
      key: `project:${p.id}`,
      name: p.caseNumber ? `${p.caseNumber}_${p.name}` : p.name,
    };
  })();

  // 當附件完成上傳時，若為既有待辦，自動同步至資料庫以保證 100% 不漏失
  const handleAttachmentUploaded = async (
    newAttachment: ActionItemAttachment,
    updatedList: ActionItemAttachment[]
  ) => {
    attachmentsRef.current = updatedList;
    setAttachments(updatedList);
    if (item?.id) {
      try {
        const res = await updateActionItem(item.id, {
          attachments: updatedList,
        });
        if (res.success && res.data) {
          onSuccess(res.data as any, undefined, { isBackgroundSync: true });
          toast({
            title: '附件已自動儲存至待辦事項',
            description: `檔案「${newAttachment.name}」已同步存入 Google Drive 與待辦事項記錄中。`,
          });
        }
      } catch (e) {
        console.warn('附件背景自動儲存失敗，待手動點擊確認更新:', e);
      }
    }
  };

  // 組合客戶選項清單 (保證同時相容資料庫真實名稱與億威/燁輝別名)
  const effectiveClientOptions: Client[] = useMemo(() => {
    const list: Client[] = clientList.length > 0 ? [...clientList] : [
      { id: 'c-1', name: '燁輝', code: 'YP', createdAt: '' },
      { id: 'c-2', name: '億威電子', code: 'emmt', createdAt: '' },
    ];
    if (!list.some((c: Client) => c.name.includes('億威'))) {
      list.push({ id: 'c-emmt', name: '億威電子', code: 'emmt', createdAt: '' });
    }
    if (!list.some((c: Client) => c.name === '燁輝')) {
      list.push({ id: 'c-yp', name: '燁輝', code: 'YP', createdAt: '' });
    }
    if (owner && !list.some((c: Client) => c.name === owner)) {
      list.push({ id: `c-custom-${owner}`, name: owner, code: '', createdAt: '' });
    }
    return list;
  }, [clientList, owner]);

  // 公司名稱精確比對（確保「燁輝」與「燁輝燕巢」完全區隔，彼此互不包含）
  const isCompanyMatch = (userCompany?: string, targetCompany?: string): boolean => {
    if (!userCompany || !targetCompany) return false;
    const u = userCompany.trim();
    const t = targetCompany.trim();
    if (u === t) return true;

    // 清理括號與公司型態尾綴 (如 "億威 (EW)"、"燁輝企業股份有限公司")
    const cleanCompany = (str: string) =>
      str
        .replace(/（.*）|\(.*\)/g, '')
        .replace(/股份有限公司|有限公司/g, '')
        .trim();

    const cu = cleanCompany(u);
    const ct = cleanCompany(t);
    if (cu === ct) return true;

    // 嚴格隔離「燁輝」與「燁輝燕巢」
    const isU_Yanchao = cu.includes('燕巢') || u.includes('燕巢');
    const isT_Yanchao = ct.includes('燕巢') || t.includes('燕巢');
    if (isU_Yanchao !== isT_Yanchao) {
      return false;
    }

    // 燁輝與燁輝企業相容 (且兩者皆非燕巢)
    const isU_YP = cu === '燁輝' || cu === '燁輝企業';
    const isT_YP = ct === '燁輝' || ct === '燁輝企業';
    if (isU_YP && isT_YP) return true;

    // 億威與億威電子相容
    const isU_EMMT = cu.includes('億威');
    const isT_EMMT = ct.includes('億威');
    if (isU_EMMT && isT_EMMT) return true;

    // 其他一般客戶名稱比對（雙方皆非燁輝/燕巢/億威之一般比對）
    if (!isU_Yanchao && !isT_Yanchao && !isU_YP && !isT_YP && !isU_EMMT && !isT_EMMT) {
      if (cu.includes(ct) || ct.includes(cu)) return true;
    }

    return false;
  };

  // 根據選擇的責任歸屬 (客戶/單位，如「宇陽傳動」、「億威」、「燁輝」或「燁輝燕巢」)，精準挑選屬於該客戶的成員
  const selectedClientName = (owner || '').trim();

  const waitingOnMemberOptions = useMemo(() => {
    const optionsMap = new Map<string, { value: string; label: string; hint?: string }>();

    // 1. 若責任歸屬未指定或為空，顯示系統所有成員供選擇
    if (!selectedClientName || selectedClientName === '未指定') {
      localUsers.forEach((u) => {
        const val = (u.displayName || u.username || u.email || '').trim();
        if (!val) return;
        const hint = u.department
          ? `${u.department}${u.clientName ? ` (${u.clientName})` : ''}`
          : (u.clientName ? `${u.clientName}` : (u.role === 'admin' ? '管理員' : '成員'));
        optionsMap.set(val, { value: val, label: val, hint });
      });
      effectiveClientOptions.forEach((c: Client) => {
        if (c.contactPerson && c.contactPerson.trim()) {
          const rawContacts = c.contactPerson.split(/[,，、;；/／\n]/);
          rawContacts.forEach((rc) => {
            const val = rc.trim();
            if (val && !optionsMap.has(val)) {
              optionsMap.set(val, { value: val, label: val, hint: `${c.name} 主要窗口` });
            }
          });
        }
      });
      return Array.from(optionsMap.values());
    }

    // 2. 當有指定責任歸屬客戶時，選單選項嚴格且僅來自「成員維護清單」(users) 與「客戶維護清單」(clients)！
    // (a) 屬於該客戶的成員清單 (localUsers)
    localUsers.forEach((u) => {
      let isMatch = false;
      if (u.clientName && isCompanyMatch(u.clientName, selectedClientName)) {
        isMatch = true;
      }
      const emailLower = u.email?.toLowerCase() || '';
      // 億威同仁信箱識別
      if (isCompanyMatch(selectedClientName, '億威') && emailLower.includes('emmt.com.tw')) {
        isMatch = true;
      }
      // 燁輝本部同仁信箱識別 (注意：若選取「燕巢」則絕對不可帶入燁輝一般信箱同仁)
      if (
        isCompanyMatch(selectedClientName, '燁輝') &&
        !selectedClientName.includes('燕巢') &&
        emailLower.includes('yiehphui.com.tw') &&
        !u.clientName?.includes('燕巢')
      ) {
        isMatch = true;
      }

      if (isMatch) {
        const val = (u.displayName || u.username || u.email || '').trim();
        if (val && !optionsMap.has(val)) {
          let hint = u.department
            ? `${u.department} (${selectedClientName})`
            : `${selectedClientName} 成員`;
          if (
            isCompanyMatch(selectedClientName, '燁輝') &&
            !selectedClientName.includes('燕巢') &&
            (u.department?.toUpperCase().includes('TPM') || TPM_PERSONNEL_NAMES.some((t) => val.includes(t)))
          ) {
            hint = `TPM (${selectedClientName})`;
          }
          optionsMap.set(val, { value: val, label: val, hint });
        }
      }
    });

    // 若責任歸屬為「燁輝」(本部，非燕巢)，補齊已知 TPM 窗口名冊供迅速點選
    if (
      isCompanyMatch(selectedClientName, '燁輝') &&
      !selectedClientName.includes('燕巢')
    ) {
      TPM_PERSONNEL_NAMES.forEach((name) => {
        if (!optionsMap.has(name)) {
          optionsMap.set(name, {
            value: name,
            label: name,
            hint: `TPM (${selectedClientName})`,
          });
        }
      });
    }

    // (b) 該客戶在「客戶維護清單」(clients) 中設定的官方聯絡人 (contactPerson)
    const matchedClients = effectiveClientOptions.filter((c: Client) =>
      isCompanyMatch(c.name, selectedClientName)
    );
    matchedClients.forEach((clientRecord) => {
      if (clientRecord.contactPerson && clientRecord.contactPerson.trim()) {
        const rawContacts = clientRecord.contactPerson.split(/[,，、;；/／\n]/);
        rawContacts.forEach((rc) => {
          const val = rc.trim();
          if (val && !optionsMap.has(val)) {
            optionsMap.set(val, {
              value: val,
              label: val,
              hint: `${clientRecord.name} 主要窗口`,
            });
          }
        });
      }
    });

    return Array.from(optionsMap.values());
  }, [localUsers, selectedClientName, effectiveClientOptions]);

  // 判斷當前等誰處理是否屬於新增人名 (尚未在成員清單中建檔)
  const isWaitingOnNewMember = useMemo(() => {
    const val = (waitingOn || '').trim();
    if (!val) return false;
    const ignoreList = ['未指定', '無', '待確認', '待定', '全部', 'all', 'none'];
    if (ignoreList.includes(val.toLowerCase())) return false;
    // 檢查是否已存在於候選選項
    const inOptions = waitingOnMemberOptions.some(
      (opt) => opt.value.trim().toLowerCase() === val.toLowerCase()
    );
    if (inOptions) return false;
    // 檢查是否已存在於本機成員清單
    const inUsers = localUsers.some(
      (u) =>
        (u.displayName && u.displayName.trim().toLowerCase() === val.toLowerCase()) ||
        (u.username && u.username.trim().toLowerCase() === val.toLowerCase()) ||
        (u.email && u.email.trim().toLowerCase() === val.toLowerCase())
    );
    return !inUsers;
  }, [waitingOn, waitingOnMemberOptions, localUsers]);

  useEffect(() => {
    if (!open) {
      initializedSessionRef.current = null;
      return;
    }

    const sessionKey = item?.id ? `edit:${item.id}` : `new:${defaultProjectId || ''}`;
    if (initializedSessionRef.current === sessionKey) {
      return;
    }
    initializedSessionRef.current = sessionKey;

    const todayStr = getLocalTodayDateStr();
    if (item) {
      setProjectId(item.projectId);
      setIsCreatingNewProject(false);
      setTitle(item.title);
      setMeetingUrl(item.meetingUrl || '');
      setPhase(item.phase);
      setStatus(item.status);
      setOwner(item.owner || '');
      setWaitingOn(item.waitingOn || '');
      setStartedAt(item.startedAt ? item.startedAt.slice(0, 10) : '');
      setDueDate(item.dueDate ? item.dueDate.slice(0, 10) : '');
      setWbsItemId(item.wbsItemId || '');
      setDelayReason('');
      setDelayCategory('');
      setCompletedAt(item.completedAt ? item.completedAt.slice(0, 10) : '');
      // 每次打開編輯待辦時，自動預設填入當天最新存檔日期（若同專案在2, 5, 10天分別更新，存檔皆為當天最新日期）
      setLastUpdatedDate(todayStr);
      setNotes((item.notes || '').replace(/<!--ATTACHMENTS:[\s\S]*?-->/g, '').trim());
      setLessonLearnt(item.lessonLearnt || '');
      const initialAtts = item.attachments || [];
      attachmentsRef.current = initialAtts;
      setAttachments(initialAtts);
      setIsPinned(Boolean(item.isPinned));
    } else {
      const targetProjId = defaultProjectId || (projects[0]?.id || '');
      const targetProj = projects.find((p) => p.id === targetProjId);
      setProjectId(targetProjId);
      setIsCreatingNewProject(false);
      setNewProjectName('');
      setNewProjectCaseNumber('');
      setNewProjectCategory('評估案');
      setNewProjectEvaluationDate(todayStr);
      setTitle('');
      setMeetingUrl('');
      setPhase('1.2 施工階段');
      setStatus('pending');
      setOwner(targetProj?.clientName || '燁輝');
      setWaitingOn('');
      setStartedAt('');
      setDueDate('');
      setWbsItemId('');
      setDelayReason('');
      setDelayCategory('');
      setCompletedAt('');
      setLastUpdatedDate(todayStr);
      setNotes('');
      setLessonLearnt('');
      attachmentsRef.current = [];
      setAttachments([]);
      setIsPinned(false);
    }
  }, [open, item, defaultProjectId, projects]);

  const isMeetingRelated = useMemo(() => {
    return Boolean(meetingUrl) || /(會議|開會|訪談|線上|視訊|teams|meet|zoom|討論)/i.test(`${title} ${notes || ''}`);
  }, [title, notes, meetingUrl]);

  const handleJumpToSchedule = () => {
    if (!title.trim()) {
      toast({ title: '請先輸入事項名稱', variant: 'destructive' });
      return;
    }
    const params = new URLSearchParams();
    params.set('newTrip', 'true');
    params.set('title', title.trim());
    if (projectId) params.set('projectId', projectId);
    const matchedProj = projects.find((p) => p.id === projectId);
    if (matchedProj?.name) params.set('projectName', matchedProj.name);
    if (dueDate) params.set('dueDate', dueDate);
    if (owner && owner !== '未指定') params.set('customerName', owner);
    if (waitingOn) params.set('waitingOn', waitingOn);
    if (notes) params.set('notes', notes.trim());

    const lower = `${title} ${notes || ''}`.toLowerCase();
    if (meetingUrl.trim() || lower.includes('線上') || lower.includes('視訊') || lower.includes('teams') || lower.includes('meet') || lower.includes('zoom')) {
      params.set('category', 'online_meeting');
      params.set('location', '線上會議');
      if (meetingUrl.trim()) {
        params.set('meetingUrl', meetingUrl.trim());
      }
    } else if (lower.includes('會議') || lower.includes('開會') || lower.includes('訪談') || lower.includes('討論') || lower.includes('審查')) {
      params.set('category', 'meeting');
    } else {
      params.set('category', 'business');
    }

    onOpenChange(false);
    router.push(`/schedules?${params.toString()}`);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isUploadingAttachments) {
      toast({
        title: '檔案仍在直傳雲端硬碟中',
        description: '請等待附件上傳完成後再行儲存，避免附件漏存。',
        variant: 'destructive',
      });
      return;
    }
    if (!title.trim()) {
      toast({ title: '請輸入事項標題', variant: 'destructive' });
      return;
    }
    if (!isCreatingNewProject && !projectId) {
      toast({ title: '請選擇所屬專案或建立新專案', variant: 'destructive' });
      return;
    }

    setIsSubmitting(true);
    try {
      let targetProjectId = projectId;

      if (!item && isCreatingNewProject) {
        if (!newProjectName.trim()) {
          toast({ title: '請輸入新專案名稱', variant: 'destructive' });
          setIsSubmitting(false);
          return;
        }

        const pocRes = await createPocProject({
          name: newProjectName.trim(),
          category: newProjectCategory,
          caseNumber: newProjectCaseNumber.trim() || undefined,
          tpmOfficeContact: owner || undefined,
          evaluationDate: newProjectEvaluationDate || new Date().toISOString().slice(0, 10),
          kickoffDate: newProjectCategory === '已開案' ? (newProjectEvaluationDate || new Date().toISOString().slice(0, 10)) : undefined,
          source: '新增待辦時建立',
        });

        if (!pocRes.success || !pocRes.data) {
          toast({ title: '建立新專案失敗', description: pocRes.message, variant: 'destructive' });
          setIsSubmitting(false);
          return;
        }
        targetProjectId = pocRes.data.id;
      }

      if (isDueDateDelayed && !delayReason.trim()) {
        toast({ title: '請填寫延期原因', description: '預計完成日往後延時，必須說明原因，才能在 Gap 分析中追溯延誤來源。', variant: 'destructive' });
        setIsSubmitting(false);
        return;
      }

      const cleanNotes = (notes || '').replace(/<!--ATTACHMENTS:[\s\S]*?-->/g, '').trim();

      // 存檔時自動寫入當下最新存檔時間（若手動調整日期則依指定日期）
      const now = new Date();
      const todayStr = getLocalTodayDateStr();
      let saveUpdatedAt = now.toISOString();
      if (lastUpdatedDate) {
        if (lastUpdatedDate === todayStr) {
          saveUpdatedAt = now.toISOString();
        } else {
          saveUpdatedAt = new Date(`${lastUpdatedDate}T${now.toTimeString().slice(0, 8)}`).toISOString();
        }
      }

      const operator = currentUser ? {
        uid: currentUser.uid,
        name: currentUser.displayName || currentUser.username || currentUser.email,
        email: currentUser.email,
        role: currentUser.role,
        department: currentUser.department,
      } : undefined;

      const finalAttachments = attachmentsRef.current;

      if (item?.id) {
        const res = await updateActionItem(item.id, {
          title,
          phase,
          status,
          owner: owner === '未指定' ? '' : owner,
          waitingOn,
          startedAt: startedAt ? new Date(startedAt).toISOString() : null,
          dueDate: dueDate || null,
          completedAt: status === 'completed' ? (completedAt ? new Date(completedAt).toISOString() : null) : null,
          updatedAt: saveUpdatedAt,
          notes: cleanNotes,
          lessonLearnt,
          attachments: finalAttachments,
          isPinned,
          meetingUrl: meetingUrl.trim() || undefined,
          wbsItemId: wbsItemId || null,
          dueDateReason: isDueDateChanged ? delayReason.trim() : undefined,
          dueDateReasonCategory: isDueDateChanged ? (delayCategory || undefined) : undefined,
          operator,
        });
        if (res.success) {
          const draftUser = (res as any).createdUserDraft as User | undefined;
          if (draftUser) {
            setLocalUsers((prev) => [draftUser, ...prev.filter((u) => u.uid !== draftUser.uid)]);
          }
          toast({
            title: '更新成功',
            description: draftUser
              ? `待辦歷程已成功儲存，並已為「${draftUser.displayName}」自動建置成員帳號初版（待管理員維護細節）！`
              : '待辦歷程已成功儲存',
          });
          await syncWbsClosed(targetProjectId);
          onSuccess(res.data as any, draftUser);
          onOpenChange(false);
        } else {
          toast({ title: '更新失敗', description: res.message, variant: 'destructive' });
        }
      } else {
        const res = await createActionItem({
          projectId: targetProjectId,
          title,
          phase,
          status,
          owner: owner === '未指定' ? '' : owner,
          waitingOn,
          startedAt: startedAt ? new Date(startedAt).toISOString() : null,
          dueDate: dueDate || null,
          completedAt: status === 'completed' ? (completedAt ? new Date(completedAt).toISOString() : null) : null,
          updatedAt: saveUpdatedAt,
          notes: cleanNotes,
          lessonLearnt,
          attachments: finalAttachments,
          isPinned,
          meetingUrl: meetingUrl.trim() || undefined,
          wbsItemId: wbsItemId || null,
          operator,
        });
        if (res.success) {
          const draftUser = (res as any).createdUserDraft as User | undefined;
          if (draftUser) {
            setLocalUsers((prev) => [draftUser, ...prev.filter((u) => u.uid !== draftUser.uid)]);
          }
          toast({
            title: '新增成功',
            description: draftUser
              ? `待辦事項已建立，並已為「${draftUser.displayName}」自動建置成員帳號初版（待管理員維護細節）！`
              : '待辦事項已建立！',
          });
          await syncWbsClosed(targetProjectId);
          onSuccess(res.data as any, draftUser);
          onOpenChange(false);
        } else {
          toast({ title: '新增失敗', description: res.message, variant: 'destructive' });
        }
      }
    } catch (err: any) {
      toast({ title: '操作失敗', description: err.message, variant: 'destructive' });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-xl font-bold">
            {item ? '編輯專案待辦與歷程' : '新增專案待辦與歷程'}
          </DialogTitle>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-4 pt-2">
          {/* 所屬專案選擇或直接新增 */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <Label className="text-sm font-semibold">所屬專案項目 *</Label>
              {!item && canCreateProject && (
                <button
                  type="button"
                  onClick={() => setIsCreatingNewProject(!isCreatingNewProject)}
                  className="text-xs text-primary font-medium hover:underline flex items-center gap-1"
                >
                  {isCreatingNewProject ? '◀ 返回選擇現有專案' : '➕ 建立全新專案 (評估案 / 已開案)'}
                </button>
              )}
            </div>

            {isCreatingNewProject ? (
              <div className="p-3 border rounded-md bg-purple-50/50 border-purple-200 space-y-2.5">
                <div className="flex items-center justify-between text-xs text-purple-900 font-semibold">
                  <span>🧪 建立內部專案項目</span>
                  <span className="text-[11px] font-normal text-purple-700">(不公開於客戶管制表)</span>
                </div>

                {/* 專案類別切換 */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setNewProjectCategory('評估案')}
                    className={`py-1.5 px-2 rounded text-xs font-semibold border flex items-center justify-center gap-1 transition-all ${
                      newProjectCategory === '評估案'
                        ? 'bg-purple-600 text-white border-purple-600 shadow-xs'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <span>📝 評估案 (POC / 前期)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setNewProjectCategory('已開案')}
                    className={`py-1.5 px-2 rounded text-xs font-semibold border flex items-center justify-center gap-1 transition-all ${
                      newProjectCategory === '已開案'
                        ? 'bg-emerald-600 text-white border-emerald-600 shadow-xs'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <span>🚀 已開案 (執行中)</span>
                  </button>
                </div>

                <div>
                  <Input
                    placeholder={newProjectCategory === '評估案' ? "輸入評估專案名稱 (例如：POC-堆高機雙鏡頭自主防撞評估)" : "輸入開案名稱 (例如：全廠設備連網通訊介面升級)"}
                    value={newProjectName}
                    onChange={(e) => setNewProjectName(e.target.value)}
                    className="bg-white text-sm"
                    required
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    placeholder="案號代碼 (選填，如: POC-01)"
                    value={newProjectCaseNumber}
                    onChange={(e) => setNewProjectCaseNumber(e.target.value)}
                    className="bg-white text-xs h-8"
                  />
                  <div className="flex items-center gap-1.5 bg-white border border-slate-200 rounded px-2 h-8">
                    <span className="text-[11px] text-slate-500 shrink-0 font-medium">
                      {newProjectCategory === '評估案' ? '📅 評估日:' : '🚀 開案日:'}
                    </span>
                    <input
                      type="date"
                      value={newProjectEvaluationDate}
                      onChange={(e) => setNewProjectEvaluationDate(e.target.value)}
                      className="text-xs bg-transparent border-0 outline-none w-full text-slate-700 font-medium cursor-pointer"
                    />
                  </div>
                </div>
              </div>
            ) : (
              <Select
                value={projectId}
                onValueChange={(val) => {
                  setProjectId(val);
                  const selectedP = projects.find((p) => p.id === val);
                  if (selectedP?.clientName) {
                    setOwner(selectedP.clientName);
                  }
                }}
                disabled={!!item}
              >
                <SelectTrigger className="mt-1">
                  <SelectValue placeholder="請選擇專案" />
                </SelectTrigger>
                <SelectContent className="max-h-60">
                  {projects.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.projectCategory === '評估案' ? '📝 [評估案] ' : '🚀 [已開案] '}[{p.caseNumber}] {p.name} {p.clientName ? `(${p.clientName})` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          {/* 事項標題 */}
          <div>
            <Label className="text-sm font-semibold">事項 / 事件名稱 *</Label>
            <Input
              className="mt-1"
              placeholder="例如：廠商億威提供雙鏡頭報價、簽呈核決會勘、停電施工..."
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </div>

          {/* 會議設定與 Google Meet 快捷 (若標題/備註涉及會議或已有會議連結) */}
          {(isMeetingRelated || meetingUrl) ? (
            <div className="p-3 rounded-lg border border-indigo-200 bg-indigo-50/80 text-indigo-950 space-y-2.5 shadow-2xs animate-in fade-in-50 duration-200">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-indigo-900">
                  <CalendarPlus className="h-4 w-4 text-indigo-600 shrink-0" />
                  <span>視訊會議設定 / Google Meet 快速選項</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setMeetingUrl('https://meet.google.com/home')}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-indigo-700 bg-white hover:bg-indigo-100 border border-indigo-300 px-2 py-0.5 rounded shadow-2xs transition-colors cursor-pointer"
                    title="快速帶入 Google Meet 網址 (https://meet.google.com/home)"
                  >
                    ⚡ 帶入 Google Meet
                  </button>
                  <a
                    href="https://meet.google.com/home"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 bg-blue-50 hover:bg-blue-100 border border-blue-200 px-2 py-0.5 rounded shadow-2xs transition-colors cursor-pointer"
                    title="另開分頁前往 Google Meet 建立或取得新會議連結"
                  >
                    <ExternalLink className="h-3 w-3 text-blue-600" />
                    取得會議連結
                  </a>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={handleJumpToSchedule}
                    className="h-6 text-[11px] bg-indigo-600 text-white hover:bg-indigo-700 hover:text-white border-transparent font-medium shrink-0 ml-1 px-2 cursor-pointer"
                  >
                    排定行程 →
                  </Button>
                </div>
              </div>
              <div className="relative">
                <Input
                  type="url"
                  value={meetingUrl}
                  onChange={(e) => setMeetingUrl(e.target.value)}
                  placeholder="可貼上 Google Meet (如 https://meet.google.com/xxx-xxxx-xxx) 或 Teams 連結"
                  className="bg-white border-indigo-200 focus-visible:ring-indigo-400 text-xs pr-16 h-8"
                />
                {meetingUrl && (
                  <a
                    href={meetingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-xs font-medium text-indigo-600 hover:text-indigo-800 flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-indigo-50"
                  >
                    開啟 <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-end -mt-1">
              <button
                type="button"
                onClick={() => setMeetingUrl('https://meet.google.com/home')}
                className="text-xs text-indigo-600 hover:text-indigo-800 hover:underline inline-flex items-center gap-1 py-0.5 cursor-pointer"
              >
                <Video className="h-3.5 w-3.5" />
                <span>+ 加入 Google Meet 會議連結</span>
              </button>
            </div>
          )}

          {/* 置頂追蹤（近期特別加強追蹤） */}
          <div className={`flex items-center justify-between p-3 rounded-lg border transition-all ${
            isPinned
              ? 'bg-amber-50/95 border-amber-300 ring-1 ring-amber-300/50 text-amber-950 shadow-2xs'
              : 'bg-slate-50/80 border-slate-200 text-slate-700 hover:bg-slate-100/70'
          }`}>
            <label htmlFor="action-item-pin-checkbox" className="flex items-start sm:items-center gap-2.5 cursor-pointer select-none flex-1">
              <input
                type="checkbox"
                id="action-item-pin-checkbox"
                checked={isPinned}
                onChange={(e) => setIsPinned(e.target.checked)}
                className="mt-0.5 sm:mt-0 h-4 w-4 rounded border-amber-400 text-amber-600 focus:ring-amber-500 cursor-pointer shrink-0"
              />
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-xs font-bold flex items-center gap-1 text-amber-950">
                  <Pin className={`h-3.5 w-3.5 ${isPinned ? 'text-amber-600 fill-amber-500' : 'text-slate-400'}`} />
                  📌 置頂追蹤（近期特別加強追蹤）
                </span>
                <span className="text-[11px] text-muted-foreground">
                  — 勾選後該待辦將固定置頂於總覽與清單最前，並以淺黃色背景突顯
                </span>
              </div>
            </label>
            {isPinned && (
              <span className="text-[10px] bg-amber-200/90 text-amber-900 font-bold px-2 py-0.5 rounded-full shrink-0 ml-2">
                已設置頂
              </span>
            )}
          </div>

          {/* 所屬第二階工作包 */}
          {currentProjectWbs.length > 0 && (
            <div>
              <Label className="text-sm font-semibold flex items-center h-5">專案階段／子階段（依 Gap 分析規劃）</Label>
              <Select value={wbsItemId || 'none'} onValueChange={handleSelectWbs}>
                <SelectTrigger className="mt-1"><SelectValue placeholder="選擇工作包" /></SelectTrigger>
                <SelectContent className="max-h-80">
                  <SelectItem value="none">（其他／不歸屬子階段）</SelectItem>
                  {MAJOR_PHASES.map((ph) => {
                    const list = currentProjectWbs.filter((w) => w.phaseKey === ph.key);
                    if (list.length === 0) return null;
                    return (
                      <SelectGroup key={ph.key}>
                        <SelectLabel className="text-xs">{ph.fullName}</SelectLabel>
                        {list.map((w) => (<SelectItem key={w.id} value={w.id}>{w.code} {w.name}</SelectItem>))}
                      </SelectGroup>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>
          )}

          {currentProjectWbs.length > 0 && selectedWbs && (
            <label className="flex items-center gap-2 text-xs text-slate-700 -mt-1 cursor-pointer select-none">
              <input
                type="checkbox"
                className="h-3.5 w-3.5"
                checked={wbsClosed}
                onChange={(e) => setWbsClosed(e.target.checked)}
              />
              <span>
                此子階段「{selectedWbs.code} {selectedWbs.name}」已全部完成／結束
                <span className="text-slate-400">（實際完成日取該子階段待辦中最晚的完成日）</span>
              </span>
            </label>
          )}

          {/* 階段與狀態 */}
          <div className="grid grid-cols-2 gap-3">
            {(currentProjectWbs.length === 0 || !wbsItemId) && (
            <div>
              <Label className="text-sm font-semibold flex items-center h-5">專案階段</Label>
              <Select value={phase} onValueChange={(val) => setPhase(val as ActionItemPhase)}>
                <SelectTrigger className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="max-h-80">
                  <SelectGroup>
                    <SelectLabel className="font-bold text-slate-900 bg-slate-100/90 py-1 px-2 text-xs">
                      1.1 設計階段
                    </SelectLabel>
                    <SelectItem value="1.1 設計階段">1.1 設計階段</SelectItem>
                    <SelectItem value="1.1.1 評估">　↳ 1.1.1 評估</SelectItem>
                    <SelectItem value="1.1.2 報價">　↳ 1.1.2 報價</SelectItem>
                    <SelectItem value="1.1.3 簽呈">　↳ 1.1.3 簽呈</SelectItem>
                  </SelectGroup>
                  <SelectSeparator />
                  <SelectGroup>
                    <SelectItem value="1.2 施工階段" className="font-semibold text-slate-900">
                      1.2 施工階段
                    </SelectItem>
                  </SelectGroup>
                  <SelectSeparator />
                  <SelectGroup>
                    <SelectItem value="1.3 驗證階段" className="font-semibold text-slate-900">
                      1.3 驗證階段
                    </SelectItem>
                  </SelectGroup>
                  <SelectSeparator />
                  <SelectGroup>
                    <SelectLabel className="font-bold text-slate-900 bg-slate-100/90 py-1 px-2 text-xs">
                      1.4 驗收階段
                    </SelectLabel>
                    <SelectItem value="1.4 驗收階段">1.4 驗收階段</SelectItem>
                    <SelectItem value="1.4.1 教育訓練">　↳ 1.4.1 教育訓練</SelectItem>
                    <SelectItem value="1.4.2 驗收結案">　↳ 1.4.2 驗收結案</SelectItem>
                  </SelectGroup>
                  {/* 若既有舊資料屬於舊階段名詞，動態保留供顯示/選擇 */}
                  {item?.phase && ![
                    '1.1 設計階段', '1.1.1 評估', '1.1.2 報價', '1.1.3 簽呈',
                    '1.2 施工階段', '1.3 驗證階段',
                    '1.4 驗收階段', '1.4.1 教育訓練', '1.4.2 驗收結案'
                  ].includes(item.phase) && (
                    <>
                      <SelectSeparator />
                      <SelectGroup>
                        <SelectLabel className="text-xs text-amber-700 bg-amber-50 py-1 px-2">歷史舊階段標籤</SelectLabel>
                        <SelectItem value={item.phase}>{item.phase}</SelectItem>
                      </SelectGroup>
                    </>
                  )}
                </SelectContent>
              </Select>
            </div>
            )}

            <div>
              <Label className="text-sm font-semibold flex items-center h-5">目前狀態</Label>
              <Select value={status} onValueChange={(val) => setStatus(val as ActionItemStatus)}>
                <SelectTrigger className="mt-1">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="pending">⏳ 待處理 (Pending)</SelectItem>
                  <SelectItem value="in_progress">🔄 處理中 (In Progress)</SelectItem>
                  <SelectItem value="blocked">🚨 等候卡關中 (Blocked)</SelectItem>
                  <SelectItem value="completed">✅ 已完成 (Done)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {/* 責任歸屬 & 目前等誰處理 */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label className="text-sm font-semibold flex items-center gap-1.5 h-5">
                <Building2 className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                <span>責任歸屬</span>
              </Label>
              <Select value={owner || '燁輝'} onValueChange={setOwner}>
                <SelectTrigger className="mt-1">
                  <SelectValue placeholder="選擇責任歸屬客戶" />
                </SelectTrigger>
                <SelectContent className="max-h-48">
                  {effectiveClientOptions.map((c: Client) => {
                    const clean = c.name.replace(/（.*）|\(.*\)/g, '').trim();
                    return (
                      <SelectItem key={c.id} value={clean}>
                        {clean}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label className="text-sm font-semibold text-rose-600 flex items-center justify-between h-5">
                <span className="truncate">等誰處理</span>
                {owner && <span className="text-[11px] font-normal text-rose-500 font-sans truncate ml-1">({owner} 成員)</span>}
              </Label>
              <div className="mt-1">
                <SearchableCombobox
                  value={waitingOn}
                  onChange={setWaitingOn}
                  options={waitingOnMemberOptions}
                  placeholder={
                    waitingOnMemberOptions.length > 0
                      ? `選擇 ${owner || '客戶'} 成員或輸入...`
                      : `輸入 ${owner ? `${owner} ` : ''}成員姓名或處理事項...`
                  }
                  emptyHint={
                    owner
                      ? `「${owner}」尚無預設成員，可直接手動輸入姓名`
                      : '請先選擇責任歸屬客戶，或直接手動輸入姓名'
                  }
                  customValueHint="(點此或 Enter 保留，儲存後自動建立待編輯人員)"
                />
              </div>
              {isWaitingOnNewMember && (
                <div className="flex items-start gap-1.5 mt-1.5 text-xs text-amber-900 bg-amber-50/90 px-2.5 py-1.5 rounded-md border border-amber-200 animate-in fade-in-0">
                  <UserPlus className="h-3.5 w-3.5 shrink-0 text-amber-600 mt-0.5" />
                  <div className="text-[11px] leading-relaxed">
                    <span>新成員姓名「<strong>{waitingOn.trim()}</strong>」：</span>
                    <span className="text-amber-800">
                      儲存待辦時將自動於<strong>成員帳號</strong>中建置為「待編輯人員」（歸屬：{owner || '億威電子'}），最後由管理員進行細節資料維護。
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 開始日、預計完成日、最近更新日 與 實際完成日 */}
          <div className={`grid grid-cols-1 sm:grid-cols-2 ${status === 'completed' ? 'md:grid-cols-4' : 'md:grid-cols-3'} gap-3`}>
            <div>
              <Label className="text-sm font-semibold flex items-center justify-between h-5">
                <span>開始日期</span>
                <span className="text-[10px] font-normal text-muted-foreground">(選填)</span>
              </Label>
              <Input
                type="date"
                className="mt-1"
                value={startedAt}
                onChange={(e) => setStartedAt(e.target.value)}
              />
            </div>

            <div>
              <Label className="text-sm font-semibold flex items-center h-5">預計完成日</Label>
              <Input
                type="date"
                className="mt-1"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
              {isDueDateChanged && (
                <div className={`mt-2 rounded-md border p-2 space-y-1.5 ${isDueDateDelayed ? 'border-red-200 bg-red-50/60' : 'border-slate-200 bg-slate-50'}`}>
                  <span className="text-[11px] font-semibold text-slate-700 block">
                    {isDueDateDelayed ? '⚠️ 預計日往後延，請說明延期原因（必填）' : '預計日調整說明（選填）'}
                  </span>
                  <Select value={delayCategory} onValueChange={setDelayCategory}>
                    <SelectTrigger className="h-8 text-xs bg-white"><SelectValue placeholder="原因分類" /></SelectTrigger>
                    <SelectContent>
                      {DELAY_REASON_CATEGORIES.map((c) => (<SelectItem key={c} value={c}>{c}</SelectItem>))}
                    </SelectContent>
                  </Select>
                  <Textarea
                    className="text-xs bg-white min-h-[56px]"
                    placeholder="例如：廠商設備交期延後、客戶停機時間未確定…"
                    value={delayReason}
                    onChange={(e) => setDelayReason(e.target.value)}
                  />
                </div>
              )}
              {item?.originalDueDate && item.originalDueDate !== dueDate && (
                <span className="text-[11px] text-amber-600 block mt-0.5">
                  📌 最初基準日：{item.originalDueDate}
                </span>
              )}
            </div>

            <div>
              <Label className="text-sm font-semibold flex items-center justify-between h-5">
                <span>最近更新日</span>
                <span className="text-[10px] font-normal text-blue-600 font-medium">預設當天最新存檔日期</span>
              </Label>
              <Input
                type="date"
                className="mt-1 bg-blue-50/20 border-slate-300 focus:border-blue-500"
                value={lastUpdatedDate}
                onChange={(e) => setLastUpdatedDate(e.target.value)}
              />
            </div>

            {status === 'completed' && (
              <div>
                <Label className="text-sm font-semibold text-emerald-700 flex items-center justify-between h-5">
                  <span>實際完成日</span>
                  <span className="text-[10px] font-normal text-muted-foreground">(留空以系統為準)</span>
                </Label>
                <Input
                  type="date"
                  className="mt-1 border-emerald-300 focus-visible:ring-emerald-500"
                  value={completedAt}
                  onChange={(e) => setCompletedAt(e.target.value)}
                />
              </div>
            )}
          </div>

          {/* 歷程紀錄說明 */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between flex-wrap gap-1">
              <Label className="text-sm font-bold text-slate-800 flex items-center gap-1.5">
                <span>📝 歷程紀錄 / 追蹤說明</span>
              </Label>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const now = new Date();
                    const tag = `${now.getMonth() + 1}/${now.getDate()}, `;
                    setNotes((prev) => (prev ? `${tag}${prev}` : tag));
                    setLastUpdatedDate(now.toISOString().slice(0, 10));
                  }}
                  className="h-6 px-2 text-[11px] text-blue-700 bg-blue-50/80 border-blue-200 hover:bg-blue-100 cursor-pointer"
                  title="在紀錄最開頭插入今日進度日期標籤並同步更新日"
                >
                  + 插入今日日期 ({new Date().getMonth() + 1}/{new Date().getDate()})
                </Button>
                <span className="text-xs text-muted-foreground hidden sm:inline">
                  可記錄詳細進程（支援自由拖拉展開高度）
                </span>
              </div>
            </div>
            <Textarea
              className="min-h-[160px] text-sm leading-relaxed font-sans p-3 resize-y bg-slate-50/40 focus:bg-white border-slate-300 focus:border-indigo-400 transition-colors shadow-2xs"
              placeholder="詳細記錄事件經過、會勘會議結論、重要溝通紀錄或待突破事項..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
          </div>

          {/* 附件上傳 (Google Drive 直傳) */}
          <AttachmentsUploader
            attachments={attachments}
            onChange={handleAttachmentsChange}
            disabled={isSubmitting}
            onUploadingChange={setIsUploadingAttachments}
            onAttachmentUploaded={handleAttachmentUploaded}
            folderContext={uploadFolderContext}
          />

          {/* 經驗檢討 (Lesson Learnt) */}
          <div className="rounded-lg bg-amber-50/70 p-3.5 border border-amber-200 space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-bold text-amber-900 flex items-center gap-1.5">
                <span>💡 經驗檢討與改善對策 (Lesson Learnt)</span>
              </Label>
              <span className="text-[11px] text-amber-700/80">結案或里程碑檢討填寫</span>
            </div>
            <Textarea
              className="min-h-[85px] text-xs leading-relaxed bg-white border-amber-200 focus-visible:ring-amber-400 resize-y p-2.5 shadow-2xs"
              placeholder="未來若遇類似專案時，可採取的防範或改善對策（供後續專案傳承參考）..."
              value={lessonLearnt}
              onChange={(e) => setLessonLearnt(e.target.value)}
            />
          </div>

          {isUploadingAttachments && (
            <div className="text-xs text-blue-700 bg-blue-50/90 border border-blue-200 p-2.5 rounded-md flex items-center gap-2">
              <span className="inline-block w-2 h-2 rounded-full bg-blue-500 animate-ping shrink-0" />
              <span>
                檔案正在直傳 Google 雲端硬碟中，完成後將自動加入附件清單，請稍候片刻再儲存...
              </span>
            </div>
          )}

          <DialogFooter className="pt-2 flex flex-col sm:flex-row items-center justify-between gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={handleJumpToSchedule}
              className="mr-auto text-indigo-700 bg-indigo-50/70 border-indigo-200 hover:bg-indigo-100 hover:border-indigo-300 flex items-center gap-1.5 text-xs font-medium cursor-pointer w-full sm:w-auto"
              title="將本事項名稱與專案直接帶入「新增行程」"
            >
              <CalendarPlus className="h-3.5 w-3.5 text-indigo-600" />
              <span>排定會議 / 新增行程</span>
            </Button>

            <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={isSubmitting}
              >
                取消
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting || isUploadingAttachments}
                className={isUploadingAttachments ? 'opacity-80 cursor-not-allowed' : ''}
              >
                {isSubmitting
                  ? '儲存中...'
                  : isUploadingAttachments
                  ? '檔案直傳中，請稍候...'
                  : item
                  ? '確認更新'
                  : '建立待辦'}
              </Button>
            </div>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
