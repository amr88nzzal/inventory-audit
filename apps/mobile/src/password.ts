import { changePasswordSchema } from '@inventory/shared';
import type { ApiClient } from './api';
import { ApiError } from './api';

// تغيير كلمة المرور في الموبايل: نتحقق محلياً بنفس مخطط الخادم، ثم نرسل ونترجم رمز الخطأ لرسالة.
// Mobile password change: validate locally with the server's schema, send, and map the error code to a message.
const MESSAGES: Record<string, string> = {
  INVALID_CURRENT_PASSWORD: 'كلمة المرور الحالية غير صحيحة',
  ACCOUNT_LOCKED: 'الحساب مقفل مؤقتاً، حاول لاحقاً',
  NETWORK: 'لا اتصال بالخادم، حاول مرة أخرى',
  VALIDATION_ERROR: 'كلمة المرور الجديدة غير مقبولة',
};

export const passwordErrorMessage = (e: unknown): string =>
  e instanceof ApiError ? (MESSAGES[e.code] ?? 'تعذّر تغيير كلمة المرور') : 'تعذّر تغيير كلمة المرور';

// يعيد رسالة الخطأ أو null عند النجاح. Returns an error message, or null on success.
export const submitPasswordChange = async (
  api: Pick<ApiClient, 'post'>,
  input: { currentPassword: string; newPassword: string; confirm: string },
): Promise<string | null> => {
  if (input.newPassword !== input.confirm) return 'تأكيد كلمة المرور لا يطابق';
  const parsed = changePasswordSchema.safeParse({
    currentPassword: input.currentPassword,
    newPassword: input.newPassword,
  });
  if (!parsed.success) {
    const path = parsed.error.issues[0]?.path[0];
    return path === 'currentPassword'
      ? 'أدخل كلمة المرور الحالية'
      : 'كلمة المرور الجديدة قصيرة أو مطابقة للحالية';
  }
  try {
    await api.post('/auth/change-password', parsed.data);
    return null;
  } catch (e) {
    return passwordErrorMessage(e);
  }
};

// الخادم يرفض كل المسارات بهذا الرمز حتى يغيّر المستخدم كلمته. The server blocks every route with this code until changed.
export const isPasswordChangeRequired = (e: unknown): boolean =>
  e instanceof ApiError && e.code === 'PASSWORD_CHANGE_REQUIRED';
