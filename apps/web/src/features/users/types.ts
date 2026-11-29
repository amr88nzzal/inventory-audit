export interface User {
  id: string;
  username: string;
  displayName: string;
  active: boolean;
  mustChangePassword: boolean;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  version: number;
  createdAt: string;
  roles: { id: string; name: string }[];
}
export interface UserSecret {
  user: User;
  temporaryPassword: string;
}
// حالة القائمة كلها في الـ URL. The whole list state lives in the URL.
export interface UserSearch {
  page: number;
  q: string;
  active: '' | 'true' | 'false';
  sort: 'username' | 'displayName' | 'createdAt';
  dir: 'asc' | 'desc';
}
export const parseUserSearch = (raw: Record<string, unknown>): UserSearch => {
  // الراوتر يفكّ قيم الـ URL كـ JSON، فنعيدها نصوصاً قبل الفحص. The router JSON-decodes URL values, so stringify first.
  const str = (v: unknown): string =>
    typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v) : '';
  const page = Number(raw['page']);
  const sort = raw['sort'];
  const active = str(raw['active']);
  return {
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    q: str(raw['q']).slice(0, 100),
    active: active === 'true' || active === 'false' ? active : '',
    sort: sort === 'displayName' || sort === 'createdAt' ? sort : 'username',
    dir: raw['dir'] === 'desc' ? 'desc' : 'asc',
  };
};
export const USER_ERRORS = {
  USERNAME_TAKEN: 'users.usernameTaken',
  VERSION_CONFLICT: 'users.versionConflict',
  CANNOT_DEACTIVATE_SELF: 'users.cannotDeactivateSelf',
  LAST_ADMIN: 'users.lastAdmin',
  PERMISSION_ESCALATION: 'users.escalation',
  USE_CHANGE_PASSWORD: 'users.useChangePassword',
  NOT_FOUND: 'users.notFound',
  FORBIDDEN: 'common.forbidden',
};
