import { ApiError } from '../../api/client';
import { errorKey } from '../../api/errors';

// أخطاء نقطة البيع تأتي عربية من الخادم فتُعرض كما هي؛ غيرها بمفتاح ترجمة.
// POS errors arrive in Arabic from the server and show as-is; others by i18n key.
export const posError = (err: unknown, t: (k: string) => string): string =>
  err instanceof ApiError && err.code.startsWith('POS_') ? err.message : t(errorKey(err));
