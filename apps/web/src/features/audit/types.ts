// سطر سجل التدقيق كما يعيده الخادم. An audit-log row as the server returns it.
export interface AuditEntry {
  id: string;
  action: string;
  entityType: string;
  entityId: string | null;
  details: Record<string, unknown> | null;
  actorId: string | null;
  actorName: string | null;
  createdAt: string;
}

// فئات الأحداث = بادئة الرمز قبل النقطة (فلتر الخادم `action`). Event groups = the code prefix before the dot (server `action` filter).
export const AUDIT_GROUPS = ['task', 'pending_item', 'role', 'user'] as const;
export type AuditGroup = (typeof AUDIT_GROUPS)[number];

export interface AuditSearch {
  page: number;
  group: AuditGroup | 'all';
}

export const parseAuditSearch = (raw: Record<string, unknown>): AuditSearch => {
  const page = Number(raw['page']);
  const g = raw['group'];
  return {
    page: Number.isInteger(page) && page >= 1 ? page : 1,
    group: AUDIT_GROUPS.find((x) => x === g) ?? 'all',
  };
};

// الأحداث المعروفة وحدها لها ترجمة؛ غيرها يُعرض برمزه. Only known events are translated; others show their raw code.
export const KNOWN_ACTIONS = [
  'task.start',
  'task.cancel',
  'task.close',
  'task.export',
  'task.recount',
  'pending_item.approve',
  'pending_item.reject',
  'pending_item.link',
  'role.create',
  'role.update',
  'role.delete',
  'user.assign_roles',
  'user.reset_password',
] as const;
