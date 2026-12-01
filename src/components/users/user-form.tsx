'use client';

import { useTransition, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  FormDescription,
} from '@/components/ui/form';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { User, UserRole, UserStatus, Client } from '@/types';
import { createUser, updateUser } from '@/lib/actions';
import { useAdmin } from '@/components/admin-context';

const userSchema = z.object({
  username: z.string().optional(),
  displayName: z.string().min(1, '姓名為必填'),
  email: z.string().optional(),
  password: z.string().optional(),
  department: z.string().min(1, '部門別為必填'),
  clientName: z.string().min(1, '公司別為必填'),
  role: z.enum(
    ['admin', 'management', 'execution', 'monitor', 'tpm_admin', 'guest', 'super_admin', 'editor', 'viewer'],
    {
      errorMap: () => ({ message: '請選擇一個角色' }),
    }
  ),
  status: z.enum(['active', 'pending', 'pending_edit'], {
    errorMap: () => ({ message: '請選擇一個狀態' }),
  }),
}).superRefine((data, ctx) => {
  const isActive = data.status === 'active';
  const cleanEmail = (data.email || '').trim();

  // 帳號啟用時，電子郵件為必填且格式必須正確
  if (isActive) {
    if (!cleanEmail) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '帳號啟用時，電子郵件為必填',
        path: ['email'],
      });
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '請輸入有效的電子郵件格式',
        path: ['email'],
      });
    }
  } else {
    // 停用或待編輯狀態下，若使用者仍有輸入 email，檢查其格式
    if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: '請輸入有效的電子郵件格式',
        path: ['email'],
      });
    }
  }
});

type UserFormData = z.infer<typeof userSchema>;

interface UserFormProps {
  isOpen: boolean;
  onClose: () => void;
  initialData: User | null;
  clients?: Client[];
}

