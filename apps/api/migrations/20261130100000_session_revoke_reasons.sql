-- أسباب إلغاء جلسة جديدة: تعطيل المستخدم وإعادة تعيين كلمة مروره من المدير.
-- New session revoke reasons: a user deactivated, and a password reset by an admin.
ALTER TABLE sessions DROP CONSTRAINT sessions_revoked_reason_check;
ALTER TABLE sessions ADD CONSTRAINT sessions_revoked_reason_check
  CHECK (revoked_reason IN ('logout', 'logout_all', 'reuse', 'password_changed', 'user_deactivated', 'password_reset'));
