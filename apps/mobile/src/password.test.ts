import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { isPasswordChangeRequired, passwordErrorMessage, submitPasswordChange } from './password';

const good = {
  currentPassword: 'oldpass-123',
  newPassword: 'brand-new-pass-9',
  confirm: 'brand-new-pass-9',
};
const fakeApi = (post: (path: string, body: unknown) => Promise<unknown>) =>
  ({ post }) as Parameters<typeof submitPasswordChange>[0];

describe('submitPasswordChange', () => {
  it('posts the validated body and returns null on success', async () => {
    const calls: { path: string; body: unknown }[] = [];
    const r = await submitPasswordChange(
      fakeApi(async (path, body) => void calls.push({ path, body })),
      good,
    );
    expect(r).toBeNull();
    expect(calls).toEqual([
      {
        path: '/auth/change-password',
        body: { currentPassword: 'oldpass-123', newPassword: 'brand-new-pass-9' },
      },
    ]);
  });

  it('rejects a mismatched confirmation without calling the server', async () => {
    let called = false;
    const r = await submitPasswordChange(
      fakeApi(async () => void (called = true)),
      { ...good, confirm: 'other' },
    );
    expect(r).toMatch(/لا يطابق/);
    expect(called).toBe(false);
  });

  it('rejects a short new password and a same-as-current one locally', async () => {
    let called = false;
    const api = fakeApi(async () => void (called = true));
    expect(await submitPasswordChange(api, { ...good, newPassword: 'x', confirm: 'x' })).toMatch(
      /قصيرة/,
    );
    expect(
      await submitPasswordChange(api, {
        currentPassword: 'same-password-1',
        newPassword: 'same-password-1',
        confirm: 'same-password-1',
      }),
    ).toMatch(/مطابقة/);
    expect(called).toBe(false);
  });

  it('asks for the current password when it is empty', async () => {
    const r = await submitPasswordChange(
      fakeApi(async () => undefined),
      {
        ...good,
        currentPassword: '',
      },
    );
    expect(r).toMatch(/الحالية/);
  });

  it('maps server errors to messages', async () => {
    const wrong = await submitPasswordChange(
      fakeApi(async () => {
        throw new ApiError(400, 'INVALID_CURRENT_PASSWORD', 'x');
      }),
      good,
    );
    expect(wrong).toBe('كلمة المرور الحالية غير صحيحة');
    expect(passwordErrorMessage(new ApiError(429, 'ACCOUNT_LOCKED', 'x'))).toMatch(/مقفل/);
    expect(passwordErrorMessage(new ApiError(null, 'NETWORK', 'x'))).toMatch(/اتصال/);
    expect(passwordErrorMessage(new Error('boom'))).toBe('تعذّر تغيير كلمة المرور');
  });
});

describe('isPasswordChangeRequired', () => {
  it('matches only the PASSWORD_CHANGE_REQUIRED api error', () => {
    expect(isPasswordChangeRequired(new ApiError(403, 'PASSWORD_CHANGE_REQUIRED', 'x'))).toBe(true);
    expect(isPasswordChangeRequired(new ApiError(403, 'FORBIDDEN', 'x'))).toBe(false);
    expect(isPasswordChangeRequired(new Error('PASSWORD_CHANGE_REQUIRED'))).toBe(false);
  });
});