export function UserForm({ isOpen, onClose, initialData, clients = [] }: UserFormProps) {
  const { isSuperAdmin: isMasterAdmin, accountScope } = useAdmin();
  // 帳號管理權限：管理者全部；燁輝/管理者只能管燁輝帳號（角色、公司別固定）
  const isSuperAdmin = accountScope !== 'none';
  const isYiehphuiScope = accountScope === 'yiehphui';
  const [isPending, startTransition] = useTransition();
  const { toast } = useToast();
  const isEditMode = !!initialData;

  const form = useForm<UserFormData>({
    resolver: zodResolver(userSchema),
    defaultValues: initialData
      ? {
          username: initialData.username || initialData.email || initialData.displayName || '',
          displayName: initialData.displayName || '',
          email: initialData.email || '',
          password: '',
          department: initialData.department || '',
          clientName: initialData.clientName || '燁輝',
          role: initialData.role || 'viewer',
          status: initialData.status || 'active',
        }
      : {
          username: '',
          displayName: '',
          email: '',
          password: '',
          department: '',
          clientName: '燁輝',
          role: isYiehphuiScope ? 'monitor' : 'editor',
          status: 'active',
        },
  });

  const currentStatus = form.watch('status');
  const isEmailRequired = currentStatus === 'active';

  // 當切換為停用或待編輯狀態時，主動清除 email 和 password 的驗證錯誤
  useEffect(() => {
    if (currentStatus === 'pending' || currentStatus === 'pending_edit') {
      form.clearErrors('email');
      form.clearErrors('password');
    }
  }, [currentStatus, form]);

  const onSubmit = (data: UserFormData) => {
    const isAccountActive = data.status === 'active';
    const cleanEmail = (data.email || '').trim();

    // 密碼檢查 (僅主管理員可設定密碼；且若帳號為啟用狀態，建立新帳號時密碼為必填)
    if (isSuperAdmin && isAccountActive) {
      if (!isEditMode && (!data.password || data.password.trim().length < 6)) {
        form.setError('password', { message: '建立啟用帳號時密碼為必填，且至少需 6 個字元' });
        return;
      }
      if (isEditMode && data.password && data.password.trim().length < 6) {
        form.setError('password', { message: '如需重設密碼，至少需 6 個字元' });
        return;
      }
    }

    if (isYiehphuiScope) {
      if (!cleanEmail.toLowerCase().endsWith('@yiehphui.com.tw')) {
        form.setError('email', { message: '燁輝帳號的電子郵件必須是 @yiehphui.com.tw' });
        return;
      }
      data.role = 'monitor';
      data.clientName = '燁輝';
    }

    const finalUsername = data.username?.trim() || cleanEmail || data.displayName.trim();

    startTransition(async () => {
      const result = isEditMode
        ? await updateUser(initialData.uid, {
            username: finalUsername,
            displayName: data.displayName.trim(),
            email: cleanEmail,
            password: data.password?.trim() || undefined,
            department: data.department.trim(),
            clientName: data.clientName.trim(),
            role: data.role,
            status: data.status,
          })
        : await createUser({
            username: finalUsername,
            displayName: data.displayName.trim(),
            email: cleanEmail,
            password: data.password?.trim() || undefined,
            department: data.department.trim(),
            clientName: data.clientName.trim(),
            role: data.role,
            status: data.status,
          });

      if (result.success) {
        toast({ title: '操作成功', description: result.message });
        onClose();
      } else {
        toast({
          title: '發生錯誤',
          description: result.message,
          variant: 'destructive',
        });
      }
    });
  };

  // 組合預設與客戶選單清單
  const clientOptions = Array.from(
    new Set([
      '燁輝',
      '億威電子',
      ...(clients || []).map((c) => c.name),
    ].filter(Boolean))
  );

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="text-xl">
            {isEditMode ? '編輯成員與權限' : isYiehphuiScope ? '新增燁輝帳號 (燁輝/管理者建立)' : '新增成員帳號 (管理者建立)'}
          </DialogTitle>
          <DialogDescription>
            {isEditMode
              ? '修改成員基本資料、密碼重設或調整系統授權角色。'
              : '建立新使用者帳號並設定初始登入密碼、所屬公司與權限。'}
          </DialogDescription>
          {isEditMode && initialData?.status === 'pending_edit' && (
            <div className="mt-2 p-2.5 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900 flex items-start gap-2">
              <span className="text-amber-600 font-bold shrink-0">⏳ 待編輯人員：</span>
              <span>
                此成員為在專案或待辦指派時手動鍵入自動建置之「待編輯人員」。您可在此為其補充 Email、部門別、角色權限與初始密碼，並將狀態切換為「🟢 啟用中」。
              </span>
            </div>
          )}
        </DialogHeader>
        <Form {...form}>
          <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-4">
            {/* 帳號與姓名 */}
            <div className="grid grid-cols-2 gap-3">
              <FormField
                control={form.control}
                name="username"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>
                      登入帳號 {isEmailRequired ? <span className="text-destructive">*</span> : <span className="text-xs text-muted-foreground font-normal">(停用免填)</span>}
                    </FormLabel>
                    <FormControl>
                      <Input placeholder={isEmailRequired ? (isYiehphuiScope ? '例如：c123@yiehphui.com.tw' : '例如：user@emmt.com.tw') : '停用帳號可留空'} {...field} />
                    </FormControl>
                    <p className="text-[11px] text-muted-foreground">
                      {isEmailRequired ? '統一使用 Email 作為登入帳號' : '停用帳號可留空，以姓名辨識'}
                    </p>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="displayName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>姓名 <span className="text-destructive">*</span></FormLabel>
                    <FormControl>
                      <Input placeholder="例如：楊秉叡 (Ray)" {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            {/* 電子郵件與密碼 */}
            <div className="grid grid-cols-2 gap-3">
              <FormField
                control={form.control}
                name="email"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>
                      電子郵件 (Email) {isEmailRequired ? <span className="text-destructive">*</span> : <span className="text-xs text-muted-foreground font-normal">(停用帳號免填)</span>}
                    </FormLabel>
                    <FormControl>
                      <Input
                        type="email"
                        placeholder={isEmailRequired ? (isYiehphuiScope ? 'c123@yiehphui.com.tw' : 'user@emmt.com.tw') : '停用帳號可留空'}
                        {...field}
                        onChange={(e) => {
                          field.onChange(e);
                          if (!isEditMode && isEmailRequired) {
                            form.setValue('username', e.target.value);
                          }
                        }}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="password"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center justify-between">
                      <span>
                        {isEditMode ? '重設密碼 (選填)' : '登入密碼'}
                        {isEmailRequired && !isEditMode && isSuperAdmin && <span className="text-destructive"> *</span>}
                        {!isEmailRequired && <span className="text-xs text-muted-foreground font-normal"> (停用免填)</span>}
                      </span>
                      {!isSuperAdmin && (
                        <span className="text-[11px] text-amber-600 font-normal">僅主管理員可設密碼</span>
                      )}
                    </FormLabel>
                    <FormControl>
                      <Input
                        type="password"
                        placeholder={
                          !isSuperAdmin
                            ? '僅主管理員可設定或重設密碼'
                            : !isEmailRequired
                            ? '帳號停用中，無須設定密碼'
                            : isEditMode
                            ? '留空表示保留原密碼 (若需變更請填寫)'
                            : '請輸入初始密碼 (至少 6 碼)'
                        }
                        disabled={!isSuperAdmin || !isEmailRequired}
                        className={!isSuperAdmin || !isEmailRequired ? 'bg-slate-100 cursor-not-allowed opacity-80' : ''}
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            {/* 公司別與部門別 */}
            <div className="grid grid-cols-2 gap-3">
              <FormField
                control={form.control}
                name="clientName"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>公司別 <span className="text-destructive">*</span></FormLabel>
                    <Select
                      onValueChange={field.onChange}
                      value={isYiehphuiScope ? '燁輝' : field.value || '燁輝'}
                      disabled={isYiehphuiScope}
                    >
                      <FormControl>
                        <SelectTrigger className={isYiehphuiScope ? 'bg-slate-100 cursor-not-allowed opacity-80' : ''}>
                          <SelectValue placeholder="選擇公司別" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent className="max-h-48">
                        {clientOptions.map((cName) => (
                          <SelectItem key={cName} value={cName}>
                            {cName}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="department"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>部門別 <span className="text-destructive">*</span></FormLabel>
                    <FormControl>
                      <Input
                        placeholder="例如：PM、資訊處、品管部"
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            {/* 角色權限與狀態 */}
            <div className="grid grid-cols-2 gap-3">
              <FormField
                control={form.control}
                name="role"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel className="flex items-center justify-between">
                      <span>系統權限角色 <span className="text-destructive">*</span></span>
                      {!isMasterAdmin && (
                        <span className="text-[11px] text-amber-600 font-normal">僅主管理員可升降階</span>
                      )}
                    </FormLabel>
                    <Select
                      onValueChange={field.onChange}
                      value={isYiehphuiScope ? 'monitor' : field.value}
                      disabled={!isMasterAdmin}
                    >
                      <FormControl>
                        <SelectTrigger className={!isMasterAdmin ? 'bg-slate-100 cursor-not-allowed opacity-80' : ''}>
                          <SelectValue placeholder="選擇一個角色" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="admin">👑 管理者 (全模組完全管理、專案MAP、帳號與客戶管理)</SelectItem>
                        <SelectItem value="management">💼 億威 PM (管制表、待辦、行程、MA回饋完全管理)</SelectItem>
                        <SelectItem value="execution">⚙️ 億威各部門 (行程完全管理；管制表、待辦檢視)</SelectItem>
                        <SelectItem value="tpm_admin">🛡️ 燁輝/管理者 (燁輝權限＋燁輝帳號新增、改密碼、刪除)</SelectItem>
                        <SelectItem value="monitor">📊 燁輝/其他 (管制表完全管理；待辦、行程檢視；MA回饋提問)</SelectItem>
                        <SelectItem value="guest">👤 訪客 (無法檢視系統資料)</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="status"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>帳號狀態 <span className="text-destructive">*</span></FormLabel>
                    <Select
                      onValueChange={field.onChange}
                      value={field.value}
                    >
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue placeholder="選擇狀態" />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value="active">🟢 啟用中</SelectItem>
                        <SelectItem value="pending_edit">⏳ 待編輯人員</SelectItem>
                        <SelectItem value="pending">🔴 已停用 (禁用登入)</SelectItem>
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>

            <DialogFooter className="pt-2">
              <Button type="button" variant="ghost" onClick={onClose}>
                取消
              </Button>
              <Button type="submit" disabled={isPending}>
                {isPending ? '處理中...' : isEditMode ? '儲存變更' : '建立帳號'}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
