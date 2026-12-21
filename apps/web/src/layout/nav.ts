import type { Permission } from '@inventory/shared';
import type { IconName } from '../components/icons';

// عناصر القائمة مجمّعة بأقسام تعكس سير العمل: جرد يومي، ثم بيانات، ثم تكامل، ثم إدارة.
// الشروحات في قسم سفلي منفصل بصريًا. تُضاف الشاشات هنا وتظهر حسب الصلاحية فقط.
// Menu items grouped by workflow: daily counting, data, integration, admin; the guide
// sits in a visually separated footer section. Screens are added here, shown by permission only.
export type NavSectionId = 'daily' | 'data' | 'integration' | 'admin' | 'footer';
export type NavBadgeId = 'tasksInProgress' | 'pendingItems';

export interface NavItem {
  to: string;
  labelKey: string;
  permission?: Permission;
  icon: IconName;
  section: NavSectionId;
  /** عدّاد حي من بيانات موجودة. A live counter from existing data. */
  badge?: NavBadgeId;
  /** أولوية الشريط السفلي على الهاتف (الأصغر أولًا). Phone bottom-bar priority. */
  phone?: number;
}

export const NAV_SECTIONS: readonly { id: NavSectionId; labelKey: string }[] = [
  { id: 'daily', labelKey: 'nav.sections.daily' },
  { id: 'data', labelKey: 'nav.sections.data' },
  { id: 'integration', labelKey: 'nav.sections.integration' },
  { id: 'admin', labelKey: 'nav.sections.admin' },
  { id: 'footer', labelKey: 'nav.sections.footer' },
];

export const NAV_ITEMS: readonly NavItem[] = [
  // العمل اليومي: ما يفتحه العدّاد والمشرف كل يوم. Daily work.
  { to: '/', icon: 'home', labelKey: 'nav.home', section: 'daily', phone: 1 },
  {
    to: '/tasks',
    icon: 'tasks',
    labelKey: 'nav.tasks',
    permission: 'inventory.task.read',
    section: 'daily',
    badge: 'tasksInProgress',
    phone: 2,
  },
  {
    to: '/pending-items',
    icon: 'pending',
    labelKey: 'nav.pendingItems',
    permission: 'inventory.pending_item.read',
    section: 'daily',
    badge: 'pendingItems',
    phone: 3,
  },
  // البيانات: تعريفات تُجهَّز قبل الجرد. Data definitions prepared before counting.
  {
    to: '/items',
    icon: 'box',
    labelKey: 'nav.items',
    permission: 'inventory.item.read',
    section: 'data',
    phone: 4,
  },
  {
    to: '/items/import',
    icon: 'import',
    labelKey: 'nav.import',
    permission: 'inventory.item.import',
    section: 'data',
  },
  {
    to: '/warehouses',
    icon: 'warehouse',
    labelKey: 'nav.warehouses',
    permission: 'inventory.warehouse.read',
    section: 'data',
  },
  {
    to: '/units',
    icon: 'units',
    labelKey: 'nav.units',
    permission: 'inventory.item.read',
    section: 'data',
  },
  // التكامل: مصادر خارجية. Integration with external sources.
  {
    to: '/pos-sync',
    icon: 'posSync',
    labelKey: 'nav.posSync',
    permission: 'inventory.pos.sync',
    section: 'integration',
  },
  // الإدارة: إعدادات وصلاحيات وسجل. Administration.
  {
    to: '/variance-settings',
    icon: 'variance',
    labelKey: 'nav.varianceSettings',
    permission: 'inventory.variance.configure',
    section: 'admin',
  },
  {
    to: '/users',
    icon: 'users',
    labelKey: 'nav.users',
    permission: 'identity.user.read',
    section: 'admin',
  },
  {
    to: '/roles',
    icon: 'shield',
    labelKey: 'nav.roles',
    permission: 'identity.role.read',
    section: 'admin',
  },
  {
    to: '/audit-log',
    icon: 'audit',
    labelKey: 'nav.audit',
    permission: 'identity.audit.read',
    section: 'admin',
  },
  // أسفل القائمة: مساعدة لكل الأدوار. Footer: help for every role.
  { to: '/guide', icon: 'guide', labelKey: 'nav.guide', section: 'footer' },
];
